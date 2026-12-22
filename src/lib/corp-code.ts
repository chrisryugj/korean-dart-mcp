/**
 * corp_code 리졸버
 *
 * 문제: LLM은 "삼성전자" 만 아는데, 모든 OpenDART 엔드포인트는 8자리 corp_code 필수.
 * 해결: 서버 기동 시 `corpCode.xml` 전체 덤프를 내려받아 SQLite 로 인덱싱.
 *       첫 호출 시 한 번만 받고, 이후는 캐시 디렉터리에서 재사용 (24h TTL).
 *
 * 최적화: 30MB 전체 XML 문자열과 DOM 트리를 메모리에 펼치지 않고,
 *         ZIP 엔트리 스트림에서 청크 단위로 `<list>` 레코드를 파싱해
 *         임시 SQLite 파일에 2,000건씩 배치 적재한 뒤 인덱스를 생성한다.
 *
 * 엔드포인트: /api/corpCode.xml  (ZIP → CORPCODE.xml)
 * 레코드 형식: <list><corp_code>...</corp_code><corp_name>...</corp_name>
 *              <corp_eng_name>...</corp_eng_name><stock_code>...</stock_code>
 *              <modify_date>...</modify_date></list>
 */

import { mkdirSync, existsSync, unlinkSync, renameSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Readable } from "node:stream";
import { StringDecoder } from "node:string_decoder";
import Database from "better-sqlite3";
import yauzl from "yauzl";
import type { DartClient } from "./dart-client.js";

export interface CorpRecord {
  corp_code: string;
  corp_name: string;
  corp_eng_name?: string;
  stock_code?: string;
  modify_date?: string;
}

export interface CorpCodeResolverOptions {
  /** 캐시 디렉터리 (기본: ~/.korean-dart-mcp) */
  cacheDir?: string;
  /** 디스크 캐시를 무시하고 재다운로드 */
  forceRefresh?: boolean;
  /** 캐시 TTL (ms, 기본 24h) */
  ttlMs?: number;
}

const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000;
const CORP_CODE_RE = /^\d{8}$/;
const STOCK_CODE_RE = /^\d{6}$/;

// corp_code 전량 덤프는 현재 ~30MB 수준. 장기 성장 대비 300MB 상한 적용 (ZIP bomb 방어).
const MAX_CORPCODE_ENTRY_BYTES = 300 * 1024 * 1024;
const MAX_CORPCODE_ZIP_ENTRIES = 16;
const SQLITE_BATCH_SIZE = 2000;

// 영문 corp_name 으로 등록된 한국 상장사 — 한글 query 로 LIKE 매칭이 안 되어
// 자회사로 잘못 resolve 되는 케이스 방어. corp_code 는 OpenDART corpCode.xml 검증 필요.
// "현대차" 같은 약어도 자회사 우선 정렬되는 케이스라 alias 에 포함.
const KOREAN_ALIAS: Record<string, string> = {
  네이버: "00266961", // NAVER
  현대차: "00164742", // 현대자동차
};

const NAMED_ENTITIES: Record<string, string> = {
  lt: "<",
  gt: ">",
  amp: "&",
  quot: '"',
  apos: "'",
};

const FIELD_RE = /<(\w+)>([^<]*)<\/\1>/g;

export function decodeXmlEntities(input: string): string {
  return input.replace(
    /&(?:#x([0-9a-f]+)|#(\d+)|(lt|gt|amp|quot|apos));/gi,
    (_m, hex?: string, dec?: string, named?: string) => {
      if (named) return NAMED_ENTITIES[named.toLowerCase()] ?? "";
      const code = hex ? Number.parseInt(hex, 16) : Number(dec);
      if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return "";
      try {
        return String.fromCodePoint(code);
      } catch {
        return "";
      }
    },
  );
}

function parseCorpRecordBlock(body: string): CorpRecord | null {
  const fields: Record<string, string | undefined> = {};
  FIELD_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = FIELD_RE.exec(body)) !== null) {
    const val = decodeXmlEntities(match[2]).trim();
    if (val) fields[match[1]] = val;
  }
  if (!fields.corp_code || !fields.corp_name) return null;
  return {
    corp_code: fields.corp_code,
    corp_name: fields.corp_name,
    corp_eng_name: fields.corp_eng_name,
    stock_code: fields.stock_code,
    modify_date: fields.modify_date,
  };
}

/**
 * CORPCODE.xml 스트림에서 `<list>...</list>` 레코드를 청크 경계에 안전하게 증분 파싱한다.
 * 태그·엔티티·멀티바이트 UTF-8 문자가 청크 사이에서 잘려도 유실 없이 복원한다.
 */
export async function streamCorpCodeXml(
  stream: Readable,
  onRecord: (record: CorpRecord) => void,
): Promise<number> {
  const decoder = new StringDecoder("utf8");
  let buf = "";
  let count = 0;

  const drain = (isFinal: boolean) => {
    let cursor = 0;
    while (true) {
      const start = buf.indexOf("<list>", cursor);
      if (start === -1) {
        if (!isFinal) {
          // "<list>" 시작 태그가 청크 끝에서 잘린 경우 최대 5글자까지 보존한다.
          const lastLt = buf.lastIndexOf("<");
          buf = lastLt >= cursor && buf.length - lastLt < 8 ? buf.slice(lastLt) : "";
        } else {
          buf = "";
        }
        return;
      }
      const end = buf.indexOf("</list>", start + 6);
      if (end === -1) {
        buf = buf.slice(start);
        return;
      }
      const rec = parseCorpRecordBlock(buf.slice(start + 6, end));
      if (rec) {
        onRecord(rec);
        count++;
      }
      cursor = end + 7;
    }
  };

  for await (const chunk of stream) {
    const text = typeof chunk === "string" ? chunk : decoder.write(chunk as Buffer);
    if (text) {
      buf += text;
      drain(false);
    }
  }
  const tail = decoder.end();
  if (tail) buf += tail;
  drain(true);
  return count;
}

export class CorpCodeResolver {
  private readonly cacheDir: string;
  private readonly dbPath: string;
  private readonly forceRefresh: boolean;
  private readonly ttlMs: number;
  private db: Database.Database | null = null;
  private initPromise: Promise<void> | null = null;

  constructor(opts: CorpCodeResolverOptions = {}) {
    this.cacheDir = opts.cacheDir ?? join(homedir(), ".korean-dart-mcp");
    this.dbPath = join(this.cacheDir, "corp_code.sqlite");
    this.forceRefresh = opts.forceRefresh ?? false;
    this.ttlMs = opts.ttlMs ?? DEFAULT_TTL_MS;
  }

  /** 서버 기동 시 1회 호출. 캐시 유효하면 DB만 열고 끝. */
  async init(client: DartClient): Promise<void> {
    if (this.db) return;
    if (this.initPromise) return this.initPromise;
    // 실패한 promise 를 붙들고 있지 않는다 — 다음 도구 호출 때 다시 시도한다.
    this.initPromise = this.doInit(client).catch((err) => {
      this.initPromise = null;
      throw err;
    });
    return this.initPromise;
  }

  private async doInit(client: DartClient): Promise<void> {
    if (!existsSync(this.cacheDir)) {
      mkdirSync(this.cacheDir, { recursive: true });
    }

    const cacheFresh = !this.forceRefresh && this.isCacheFresh();
    if (cacheFresh) {
      this.db = new Database(this.dbPath, { readonly: false });
      return;
    }

    console.error("[corp-code] 덤프 다운로드 중... (수 초 소요)");
    let zipBuf: Buffer;
    try {
      zipBuf = await client.getZip("corpCode.xml");
    } catch (err) {
      // DART 점검(status 800)·장애 때는 만료된 캐시라도 쓴다. 다음 기동 때 다시 받는다.
      const stale = this.openStaleCache();
      if (stale) {
        this.db = stale;
        console.error(
          "[corp-code] 덤프 다운로드 실패, 만료된 캐시로 진행:",
          err instanceof Error ? err.message : err,
        );
        return;
      }
      throw err;
    }

    console.error("[corp-code] 스트리밍 파싱 및 SQLite 적재 중...");
    this.db = await buildDatabaseFromZipStream(this.dbPath, zipBuf);
    console.error("[corp-code] 준비 완료");
  }

  /** 만료됐더라도 읽을 수 있는 캐시 DB 를 연다. 없거나 깨졌으면 null. */
  private openStaleCache(): Database.Database | null {
    if (!existsSync(this.dbPath)) return null;
    let db: Database.Database | null = null;
    try {
      db = new Database(this.dbPath, { readonly: false });
      // 빈 테이블(적재 도중 끊긴 캐시)은 쓰지 않는다 — 원래 오류를 올리는 편이 낫다.
      if (db.prepare("SELECT 1 FROM corps LIMIT 1").get() === undefined) {
        db.close();
        return null;
      }
      return db;
    } catch {
      db?.close();
      return null;
    }
  }

  private isCacheFresh(): boolean {
    if (!existsSync(this.dbPath)) return false;
    try {
      const db = new Database(this.dbPath, { readonly: true });
      const row = db
        .prepare("SELECT value FROM meta WHERE key = 'updated_at'")
        .get() as { value: string } | undefined;
      db.close();
      if (!row) return false;
      const age = Date.now() - Number(row.value);
      return age < this.ttlMs;
    } catch {
      return false;
    }
  }

  /** 키워드로 회사 검색. alias → 상장사 → 완전일치 → 접두사 → 짧은 이름 → 낮은 종목코드 순. */
  search(keyword: string, limit = 10): CorpRecord[] {
    const db = this.requireDb();
    const k = keyword.trim();
    if (!k) return [];

    // 1. 한글 alias 우선: 영문등록 한국 상장사가 LIKE 매칭에서 누락되는 케이스 방어
    const aliasCode = KOREAN_ALIAS[k];
    let aliased: CorpRecord | undefined;
    if (aliasCode) aliased = this.byCorpCode(aliasCode);

    // 2. 일반 LIKE 검색. 동률 정렬 시 stock_code ASC 추가 (낮은 종목코드 = 오래된 대형사 휴리스틱).
    const like = `%${k}%`;
    const rows = db
      .prepare(
        `SELECT corp_code, corp_name, corp_eng_name, stock_code, modify_date
         FROM corps
         WHERE corp_name LIKE ?
            OR corp_eng_name LIKE ?
         ORDER BY
           (stock_code IS NULL OR stock_code = '') ASC,
           CASE WHEN corp_name = ? THEN 0
                WHEN corp_name LIKE ? THEN 1
                ELSE 2 END,
           length(corp_name) ASC,
           CASE WHEN stock_code IS NULL OR stock_code = '' THEN 1 ELSE 0 END,
           stock_code ASC
         LIMIT ?`,
      )
      .all(like, like, k, `${k}%`, limit) as CorpRecord[];
    const normalized = rows.map(normalize);

    // alias 결과를 1위로 prepend (중복 제거)
    if (aliased) {
      const others = normalized.filter((r) => r.corp_code !== aliased!.corp_code);
      return [aliased, ...others].slice(0, limit);
    }
    return normalized;
  }

  byStockCode(code: string): CorpRecord | undefined {
    const db = this.requireDb();
    const row = db
      .prepare(
        `SELECT corp_code, corp_name, corp_eng_name, stock_code, modify_date
         FROM corps WHERE stock_code = ? LIMIT 1`,
      )
      .get(code) as CorpRecord | undefined;
    return row ? normalize(row) : undefined;
  }

  byCorpCode(code: string): CorpRecord | undefined {
    const db = this.requireDb();
    const row = db
      .prepare(
        `SELECT corp_code, corp_name, corp_eng_name, stock_code, modify_date
         FROM corps WHERE corp_code = ? LIMIT 1`,
      )
      .get(code) as CorpRecord | undefined;
    return row ? normalize(row) : undefined;
  }

  /**
   * 입력 문자열을 단일 corp_code 로 해석.
   *  - 8자리 숫자 → byCorpCode
   *  - 6자리 숫자 → byStockCode
   *  - 그 외 → search() 상위 1건
   */
  resolve(input: string): CorpRecord | undefined {
    const s = input.trim();
    if (CORP_CODE_RE.test(s)) return this.byCorpCode(s);
    if (STOCK_CODE_RE.test(s)) return this.byStockCode(s);
    return this.search(s, 1)[0];
  }

  private requireDb(): Database.Database {
    if (!this.db) {
      throw new Error("CorpCodeResolver.init() 을 먼저 호출하세요.");
    }
    return this.db;
  }
}

function normalize(row: CorpRecord): CorpRecord {
  return {
    corp_code: row.corp_code,
    corp_name: row.corp_name,
    corp_eng_name: row.corp_eng_name || undefined,
    stock_code: row.stock_code && row.stock_code.trim() !== "" ? row.stock_code : undefined,
    modify_date: row.modify_date || undefined,
  };
}

function openCorpCodeZipStream(
  zipBuf: Buffer,
  maxEntryBytes = MAX_CORPCODE_ENTRY_BYTES,
  maxEntries = MAX_CORPCODE_ZIP_ENTRIES,
): Promise<{ stream: Readable; cleanup: () => void }> {
  return new Promise((resolvePromise, rejectPromise) => {
    yauzl.fromBuffer(zipBuf, { lazyEntries: true }, (err, zip) => {
      if (err || !zip) return rejectPromise(err ?? new Error("zip open failed"));
      let settled = false;
      let entryCount = 0;

      const abort = (msg: string) => {
        if (settled) return;
        settled = true;
        try {
          zip.close();
        } catch {
          /* ignore */
        }
        rejectPromise(new Error(msg));
      };

      zip.on("entry", (entry: yauzl.Entry) => {
        if (settled) return;
        entryCount++;
        if (entryCount > maxEntries) {
          return abort(`safe-unzip: 엔트리 수 상한 초과 (>${maxEntries})`);
        }
        if (/\/$/.test(entry.fileName) || !/CORPCODE\.xml$/i.test(entry.fileName)) {
          zip.readEntry();
          return;
        }
        const declared = entry.uncompressedSize ?? 0;
        if (declared > maxEntryBytes) {
          return abort(`safe-unzip: 엔트리 크기 상한 초과: ${entry.fileName} (${declared} > ${maxEntryBytes})`);
        }
        zip.openReadStream(entry, (err2, stream) => {
          if (err2 || !stream) {
            return abort(`stream open failed: ${err2?.message ?? "unknown"}`);
          }
          let actualBytes = 0;
          stream.on("data", (chunk: Buffer) => {
            actualBytes += chunk.length;
            if (actualBytes > maxEntryBytes) {
              stream.destroy(new Error(`safe-unzip: 엔트리 실제 크기 상한 초과: ${entry.fileName}`));
            }
          });
          settled = true;
          resolvePromise({
            stream,
            cleanup: () => {
              try {
                zip.close();
              } catch {
                /* ignore */
              }
            },
          });
        });
      });

      zip.on("end", () => {
        if (!settled) abort("CORPCODE.xml not found in zip");
      });
      zip.on("error", (e) => abort(`zip error: ${e.message}`));
      zip.readEntry();
    });
  });
}

/** 실패해도 무시하는 삭제 — 임시 파일 정리와 옛 판본이 남긴 WAL 사이드카 청소에만 쓴다. */
function discard(path: string): void {
  try {
    if (existsSync(path)) unlinkSync(path);
  } catch {
    /* 다른 프로세스가 잡고 있으면 그대로 둔다 */
  }
}

/**
 * ZIP 스트림에서 CORPCODE.xml 을 직접 읽어 임시 캐시 DB 에 배치 적재한 뒤 원자적으로 교체한다.
 * 전체 XML 문자열이나 12만 건 JS 배열·DOM 트리를 메모리에 보유하지 않는다.
 */
async function buildDatabaseFromZipStream(
  path: string,
  zipBuf: Buffer,
): Promise<Database.Database> {
  const { stream, cleanup } = await openCorpCodeZipStream(zipBuf);
  const tmpPath = `${path}.tmp-${process.pid}-${randomUUID()}`;
  let db: Database.Database | null = null;
  let total = 0;

  try {
    db = new Database(tmpPath);
    // WAL 을 쓰지 않는다 — 사이드카가 없어야 교체가 파일 하나로 끝난다.
    db.pragma("journal_mode = DELETE");
    db.pragma("synchronous = OFF");
    db.pragma("temp_store = MEMORY");
    db.exec(`
      CREATE TABLE corps (
        corp_code TEXT PRIMARY KEY,
        corp_name TEXT NOT NULL,
        corp_eng_name TEXT,
        stock_code TEXT,
        modify_date TEXT
      );
      CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    `);

    const insert = db.prepare(
      `INSERT OR REPLACE INTO corps (corp_code, corp_name, corp_eng_name, stock_code, modify_date)
       VALUES (?, ?, ?, ?, ?)`,
    );
    const flushBatch = db.transaction((items: CorpRecord[]) => {
      for (const r of items) {
        insert.run(
          r.corp_code,
          r.corp_name,
          r.corp_eng_name ?? null,
          r.stock_code ?? null,
          r.modify_date ?? null,
        );
      }
    });

    let batch: CorpRecord[] = [];
    total = await streamCorpCodeXml(stream, (record) => {
      batch.push(record);
      if (batch.length >= SQLITE_BATCH_SIZE) {
        flushBatch(batch);
        batch = [];
      }
    });
    if (batch.length > 0) {
      flushBatch(batch);
      batch = [];
    }

    // 형식이 바뀌어 레코드를 하나도 못 읽은 경우 빈 목록을 24시간 캐시하지 않는다.
    if (total === 0) {
      throw new Error("CORPCODE.xml 에서 회사를 읽지 못했습니다.");
    }

    console.error(`[corp-code] ${total}개 회사 적재 완료, 인덱스 생성 중...`);
    db.exec(`
      CREATE INDEX idx_corps_name ON corps(corp_name);
      CREATE INDEX idx_corps_stock ON corps(stock_code) WHERE stock_code IS NOT NULL AND stock_code != '';
    `);
    db.prepare("INSERT OR REPLACE INTO meta(key, value) VALUES('updated_at', ?)").run(
      String(Date.now()),
    );
    db.prepare("INSERT OR REPLACE INTO meta(key, value) VALUES('count', ?)").run(
      String(total),
    );
    db.close();
    db = null;
  } catch (err) {
    if (db) {
      try {
        db.close();
      } catch {
        /* 이미 닫혔다 */
      }
    }
    discard(tmpPath);
    throw err;
  } finally {
    cleanup();
  }

  try {
    renameSync(tmpPath, path);
    // 옛 판본이 WAL 로 만들어 두고 간 사이드카를 걷어낸다.
    discard(`${path}-wal`);
    discard(`${path}-shm`);
  } catch (err) {
    // 다른 인스턴스가 먼저 교체해 파일을 잡고 있으면 같은 덤프에서 나온 그쪽 결과를 쓴다.
    // 그게 아니라 권한·경로 문제로 실패한 것이면 삼키지 않는다 — 삼키면 빈 DB 를 열어
    // 나중에 "no such table: corps" 로 엉뚱한 곳에서 터진다.
    if (!isUsableCache(path)) {
      discard(tmpPath);
      throw err;
    }
    discard(tmpPath);
  }
  return new Database(path);
}

/** 교체에 실패했을 때, 목적지에 남은 것이 그대로 쓸 수 있는 캐시인지 본다. */
function isUsableCache(path: string): boolean {
  if (!existsSync(path)) return false;
  try {
    const db = new Database(path, { readonly: true });
    try {
      const row = db.prepare("SELECT value FROM meta WHERE key = 'count'").get() as
        | { value: string }
        | undefined;
      return row !== undefined && db.prepare("SELECT 1 FROM corps LIMIT 1").get() !== undefined;
    } finally {
      db.close();
    }
  } catch {
    return false;
  }
}
