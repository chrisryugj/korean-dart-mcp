import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtempSync, rmSync, readFileSync, existsSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { fileURLToPath } from "node:url";
import { deflateRawSync } from "node:zlib";
import { CorpCodeResolver, streamCorpCodeXml, type CorpRecord } from "./corp-code.js";
import type { DartClient } from "./dart-client.js";

/** 윈도우에서 남이 연 파일을 지우거나 옮길 수 없는 상황을 재현하는 스위치. */
const fsFailure = { unlink: false, rename: false };

vi.mock("node:fs", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs")>();
  const eperm = (op: string): NodeJS.ErrnoException => {
    const err = new Error(`EPERM: operation not permitted, ${op}`) as NodeJS.ErrnoException;
    err.code = "EPERM";
    return err;
  };
  return {
    ...real,
    unlinkSync: (...args: Parameters<typeof real.unlinkSync>) => {
      if (fsFailure.unlink) throw eperm("unlink");
      return real.unlinkSync(...args);
    },
    renameSync: (...args: Parameters<typeof real.renameSync>) => {
      if (fsFailure.rename) throw eperm("rename");
      return real.renameSync(...args);
    },
  };
});

/**
 * MCP 클라이언트(예: Claude 데스크톱 앱)는 서버 프로세스를 하나만 띄운다는 보장이 없다.
 * 실제로 앱은 기동 때마다 두 개를 띄우고, 둘 다 같은 캐시 디렉터리를 본다.
 * 캐시가 없거나 TTL 이 지난 순간에는 두 인스턴스가 같은 SQLite 파일을 동시에 다시 만들게 되고,
 * 그때 한쪽이 SqliteError 로 죽으면 프로세스가 통째로 내려가 서버 연결이 끊긴다.
 */

const zipFixture = readFileSync(
  fileURLToPath(new URL("./__fixtures__/corpcode-sample.zip", import.meta.url)),
);

/** getZip 만 쓰는 doInit 경로용 최소 스텁. */
function fakeClient(): DartClient {
  return {
    getZip: async () => zipFixture,
  } as unknown as DartClient;
}

describe("CorpCodeResolver — 캐시 동시 재생성", () => {
  let cacheDir: string;

  beforeEach(() => {
    cacheDir = mkdtempSync(join(tmpdir(), "corp-code-test-"));
    // 덤프 다운로드 진행 로그가 시험 출력을 덮지 않게 막는다.
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    fsFailure.unlink = false;
    fsFailure.rename = false;
    vi.restoreAllMocks();
    rmSync(cacheDir, { recursive: true, force: true });
  });

  it("기존 캐시 파일을 지울 수 없어도 재생성이 실패하지 않는다", async () => {
    const first = new CorpCodeResolver({ cacheDir, forceRefresh: true });
    await first.init(fakeClient());

    // 윈도우에서는 다른 인스턴스가 열어 둔 캐시 파일을 지울 수 없다.
    // 그 상태에서 기존 파일 위에 그대로 스키마를 만들면 SqliteError 로 프로세스가 죽는다.
    fsFailure.unlink = true;

    const second = new CorpCodeResolver({ cacheDir, forceRefresh: true });
    await expect(second.init(fakeClient())).resolves.toBeUndefined();
    expect(second.search("삼성전자")[0]?.corp_code).toBe("00126380");
  });

  it("두 인스턴스가 같은 캐시를 동시에 만들어도 둘 다 살아남는다", async () => {
    const a = new CorpCodeResolver({ cacheDir, forceRefresh: true });
    const b = new CorpCodeResolver({ cacheDir, forceRefresh: true });

    const settled = await Promise.allSettled([a.init(fakeClient()), b.init(fakeClient())]);
    const failed = settled.filter((s) => s.status === "rejected");
    expect(
      failed.map((s) => String((s as PromiseRejectedResult).reason)),
    ).toEqual([]);

    for (const r of [a, b]) {
      expect(r.search("삼성전자")[0]?.corp_code).toBe("00126380");
    }
  });

  it("이미 완성된 캐시 위에 다시 만들어도 내용이 온전하다", async () => {
    const first = new CorpCodeResolver({ cacheDir, forceRefresh: true });
    await first.init(fakeClient());

    const second = new CorpCodeResolver({ cacheDir, forceRefresh: true });
    await second.init(fakeClient());

    expect(second.search("삼성전자")[0]?.corp_code).toBe("00126380");
    expect(second.search("당근마켓")[0]?.corp_code).toBe("01547845");
  });

  it("재생성 뒤 임시 파일을 남기지 않는다", async () => {
    const r = new CorpCodeResolver({ cacheDir, forceRefresh: true });
    await r.init(fakeClient());

    expect(existsSync(join(cacheDir, "corp_code.sqlite"))).toBe(true);
    expect(readdirSync(cacheDir).filter((f) => f.includes(".tmp-"))).toEqual([]);
  });
  it("교체에 실패해도 목적지에 쓸 수 있는 캐시가 있으면 그것을 쓴다", async () => {
    const first = new CorpCodeResolver({ cacheDir, forceRefresh: true });
    await first.init(fakeClient());

    // 다른 인스턴스가 먼저 교체해 목적지를 잡고 있는 상황.
    fsFailure.rename = true;

    const second = new CorpCodeResolver({ cacheDir, forceRefresh: true });
    await expect(second.init(fakeClient())).resolves.toBeUndefined();
    expect(second.search("삼성전자")[0]?.corp_code).toBe("00126380");
    expect(readdirSync(cacheDir).filter((f) => f.includes(".tmp-"))).toEqual([]);
  });

  it("교체에 실패했는데 쓸 수 있는 캐시도 없으면 조용히 넘어가지 않는다", async () => {
    // 권한·경로 문제로 교체가 막힌 경우다. 삼키면 빈 DB 를 열어 나중에
    // "no such table: corps" 로 엉뚱한 곳에서 터진다.
    fsFailure.rename = true;

    const r = new CorpCodeResolver({ cacheDir, forceRefresh: true });
    await expect(r.init(fakeClient())).rejects.toThrow(/EPERM/);
    expect(readdirSync(cacheDir).filter((f) => f.includes(".tmp-"))).toEqual([]);
  });
});

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}

/** method: 8 = deflate, 0 = 압축 안 함 */
function makeSingleZip(filename: string, contentBuf: Buffer, method = 8): Buffer {
  const nameBuf = Buffer.from(filename, "utf8");
  const compressed = method === 0 ? contentBuf : deflateRawSync(contentBuf);
  const crc = crc32(contentBuf);

  const lfh = Buffer.alloc(30 + nameBuf.length);
  lfh.writeUInt32LE(0x04034b50, 0);
  lfh.writeUInt16LE(20, 4);
  lfh.writeUInt16LE(0x0800, 6);
  lfh.writeUInt16LE(method, 8);
  lfh.writeUInt32LE(crc, 14);
  lfh.writeUInt32LE(compressed.length, 18);
  lfh.writeUInt32LE(contentBuf.length, 22);
  lfh.writeUInt16LE(nameBuf.length, 26);
  nameBuf.copy(lfh, 30);

  const cdh = Buffer.alloc(46 + nameBuf.length);
  cdh.writeUInt32LE(0x02014b50, 0);
  cdh.writeUInt16LE(20, 4);
  cdh.writeUInt16LE(20, 6);
  cdh.writeUInt16LE(0x0800, 8);
  cdh.writeUInt16LE(method, 10);
  cdh.writeUInt32LE(crc, 16);
  cdh.writeUInt32LE(compressed.length, 20);
  cdh.writeUInt32LE(contentBuf.length, 24);
  cdh.writeUInt16LE(nameBuf.length, 28);
  nameBuf.copy(cdh, 46);

  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(cdh.length, 12);
  eocd.writeUInt32LE(lfh.length + compressed.length, 16);

  return Buffer.concat([lfh, compressed, cdh, eocd]);
}

describe("streamCorpCodeXml & 방어 검증", () => {
  let cacheDir: string;

  beforeEach(() => {
    cacheDir = mkdtempSync(join(tmpdir(), "corp-code-stream-"));
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(cacheDir, { recursive: true, force: true });
  });

  it("청크 경계(태그·엔티티·멀티바이트 UTF-8 분할)에서도 모든 레코드를 정확히 파싱한다", async () => {
    const xml = Buffer.from(
      `<result>
        <list><corp_code>00126380</corp_code><corp_name>삼성전자 &amp; 자회사</corp_name><stock_code>005930</stock_code><modify_date>20261216</modify_date></list>
        <list><corp_code>00266961</corp_code><corp_name>NAVER &#40;네이버&#41;</corp_name><corp_eng_name>NAVER &lt;Corp&gt;&#x21;</corp_eng_name><stock_code>035420</stock_code></list>
        <list><corp_code></corp_code><corp_name>코드누락스킵</corp_name></list>
      </result>`,
      "utf8",
    );

    const stream = new PassThrough();
    const out: CorpRecord[] = [];
    const done = streamCorpCodeXml(stream, (r) => out.push(r));

    for (let i = 0; i < xml.length; i += 7) {
      stream.write(xml.subarray(i, i + 7));
    }
    stream.end();

    expect(await done).toBe(2);
    expect(out).toEqual([
      {
        corp_code: "00126380",
        corp_name: "삼성전자 & 자회사",
        corp_eng_name: undefined,
        stock_code: "005930",
        modify_date: "20261216",
      },
      {
        corp_code: "00266961",
        corp_name: "NAVER (네이버)",
        corp_eng_name: "NAVER <Corp>!",
        stock_code: "035420",
        modify_date: undefined,
      },
    ]);
  });

  it("빈 CORPCODE.xml 이면 캐시 파일을 남기지 않고 오류를 던진다", async () => {
    const emptyZip = makeSingleZip("CORPCODE.xml", Buffer.from("<result></result>", "utf8"));
    const resolver = new CorpCodeResolver({ cacheDir, forceRefresh: true });
    await expect(
      resolver.init({ getZip: async () => emptyZip } as unknown as DartClient),
    ).rejects.toThrow(/읽지 못했습니다/);
    expect(existsSync(join(cacheDir, "corp_code.sqlite"))).toBe(false);
    expect(readdirSync(cacheDir).filter((f) => f.includes(".tmp-"))).toEqual([]);
  });

  async function loadResolver(zip: Buffer): Promise<CorpCodeResolver> {
    const resolver = new CorpCodeResolver({ cacheDir, forceRefresh: true });
    await resolver.init({ getZip: async () => zip } as unknown as DartClient);
    return resolver;
  }
  /** 덤프 한 벌을 적재해 삼성전자를 찾아본다. */
  async function load(zip: Buffer): Promise<string | undefined> {
    return (await loadResolver(zip)).search("삼성전자")[0]?.corp_code;
  }
  const record = (code: string, name: string, stock = " ", eng = "", modified = "") =>
    `<list><corp_code>${code}</corp_code><corp_name>${name}</corp_name>` +
    `<stock_code>${stock}</stock_code><corp_eng_name>${eng}</corp_eng_name>` +
    `<modify_date>${modified}</modify_date></list>\n`;
  const dump = (body: string) =>
    Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>\n<result>\n${body}</result>\n`, "utf8");

  it("후보는 상장사부터 보여 주고 단일 조회는 회사명과 상장사 영문명의 완전일치를 우선한다", async () => {
    const xml = dump(
      record("00000001", "가온전자", "123456", "Gaon Electronics") +
        record("00000002", "가온", "", "Gaon") +
        record("00000003", "다온", "", "다온") +
        record("00000004", "라온홀딩스", "234567", "RAON"),
    );
    const r = await loadResolver(makeSingleZip("CORPCODE.xml", xml));
    expect(r.search("가온", 1)[0]?.corp_name).toBe("가온전자");
    expect(r.resolve(" 가온 ")?.corp_code).toBe("00000002");
    expect(r.resolve("raon")?.corp_code).toBe("00000004");
    // 비상장 "가온" 의 영문명과 같아도 상장사를 먼저 고른다(실제 자료의 POSCO, YG)
    expect(r.resolve("gaon")?.corp_code).toBe("00000001");
    expect(r.resolve("다온")?.corp_code).toBe("00000003");
    expect(r.resolve("가온전")?.corp_code).toBe("00000001");
    expect(r.resolve("%")).toBeUndefined();
    expect(r.resolve("_")).toBeUndefined();
  });

  it("회사명과 영문명이 대소문자만 다른 두 법인도 모두 후보로 알린다", async () => {
    const xml = dump(record("00000001", "GAON", "123456") + record("00000002", "가온", "234567", "Gaon"));
    const r = await loadResolver(makeSingleZip("CORPCODE.xml", xml));
    expect(() => r.resolve("gAoN")).toThrow(/00000001\(종목코드 123456\), 00000002\(종목코드 234567\)$/);
  });

  it("이름이 같은 법인 가운데 종목코드가 있는 곳이 하나면 그 회사로 조회한다", async () => {
    const same = Array.from({ length: 60 }, (_, i) => record(String(10000000 + i), "가온", "", "", "20260101")).join("");
    const r = await loadResolver(makeSingleZip("CORPCODE.xml", dump(same + record("90000000", "가온", "123456", "", "20170630"))));
    expect(r.resolve("가온")?.corp_code).toBe("90000000");
  });

  it("상장사끼리 이름이 같으면 고르지 않고 종목코드와 변경일을 최근 순으로 알린다", async () => {
    // 삼성물산의 실제 두 법인: 2015년 합병 전 법인의 종목코드가 더 낮아 0.10.8 까지 옛 법인으로 조회했다.
    const xml = dump(record("00126229", "삼성물산", "000830", "", "20170630") + record("00149655", "삼성물산", "028260", "", "20260323") +
      record("00000009", "삼성물산"));
    const r = await loadResolver(makeSingleZip("CORPCODE.xml", xml));
    expect(() => r.resolve("삼성물산"))
      .toThrow(/00149655\(종목코드 028260, 20260323 변경\), 00126229\(종목코드 000830, 20170630 변경\)$/);
    expect(r.resolve("028260")?.corp_code).toBe("00149655");
  });

  it("서로 다른 법인의 이름이 일치하면 코드를 요청하고 코드와 알려진 별칭은 우선한다", async () => {
    const xml = dump(
      record("00000001", "가온", "123456") +
        record("00000002", "네이버", "234567", "가온") +
        record("00000003", "123456", "", "00000002") +
        record("00266961", "NAVER"),
    );
    const r = await loadResolver(makeSingleZip("CORPCODE.xml", xml));
    expect(() => r.resolve("가온")).toThrow(/법인코드/);
    expect(r.resolve("123456")?.corp_code).toBe("00000001");
    expect(r.resolve("00000002")?.corp_name).toBe("네이버");
    expect(r.resolve("네이버")?.corp_code).toBe("00266961");
  });

  it("상장사 50곳에 가린 동명 법인의 코드를 오류에서 확인하고 선택할 수 있다", async () => {
    const listed = Array.from({ length: 50 }, (_, i) =>
      record(String(10000000 + i), `가온전자${i}`, String(100000 + i))).join("");
    const xml = dump(listed + record("00000001", "가온") + record("00000002", "가온"));
    const r = await loadResolver(makeSingleZip("CORPCODE.xml", xml));
    expect(r.search("가온", 50).every((row) => row.stock_code)).toBe(true);
    expect(() => r.resolve("가온")).toThrow(/00000001.*00000002/);
    expect(r.resolve("00000002")?.corp_code).toBe("00000002");
  });

  it.each([50, 51])("동명 법인 %i곳 중 50곳까지만 표시하고 생략한 경우에만 알린다", async (count) => {
    const codes = Array.from({ length: count }, (_, i) => String(10000000 + i));
    const xml = dump(codes.map((code) => record(code, "가온")).reverse().join(""));
    const r = await loadResolver(makeSingleZip("CORPCODE.xml", xml));
    const shown = codes.slice(0, 50).join(", ");
    const suffix = count === 51 ? /\. 처음 50건만 표시했습니다\. 후보가 더 있습니다\./.source : "";
    expect(() => r.resolve("가온")).toThrow(new RegExp(`일치 코드 ${shown}${suffix}$`));
  });

  it("부분 검색에서 밑줄, 퍼센트, 이스케이프 문자도 그대로 찾는다", async () => {
    const xml = dump(
      record("00000001", "AxB", "123456") +
        record("00000002", "A%B전자", "", "C_D! Inc"),
    );
    const r = await loadResolver(makeSingleZip("CORPCODE.xml", xml));
    expect(r.resolve("A_B")).toBeUndefined();
    expect(r.resolve("%")?.corp_code).toBe("00000002");
    expect(r.resolve("_")?.corp_code).toBe("00000002");
    expect(r.search("A%B").map((c) => c.corp_code)).toEqual(["00000002"]);
    expect(r.resolve("C_D!")?.corp_code).toBe("00000002");
  });

  it("압축하지 않은 ZIP 도 읽는다", async () => {
    expect(await load(makeSingleZip("CORPCODE.xml", dump(record("00126380", "삼성전자")), 0))).toBe("00126380");
  });

  it("CDATA 와 주석이 든 회사를 빠뜨리지 않는다", async () => {
    const out: CorpRecord[] = [];
    const xml = dump(
      record("00000001", "<![CDATA[가 & 나 <다>]]>") +
        record("00000002", "라<!-- <corp_name>바</corp_name> -->마"),
    );
    expect(await streamCorpCodeXml(PassThrough.from([xml]), (r) => out.push(r))).toBe(2);
    expect(out.map((r) => r.corp_name)).toEqual(["가 & 나 <다>", "라마"]);
  });

  it("중간에 끊긴 덤프는 앞부분만 싣지 않고 오류를 던진다", async () => {
    const xml = dump(record("00126380", "삼성전자") + record("00266961", "NAVER"));
    const cuts = [xml.indexOf("NAVER") + 2, xml.indexOf("</list>") + 9, xml.lastIndexOf("</corp_name>") + 12];
    for (const cut of cuts) {
      await expect(load(makeSingleZip("CORPCODE.xml", xml.subarray(0, cut)))).rejects.toThrow(/중간에 끊겼습니다/);
    }
    expect(readdirSync(cacheDir)).toEqual([]);
  });

  it("레코드가 끝나지 않는 덤프를 끝까지 모으지 않는다", async () => {
    const chunk = Buffer.alloc(64 * 1024, "a");
    let read = 0;
    const endless = PassThrough.from(
      (function* () {
        yield Buffer.from("<result><list>");
        for (; read < 1000; read++) yield chunk;
      })(),
    );
    await expect(streamCorpCodeXml(endless, () => {})).rejects.toThrow(/형식이 다릅니다/);
    expect(read).toBeLessThan(50);
  });

  it("실제로 풀린 크기가 상한을 넘으면 멈춘다", async () => {
    const xml = dump(record("00126380", "삼성전자"));
    await expect(streamCorpCodeXml(PassThrough.from([xml]), () => {}, xml.length - 1)).rejects.toThrow(/상한 초과/);
    await expect(streamCorpCodeXml(PassThrough.from([xml]), () => {}, xml.length)).resolves.toBe(1);
  });

  it("새 덤프가 깨졌으면 만료된 캐시로 계속한다", async () => {
    expect(await load(zipFixture)).toBe("00126380");
    for (const bad of ["<result></result>", "<result><list><corp_code>00000001</corp_code>"]) {
      expect(await load(makeSingleZip("CORPCODE.xml", Buffer.from(bad, "utf8")))).toBe("00126380");
    }
    expect(readdirSync(cacheDir)).toEqual(["corp_code.sqlite"]);
  });

  it("ZIP 에 CORPCODE.xml 이 없으면 거부한다", async () => {
    const badZip = makeSingleZip("OTHER.xml", Buffer.from("<foo/>", "utf8"));
    const resolver = new CorpCodeResolver({ cacheDir, forceRefresh: true });
    await expect(
      resolver.init({ getZip: async () => badZip } as unknown as DartClient),
    ).rejects.toThrow(/CORPCODE\.xml not found/);
  });
});
