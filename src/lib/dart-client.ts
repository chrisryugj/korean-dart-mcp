/**
 * OpenDART HTTP 클라이언트
 *
 * Base: https://opendart.fss.or.kr/api/
 * 인증: 모든 요청에 `crtfc_key` 쿼리파라미터 필수
 * 응답: JSON (대부분) / ZIP (원문·corp_code·XBRL)
 * 요율: 일 20,000건 (키 단위 합산)
 */

const DART_BASE_URL = "https://opendart.fss.or.kr/api";

export interface DartClientOptions {
  apiKey: string;
  /** 요청 타임아웃 (ms), 기본 30s. ZIP 은 느린 회선을 감안해 네 배까지 기다린다. */
  timeout?: number;
}

export class DartClient {
  private readonly apiKey: string;
  private readonly timeout: number;

  constructor(opts: DartClientOptions) {
    this.apiKey = opts.apiKey;
    this.timeout = opts.timeout ?? 30_000;
  }

  /** JSON 엔드포인트 호출 */
  async getJson<T = unknown>(
    path: string,
    params: Record<string, string | number | undefined> = {},
  ): Promise<T> {
    const url = this.buildUrl(path, params);
    return this.fetch(url, async (res) => {
      if (!res.ok) throw new Error(`DART ${path} → HTTP ${res.status}`);
      return (await res.json()) as T;
    });
  }

  /** ZIP 엔드포인트 호출 (corp_code 덤프, 원문 XML, XBRL 등).
   *  오류면 HTTP 200 으로 상태 코드와 메시지가 든 XML(또는 JSON)이 온다. */
  async getZip(
    path: string,
    params: Record<string, string | number | undefined> = {},
  ): Promise<Buffer> {
    const url = this.buildUrl(path, params);
    const buf = await this.fetch(url, async (res) => {
      if (!res.ok) throw new Error(`DART ${path} → HTTP ${res.status}`);
      return Buffer.from(await res.arrayBuffer());
    }, this.timeout * 4);
    // PK\x03\x04 (zip local file header) 또는 PK\x05\x06 (empty zip) 으로 시작해야 정상
    const signature = buf.length >= 4 ? buf.readUInt32LE(0) : 0;
    if (signature === 0x04034b50 || signature === 0x06054b50) return buf;
    // 오류 본문은 전체 JSON으로만 판독하고, 비정상적으로 큰 응답은 앞부분만 진단한다.
    const head = buf.subarray(0, 512).toString("utf8");
    if (buf.length <= 64 * 1024) {
      const text = buf.toString("utf8").trimStart();
      // 실제 OpenDART 는 ZIP 자리의 오류를 XML 로 보낸다: <result><status>013</status><message>접수번호 오류 : …</message></result>
      const xml = /^(?:<\?xml[^>]*>\s*)?<result>\s*<status>([^<]{1,32})<\/status>\s*<message>([^<]*)<\/message>/.exec(text);
      if (xml) throw new Error(`DART ${path} → [${xml[1]}] ${xml[2].slice(0, 200)}`);
      if (text.startsWith("{")) {
        let err: { status?: unknown; message?: unknown } | undefined;
        try {
          err = JSON.parse(text);
        } catch {
          // 잘린 JSON은 아래 비-ZIP 진단으로 넘긴다.
        }
        if (err) {
          const status = typeof err.status === "string" || typeof err.status === "number"
            ? String(err.status).slice(0, 32) : "?";
          const message = typeof err.message === "string" ? err.message : text;
          throw new Error(`DART ${path} → [${status}] ${message.slice(0, 200)}`);
        }
      }
    }
    throw new Error(`DART ${path} → 비-ZIP 응답 (${buf.length}B): ${head.slice(0, 200)}`);
  }

  private buildUrl(
    path: string,
    params: Record<string, string | number | undefined>,
  ): string {
    const u = new URL(`${DART_BASE_URL}/${path}`);
    u.searchParams.set("crtfc_key", this.apiKey);
    for (const [k, v] of Object.entries(params)) {
      if (v === undefined || v === "") continue;
      u.searchParams.set(k, String(v));
    }
    return u.toString();
  }

  /** 본문을 다 읽을 때까지 timeout 을 유지한다. 헤더에서 풀면 본문이 멈췄을 때 Node 기본값(약 5분)을 기다린다. */
  private async fetch<T>(
    url: string,
    read: (res: Response) => Promise<T>,
    timeout = this.timeout,
  ): Promise<T> {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeout);
    try {
      return await read(await fetch(url, { signal: ctrl.signal }));
    } catch (err) {
      if (ctrl.signal.aborted) throw new Error(`DART 응답 시간 초과 (${timeout / 1000}초)`);
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }
}
