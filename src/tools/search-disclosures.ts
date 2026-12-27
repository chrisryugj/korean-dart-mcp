/**
 * search_disclosures — 공시 검색 + 프리셋 배치 + 페이지 병렬화
 *
 * 세 모드 지원:
 *   1. 페이지 모드 (기본): 단일 페이지 (page+size)
 *   2. 프리셋 모드: `preset` 지정 → DART pblntf_ty + report_nm 정규식 자동 + 전량 수집
 *   3. 전량 모드: `all_pages: true` → 필터 없이 기간 전체 병렬 수집
 *
 * 페이지 병렬화: 1페이지 먼저 → total_page 확인 → 나머지 병렬 (동시 5개)
 * 기존 list_recent_filings 는 이 도구의 preset 모드로 흡수.
 *
 * 참고: https://opendart.fss.or.kr/guide/detail.do?apiGrpCd=DS001&apiId=2019018
 */

import { z } from "zod";
import { calendarDay, defineTool, failureCause, resolveCorp, statusCause } from "./_helpers.js";
import type { DartClient } from "../lib/dart-client.js";

// OpenDART 공시유형 (pblntf_ty) — enum 노출용 별칭
const KIND_MAP = {
  periodic: "A",
  major: "B",
  issuance: "C",
  holdings: "D",
  other: "E",
  audit: "F",
  fund: "G",
  abs: "H",
  exchange: "I",
  ftc: "J",
} as const;

interface Preset {
  kind: string | null;
  keyword: RegExp | null;
  label: string;
}

// 정정 전용 검색과 일반 프리셋의 정정 제외가 같은 표기를 보도록 한다.
const CORRECTION = /\[\s*(?:(?:기재|첨부)\s*정정|정정(?:신고(?:\(보고\))?)?|첨부\s*추가)\s*\]/;

const PRESETS: Record<string, Preset> = {
  // 자기주식
  treasury_buy: { kind: "B", keyword: /자기주식.*취득/, label: "자기주식 취득 결정" },
  treasury_sell: { kind: "B", keyword: /자기주식.*처분/, label: "자기주식 처분 결정" },
  treasury_trust: { kind: "B", keyword: /자기주식.*신탁/, label: "자기주식 신탁 계약" },
  // 사채 발행
  cb_issue: { kind: "B", keyword: /전환사채/, label: "전환사채(CB) 발행결정" },
  bw_issue: { kind: "B", keyword: /신주인수권부사채/, label: "신주인수권부사채(BW) 발행결정" },
  eb_issue: { kind: "B", keyword: /교환사채/, label: "교환사채(EB) 발행결정" },
  // 자본 증감
  rights_offering: { kind: "B", keyword: /유상증자/, label: "유상증자 결정" },
  bonus_issue: { kind: "B", keyword: /무상증자/, label: "무상증자 결정" },
  capital_reduction: { kind: "B", keyword: /감자/, label: "감자 결정" },
  // 지배구조
  merger: { kind: "B", keyword: /합병/, label: "합병 결정" },
  split: { kind: "B", keyword: /분할/, label: "분할 결정" },
  stock_exchange: { kind: "B", keyword: /주식교환|주식이전/, label: "주식교환·이전" },
  // 양수도
  business_transfer: { kind: "B", keyword: /영업양도/, label: "영업양도" },
  business_acquisition: { kind: "B", keyword: /영업양수/, label: "영업양수" },
  // 지분
  large_holding_5pct: { kind: "D", keyword: null, label: "지분공시 전체(5%룰+임원지분)" },
  // 정기공시
  annual_report: { kind: "A", keyword: /사업보고서/, label: "사업보고서" },
  half_report: { kind: "A", keyword: /반기보고서/, label: "반기보고서" },
  quarterly_report: { kind: "A", keyword: /분기보고서/, label: "분기보고서" },
  // 감사
  audit_report: { kind: "F", keyword: null, label: "외부감사 관련 공시 전체" },
  // 정정
  correction_all: {
    kind: null,
    keyword: CORRECTION,
    label: "정정공시 전체",
  },
  // 부실/소송
  insolvency: {
    kind: "B",
    keyword: /부도발생|영업정지|회생절차|해산사유|채권은행/,
    label: "부실·법적 리스크",
  },
  litigation: { kind: "B", keyword: /소송/, label: "소송 제기" },
};
const PRESET_KEYS = Object.keys(PRESETS) as [string, ...string[]];

const Input = z.object({
  corp: z.string().trim().min(1, "회사를 지정하려면 회사명이나 코드를 입력하세요.").optional().describe("회사명/종목코드/corp_code. 생략 시 전체"),
  begin: z.string().optional().describe("시작일 YYYY-MM-DD (생략 시 기본값)"),
  end: z.string().optional().describe("종료일 (생략 시 오늘)"),
  days: z
    .number()
    .int()
    .min(1)
    .max(365)
    .optional()
    .describe("begin 대신 종료일 기준 과거 N일 (preset 모드 기본 7, 일반 90)"),
  kind: z
    .enum(Object.keys(KIND_MAP) as [keyof typeof KIND_MAP, ...(keyof typeof KIND_MAP)[]])
    .optional()
    .describe(
      "공시유형: periodic/major/issuance/holdings/audit/other/fund/abs/exchange/ftc",
    ),
  preset: z
    .enum(PRESET_KEYS)
    .optional()
    .describe(
      "프리셋 22종: treasury_buy/sell/trust · cb/bw/eb_issue · rights_offering/bonus_issue/capital_reduction · merger/split/stock_exchange · business_transfer/acquisition · large_holding_5pct · annual_report/half_report/quarterly_report · audit_report · correction_all · insolvency · litigation. 지정 시 kind·키워드 자동 + 전량 페이지 병렬 수집.",
    ),
  final_only: z.boolean().default(false).describe("최종보고서만 (정정된 공시는 마지막 정정본)"),
  include_corrections: z
    .boolean()
    .optional()
    .describe("정정공시 포함 (배치 모드). 미지정 시 preset 은 제외, all_pages 는 포함. correction_all 과 final_only 는 항상 포함."),
  all_pages: z
    .boolean()
    .default(false)
    .describe("preset 없이도 기간 전체를 병렬 수집. true 시 page/size 대신 limit 적용."),
  page: z.number().int().min(1).default(1).describe("페이지 모드 시 페이지 번호"),
  size: z.number().int().min(1).max(100).default(20).describe("페이지 모드 시 페이지 크기"),
  limit: z
    .number()
    .int()
    .min(1)
    .max(3000)
    .default(500)
    .describe("배치 모드 최종 반환 개수 상한"),
  concurrency: z
    .number()
    .int()
    .min(1)
    .max(10)
    .default(5)
    .describe(
      "배치 모드 페이지 병렬 동시성 (1~10, 기본 5). 높이면 빠르지만 DART 일일 20,000건 한도/분당 쿼터 근접 위험.",
    ),
});

interface ListItem {
  rcept_no: string;
  corp_cls: string;
  corp_name: string;
  corp_code: string;
  report_nm: string;
  rcept_dt: string;
  flr_nm?: string;
  rm?: string;
  [k: string]: string | undefined;
}

interface DartListResp {
  status: string;
  message: string;
  page_no?: number;
  page_count?: number;
  total_count?: number;
  total_page?: number;
  list?: ListItem[];
}

function ymd(d: Date): string {
  const y = String(d.getUTCFullYear()).padStart(4, "0");
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}${m}${day}`;
}

function daysBefore(end: string, n: number): string {
  const d = parseYmd(end);
  d.setUTCDate(d.getUTCDate() - n);
  return ymd(d);
}

function parseYmd(s: string): Date {
  const d = new Date(0);
  d.setUTCFullYear(Number(s.slice(0, 4)), Number(s.slice(4, 6)) - 1, Number(s.slice(6, 8)));
  // Date의 자동 이월로 2월 30일이 3월 1일로 조용히 바뀌지 않도록 한다.
  if (!/^\d{8}$/.test(s) || d.getUTCFullYear() < 1 || ymd(d) !== s) {
    throw new Error("유효한 달력 날짜가 아닙니다. " + s);
  }
  return d;
}

/** [bgn, end] 구간을 chunkDays 이하로 분할. 마지막 청크는 end 고정. */
function splitDateRange(bgn: string, end: string, chunkDays: number): Array<{ bgn: string; end: string }> {
  const out: Array<{ bgn: string; end: string }> = [];
  let cursor = parseYmd(bgn);
  const last = parseYmd(end);
  while (cursor.getTime() <= last.getTime()) {
    if (out.length >= 40) {
      throw new Error("기간이 너무 깁니다. 분할 상한은 40구간입니다. 회사를 지정하거나 기간을 줄이세요.");
    }
    const chunkEnd = new Date(cursor);
    chunkEnd.setUTCDate(chunkEnd.getUTCDate() + chunkDays - 1);
    if (chunkEnd.getTime() > last.getTime()) chunkEnd.setTime(last.getTime());
    out.push({ bgn: ymd(cursor), end: ymd(chunkEnd) });
    cursor = new Date(chunkEnd);
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return out;
}

// OpenDART는 숫자와 숫자 문자열을 함께 반환할 수 있다.
function count(value: unknown): number | null {
  const n = typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value;
  return typeof n === "number" && Number.isSafeInteger(n) && n >= 0 ? n : null;
}

type Scope = { bgn_de: string; end_de: string; corp_code?: string };
async function requestPage(client: DartClient, params: Record<string, string | number | undefined>) {
  try {
    return await client.getJson<DartListResp>("list.json", params);
  } catch (e) {
    throw new Error("DART 공시 목록 통신 실패" + failureCause(e));
  }
}

/** 전체 0건으로 확정할 수 있는 경우는 첫 쪽의 정상적인 자료 없음 응답뿐이다. */
function readPage(
  raw: DartListResp,
  requested: number,
  size: number,
  seen: Set<string>,
  warn: (message: string) => void,
  scope: Scope,
  chunk: Scope = scope,
) {
  if (typeof raw?.status !== "string" || !/^\d{3}$/.test(raw.status)) throw new Error("DART 공시 목록 응답 코드 오류");
  if (raw.status !== "000" && raw.status !== "013") {
    throw new Error("DART list 오류 " + statusCause(raw.status));
  }
  const page = count(raw.page_no) ?? requested;
  const total = count(raw.total_count);
  const pages = count(raw.total_page);
  const rows = raw.list ?? [];
  if (!Array.isArray(rows)) throw new Error("DART 공시 목록 응답 형식이 잘못됐습니다.");
  if (raw.page_no != null && count(raw.page_no) !== requested) {
    warn("요청과 다른 쪽을 받았습니다.");
  }
  if ((raw.total_count != null && total === null) || (raw.total_page != null && pages === null)) {
    warn("전체 공시 건수 또는 쪽 수를 해석할 수 없습니다.");
  }
  if (raw.status === "013") {
    const empty = requested === 1 && page === 1 && !total && !pages && !rows.length;
    if (!empty) warn("자료 없음(013) 응답으로 전체 공시 건수를 확인할 수 없습니다.");
    return { items: [] as ListItem[], page, total: empty ? 0 : null, pages: empty ? 0 : null, fetched: 0 };
  }
  if (!rows.length) warn("성공 응답의 공시 목록이 비었습니다.");
  if (raw.page_count != null && count(raw.page_count) !== size) warn("응답의 쪽 크기가 요청과 다릅니다.");
  if (pages !== null && page > pages) warn(`응답의 전체 쪽 수(${pages})가 현재 쪽보다 작습니다.`);
  if (total === null && pages !== null && page < pages && rows.length !== size) {
    warn("마지막 쪽이 아닌데 요청한 크기와 받은 공시 건수가 다릅니다.");
  }
  if (total !== null) {
    if (pages !== null && Math.ceil(total / size) !== pages) warn("전체 공시 건수와 쪽 수가 일치하지 않습니다.");
    const expected = Math.max(0, Math.min(size, total - (page - 1) * size));
    if (rows.length !== expected) warn(`총수 기준 예상 ${expected}건과 받은 ${rows.length}건이 다릅니다.`);
  }
  const items: ListItem[] = [];
  let duplicates = 0;
  let invalid = 0;
  let misplaced = 0;
  for (const item of rows) {
    // 다른 법인의 행이 정상 접수번호를 차지해 뒤의 정상 행을 가리지 않도록 먼저 대조한다.
    const day = calendarDay(item?.rcept_dt);
    if (!day || day < scope.bgn_de || day > scope.end_de
        || (scope.corp_code !== undefined && item.corp_code !== scope.corp_code)
        || typeof item.report_nm !== "string" || !item.report_nm.trim()
        || typeof item.rcept_no !== "string" || !/^\d{14}$/.test(item.rcept_no)) {
      invalid++;
      continue;
    }
    if (day < chunk.bgn_de || day > chunk.end_de) misplaced++;
    if (seen.has(item.rcept_no)) { duplicates++; continue; }
    seen.add(item.rcept_no);
    items.push(day === item.rcept_dt ? item : { ...item, rcept_dt: day });
  }
  if (invalid) warn(`대상 법인·기간·접수정보가 일치하지 않는 공시 ${invalid}건 제외`);
  if (misplaced) warn(`분할 구간 밖의 공시 ${misplaced}건이 섞여 있습니다.`);
  if (duplicates) warn(`중복 접수번호 ${duplicates}건을 제외했습니다.`);
  return { items, page, total, pages, fetched: rows.length ? 1 : 0 };
}

function coverage(warnings: string[], limited = false) {
  const details = warnings.slice(0, 8);
  if (warnings.length > details.length) details.push(`외 ${warnings.length - details.length}건`);
  return {
    truncated: limited || warnings.length > 0,
    ...(warnings.length ? { warning: "일부만 확인했습니다. 전체 공시 유무와 건수는 확정할 수 없습니다. " + details.join(" ") } : {}),
  };
}

/** 첫 쪽의 전체 쪽 수를 기준으로 2쪽부터 동시성 한도 안에서 요청한다. */
async function fetchAllPages(
  client: DartClient,
  baseParams: Scope & Record<string, string | number | undefined>,
  scope: Scope,
  concurrency: number,
  seen: Set<string>,
  warnings: string[],
) {
  const range = `${baseParams.bgn_de}~${baseParams.end_de}`;
  const warn = (message: string) => { warnings.push(`${range} ${message}`); };
  const request = (page: number) => requestPage(client, {
    ...baseParams, page_no: page, page_count: 100,
  });
  const read = (raw: DartListResp, page: number) =>
    readPage(raw, page, 100, seen, (message) => warn(`${page}쪽 ${message}`), scope, baseParams);
  const first = read(await request(1), 1);
  const items = first.items;
  let fetched = first.fetched;
  const reported = first.pages ?? Math.max(1, Math.ceil((first.total ?? 0) / 100));
  const last = Math.min(reported, 30);
  if (reported > last) warn(`전체 ${reported}쪽 중 ${last}쪽까지만 요청했습니다.`);
  if (first.pages === null && first.total === null) warn("전체 쪽 수와 건수가 모두 미확인입니다.");
  let total = first.total;
  for (let start = 2; start <= last; start += concurrency) {
    const batch = Array.from({ length: Math.min(concurrency, last - start + 1) }, (_, i) => start + i);
    // 통신·인증·한도 오류가 나면 앞에서 모은 자료를 성공으로 반환하지 않는다.
    const responses = await Promise.all(batch.map(request));
    for (const [i, raw] of responses.entries()) {
      const page = batch[i];
      const result = read(raw, page);
      if (result.pages !== null && result.pages !== reported) warn(`${page}쪽에서 전체 쪽 수가 바뀌었습니다.`);
      if (result.total !== null && total !== null && result.total !== total) warn(`${page}쪽에서 전체 공시 건수가 바뀌었습니다.`);
      total ??= result.total;
      items.push(...result.items);
      fetched += result.fetched;
    }
  }
  if (total !== null && total !== items.length) warn(`응답 총수 ${total}건 중 고유 접수번호 ${items.length}건을 확인했습니다.`);
  return { items, fetched };
}

export const searchDisclosuresTool = defineTool({
  name: "search_disclosures",
  description:
    "DART 공시 검색 (3 모드): " +
    "기본(단일 페이지, page+size), preset(22개 프리셋 자동 필터+전량 병렬), all_pages(프리셋 없이 기간 전체 병렬). " +
    "일부만 확인한 경우 truncated와 warning을 확인하세요. rcept_no로 download_document / get_attachments 연동.",
  input: Input,
  handler: async (ctx, args) => {
    const isBatch = Boolean(args.preset) || args.all_pages;

    // 기간 기본값
    const defaultDays = args.preset ? 7 : 90;
    const today = new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10);
    const end_de = calendarDay(args.end === undefined ? today : args.end);
    if (!end_de) throw new Error("유효한 달력 날짜를 종료일로 입력하세요.");
    const bgn_de = calendarDay(args.begin === undefined ? daysBefore(end_de, args.days ?? defaultDays) : args.begin);
    if (!bgn_de) throw new Error("유효한 달력 날짜를 시작일로 입력하세요.");
    if (bgn_de > end_de) throw new Error("시작일이 종료일보다 늦습니다.");

    // corp 해석
    let corp_code: string | undefined;
    let resolved: { corp_code: string; corp_name: string } | null = null;
    if (args.corp !== undefined) {
      const r = resolveCorp(ctx.resolver, args.corp);
      corp_code = r.corp_code;
      resolved = { corp_code: r.corp_code, corp_name: r.corp_name };
    }

    // 프리셋 적용 → kind 자동
    const preset = args.preset ? PRESETS[args.preset] : null;
    const pblntf_ty =
      preset?.kind ?? (args.kind ? KIND_MAP[args.kind] : undefined);

    const baseParams = {
      corp_code,
      bgn_de,
      end_de,
      pblntf_ty,
      last_reprt_at: args.final_only ? "Y" : undefined,
    };

    const warnings: string[] = [];
    const seen = new Set<string>();
    if (!isBatch) {
      // === 단일 페이지 모드 ===
      const raw = await requestPage(ctx.client, {
        ...baseParams,
        page_no: args.page,
        page_count: args.size,
      });
      const result = readPage(raw, args.page, args.size, seen,
        (message) => { warnings.push(`${args.page}쪽 ${message}`); }, baseParams);
      return {
        mode: "page",
        period: { start: bgn_de, end: end_de },
        corp: resolved,
        total_count: warnings.length ? null : result.total,
        page: result.page,
        total_pages: warnings.length ? null : result.pages,
        ...coverage(warnings),
        items: result.items,
      };
    }

    // 회사 미지정 시 공식 조회 제한은 3개월이다. 이 도구는 양 끝을 포함한 90일씩 나눈다.
    const chunks = corp_code ? [{ bgn: bgn_de, end: end_de }] : splitDateRange(bgn_de, end_de, 90);
    const collected: ListItem[] = [];
    let totalPages = 0;
    for (const chunk of chunks) {
      const { items, fetched } = await fetchAllPages(
        ctx.client,
        { ...baseParams, bgn_de: chunk.bgn, end_de: chunk.end },
        baseParams, args.concurrency, seen, warnings,
      );
      collected.push(...items);
      totalPages += fetched;
    }

    // DART 는 한 응답 안에서도 [첨부추가] 를 앞에 두는 등 날짜순이 아닐 때가 있다.
    // 최신순으로 맞춰야 limit 이 오래된 쪽을 자른다.
    collected.sort((a, b) => b.rcept_dt.localeCompare(a.rcept_dt));

    // 정정 제외는 preset 의 기본값이다. all_pages 는 기간 전체를 돌려준다.
    const includeCorrections =
      args.preset === "correction_all" || args.final_only || (args.include_corrections ?? !preset);

    const filtered = collected.filter((item) => {
      if (!includeCorrections && CORRECTION.test(item.report_nm)) {
        return false;
      }
      if (preset?.keyword && !preset.keyword.test(item.report_nm)) return false;
      return true;
    });
    const limited = filtered.slice(0, args.limit);

    return {
      mode: "batch",
      preset: args.preset ?? null,
      preset_label: preset?.label ?? null,
      period: { start: bgn_de, end: end_de },
      corp: resolved,
      include_corrections: includeCorrections,
      chunks: chunks.length > 1 ? chunks.length : undefined,
      pages_fetched: totalPages,
      ...coverage(warnings, limited.length < filtered.length),
      total_fetched: collected.length,
      matched: filtered.length,
      returned: limited.length,
      items: limited.map((it) => ({
        rcept_no: it.rcept_no,
        rcept_dt: it.rcept_dt,
        corp_name: it.corp_name,
        corp_code: it.corp_code,
        corp_cls: it.corp_cls,
        report_nm: it.report_nm,
        flr_nm: it.flr_nm ?? null,
      })),
    };
  },
});
