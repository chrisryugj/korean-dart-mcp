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
import { defineTool, normalizeDate, resolveCorp } from "./_helpers.js";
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
    keyword: /\[기재정정\]|\[첨부정정\]|\[첨부추가\]/,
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
  corp: z.string().optional().describe("회사명/종목코드/corp_code. 생략 시 전체"),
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
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}${m}${day}`;
}

function daysBefore(end: string, n: number): string {
  const d = parseYmd(end);
  d.setDate(d.getDate() - n);
  return ymd(d);
}

function parseYmd(s: string): Date {
  return new Date(
    parseInt(s.slice(0, 4), 10),
    parseInt(s.slice(4, 6), 10) - 1,
    parseInt(s.slice(6, 8), 10),
  );
}

function daysBetween(a: string, b: string): number {
  const ms = parseYmd(b).getTime() - parseYmd(a).getTime();
  return Math.floor(ms / (24 * 3600 * 1000));
}

/** [bgn, end] 구간을 chunkDays 이하로 분할. 마지막 청크는 end 고정. */
function splitDateRange(bgn: string, end: string, chunkDays: number): Array<{ bgn: string; end: string }> {
  const out: Array<{ bgn: string; end: string }> = [];
  let cursor = parseYmd(bgn);
  const last = parseYmd(end);
  while (cursor.getTime() <= last.getTime()) {
    const chunkEnd = new Date(cursor);
    chunkEnd.setDate(chunkEnd.getDate() + chunkDays - 1);
    if (chunkEnd.getTime() > last.getTime()) chunkEnd.setTime(last.getTime());
    out.push({ bgn: ymd(cursor), end: ymd(chunkEnd) });
    cursor = new Date(chunkEnd);
    cursor.setDate(cursor.getDate() + 1);
  }
  return out;
}

/** total_page 파악 후 2..N 페이지 병렬 수집 (동시성 제한). */
async function fetchAllPages(
  client: DartClient,
  baseParams: Record<string, string | number | undefined>,
  concurrency = 5,
): Promise<{ items: ListItem[]; totalPages: number; truncated: boolean }> {
  const first = await client.getJson<DartListResp>("list.json", {
    ...baseParams,
    page_no: 1,
    page_count: 100,
  });
  if (first.status === "013") return { items: [], totalPages: 0, truncated: false };
  if (first.status !== "000") {
    throw new Error(`DART list 오류 [${first.status}]: ${first.message}`);
  }
  const items: ListItem[] = [...(first.list ?? [])];
  const totalPages = Math.min(first.total_page ?? 1, 30); // 상한 30 페이지(=3000건)
  const truncated = (first.total_page ?? 1) > totalPages;
  if (totalPages <= 1) return { items, totalPages, truncated };

  const pages: number[] = [];
  for (let p = 2; p <= totalPages; p++) pages.push(p);

  for (let i = 0; i < pages.length; i += concurrency) {
    const batch = pages.slice(i, i + concurrency);
    const responses = await Promise.all(
      batch.map((p) =>
        client.getJson<DartListResp>("list.json", {
          ...baseParams,
          page_no: p,
          page_count: 100,
        }),
      ),
    );
    for (const r of responses) {
      // 요청 한도(020) 등으로 중간 페이지를 못 받았는데 전부 받은 것처럼 돌려주지 않는다.
      if (r.status !== "000") throw new Error(`DART list 오류 [${r.status}]: ${r.message}`);
      items.push(...(r.list ?? []));
    }
  }
  return { items, totalPages, truncated };
}

export const searchDisclosuresTool = defineTool({
  name: "search_disclosures",
  description:
    "DART 공시 검색 (3 모드): " +
    "기본(단일 페이지, page+size), preset(22개 프리셋 자동 필터+전량 병렬), all_pages(프리셋 없이 기간 전체 병렬). " +
    "rcp_no(rcept_no) 로 download_document / get_attachments 연동.",
  input: Input,
  handler: async (ctx, args) => {
    const isBatch = Boolean(args.preset) || args.all_pages;

    // 기간 기본값
    const defaultDays = args.preset ? 7 : 90;
    const end_de = args.end ? normalizeDate(args.end) : ymd(new Date());
    const bgn_de = args.begin
      ? normalizeDate(args.begin)
      : daysBefore(end_de, args.days ?? defaultDays);

    // corp 해석
    let corp_code: string | undefined;
    let resolved: { corp_code: string; corp_name: string } | null = null;
    if (args.corp) {
      const r = resolveCorp(ctx.resolver, args.corp);
      corp_code = r.corp_code;
      resolved = { corp_code: r.corp_code, corp_name: r.corp_name };
    }

    // 프리셋 적용 → kind 자동
    const preset = args.preset ? PRESETS[args.preset] : null;
    const pblntf_ty =
      preset?.kind ?? (args.kind ? KIND_MAP[args.kind] : undefined);

    const baseParams: Record<string, string | number | undefined> = {
      corp_code,
      bgn_de,
      end_de,
      pblntf_ty,
      last_reprt_at: args.final_only ? "Y" : undefined,
    };

    if (!isBatch) {
      // === 단일 페이지 모드 ===
      const raw = await ctx.client.getJson<DartListResp>("list.json", {
        ...baseParams,
        page_no: args.page,
        page_count: args.size,
      });
      if (raw.status === "013") {
        return {
          mode: "page",
          period: { start: bgn_de, end: end_de },
          corp: resolved,
          total_count: 0,
          page: args.page,
          total_pages: 0,
          items: [],
        };
      }
      if (raw.status !== "000") {
        throw new Error(`DART 응답 오류 [${raw.status}]: ${raw.message}`);
      }
      return {
        mode: "page",
        period: { start: bgn_de, end: end_de },
        corp: resolved,
        total_count: raw.total_count ?? 0,
        page: raw.page_no ?? args.page,
        total_pages: raw.total_page ?? 1,
        items: raw.list ?? [],
      };
    }

    // === 배치 모드 (preset 또는 all_pages) ===
    // OpenDART 제약: corp_code 없이 list.json 호출 시 bgn_de~end_de 는 90일(3개월) 이내.
    // 기간 > 90일 && 회사 미지정 시 90일 청크로 자동 분할 (v0.9.0+).
    // 청크 상한: bgn_de=1900 같은 악의·실수 입력에서 수천 chunks 폭발 방지.
    const MAX_CHUNKS = 40; // ≈10년 × 4 청크/년
    const rangeDays = daysBetween(bgn_de, end_de);
    const needsSplit = !corp_code && rangeDays > 90;
    const chunks = needsSplit
      ? splitDateRange(bgn_de, end_de, 90)
      : [{ bgn: bgn_de, end: end_de }];
    if (chunks.length > MAX_CHUNKS) {
      throw new Error(
        `기간이 너무 깁니다 (${chunks.length} chunks > 상한 ${MAX_CHUNKS}). corp 지정 또는 기간 축소 필요.`,
      );
    }

    let collected: ListItem[] = [];
    let totalPages = 0;
    let truncated = false;
    for (const chunk of chunks) {
      const { items, totalPages: tp, truncated: cut } = await fetchAllPages(
        ctx.client,
        { ...baseParams, bgn_de: chunk.bgn, end_de: chunk.end },
        args.concurrency,
      );
      collected.push(...items);
      totalPages += tp;
      truncated ||= cut;
    }

    // DART 는 한 응답 안에서도 [첨부추가] 를 앞에 두는 등 날짜순이 아닐 때가 있다.
    // 최신순으로 맞춰야 limit 이 오래된 쪽을 자른다.
    collected.sort((a, b) => b.rcept_dt.localeCompare(a.rcept_dt));

    // 정정 제외는 preset 의 기본값이다. all_pages 는 기간 전체를 돌려준다.
    const includeCorrections =
      args.preset === "correction_all" || args.final_only || (args.include_corrections ?? !preset);

    const filtered = collected.filter((item) => {
      if (!includeCorrections && /\[(기재정정|첨부정정|첨부추가)\]/.test(item.report_nm)) {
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
      truncated: truncated || limited.length < filtered.length,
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
