/**
 * get_corporate_event — DS005 주요사항보고서 36개 이벤트 enum + timeline 모드
 *
 * ## mode: "single"
 *   단일 event_type 조회. OpenDartReader dart_event 와 동일한 매핑.
 *
 * ## mode: "timeline"  ← 킬러 포인트
 *   지정 기간 동안 **자본 관련 주요 이벤트 전부**를 병렬 조회해 날짜순 통합.
 *   기존 Python 래퍼(단일 조회만 가능)에서는 불가능한 "자본 스트레스 내러티브" 뷰.
 *   LLM 가 바로 "최근 3년 CB 2회 + 자사주 처분 → 조달 압박" 스토리 생성 가능.
 *
 * 매핑 출처: FinanceData/OpenDartReader dart_event.py
 */

import { z } from "zod";
import { calendarDay, defineTool, failureCause, hasDartError, resolveCorp, statusCause, type ToolCtx } from "./_helpers.js";

const EVENT: Record<string, { endpoint: string; ko: string; capital: boolean }> = {
  // 부실/법적 이슈
  default_occurrence: { endpoint: "dfOcr", ko: "부도발생", capital: false },
  business_suspension: { endpoint: "bsnSp", ko: "영업정지", capital: false },
  rehabilitation_filing: { endpoint: "ctrcvsBgrq", ko: "회생절차 개시신청", capital: false },
  dissolution_cause: { endpoint: "dsRsOcr", ko: "해산사유 발생", capital: false },
  bank_management_start: { endpoint: "bnkMngtPcbg", ko: "채권은행 관리절차 개시", capital: false },
  bank_management_stop: { endpoint: "bnkMngtPcsp", ko: "채권은행 관리절차 중단", capital: false },
  litigation: { endpoint: "lwstLg", ko: "소송 등 제기", capital: false },

  // 자본 증감
  rights_offering: { endpoint: "piicDecsn", ko: "유상증자 결정", capital: true },
  bonus_issue: { endpoint: "fricDecsn", ko: "무상증자 결정", capital: true },
  rights_bonus_combo: { endpoint: "pifricDecsn", ko: "유무상증자 결정", capital: true },
  capital_reduction: { endpoint: "crDecsn", ko: "감자 결정", capital: true },

  // 사채 발행
  cb_issuance: { endpoint: "cvbdIsDecsn", ko: "전환사채(CB) 발행결정", capital: true },
  bw_issuance: { endpoint: "bdwtIsDecsn", ko: "신주인수권부사채(BW) 발행결정", capital: true },
  eb_issuance: { endpoint: "exbdIsDecsn", ko: "교환사채(EB) 발행결정", capital: true },
  cocobond_issuance: { endpoint: "wdCocobdIsDecsn", ko: "상각형 조건부자본증권 발행결정", capital: true },

  // 자기주식
  treasury_acquisition: { endpoint: "tsstkAqDecsn", ko: "자기주식 취득 결정", capital: true },
  treasury_disposal: { endpoint: "tsstkDpDecsn", ko: "자기주식 처분 결정", capital: true },
  treasury_trust_contract: { endpoint: "tsstkAqTrctrCnsDecsn", ko: "자기주식취득 신탁계약 체결", capital: true },
  treasury_trust_cancel: { endpoint: "tsstkAqTrctrCcDecsn", ko: "자기주식취득 신탁계약 해지", capital: true },

  // 지배구조 변경 (합병·분할·교환)
  stock_exchange: { endpoint: "stkExtrDecsn", ko: "주식교환·이전 결정", capital: true },
  company_split_merger: { endpoint: "cmpDvmgDecsn", ko: "회사분할합병 결정", capital: true },
  company_split: { endpoint: "cmpDvDecsn", ko: "회사분할 결정", capital: true },
  company_merger: { endpoint: "cmpMgDecsn", ko: "회사합병 결정", capital: true },

  // 자산·영업 양수도
  asset_transfer_etc: { endpoint: "astInhtrfEtcPtbkOpt", ko: "자산양수도(기타)·풋백옵션", capital: true },
  tangible_asset_transfer: { endpoint: "tgastTrfDecsn", ko: "유형자산 양도 결정", capital: true },
  tangible_asset_acquisition: { endpoint: "tgastInhDecsn", ko: "유형자산 양수 결정", capital: true },
  other_corp_stock_transfer: { endpoint: "otcprStkInvscrTrfDecsn", ko: "타법인 주식·출자증권 양도", capital: true },
  other_corp_stock_acquisition: { endpoint: "otcprStkInvscrInhDecsn", ko: "타법인 주식·출자증권 양수", capital: true },
  business_transfer: { endpoint: "bsnTrfDecsn", ko: "영업양도 결정", capital: true },
  business_acquisition: { endpoint: "bsnInhDecsn", ko: "영업양수 결정", capital: true },
  bond_with_stock_right_acquisition: { endpoint: "stkrtbdInhDecsn", ko: "주권관련 사채권 양수", capital: true },
  bond_with_stock_right_transfer: { endpoint: "stkrtbdTrfDecsn", ko: "주권관련 사채권 양도", capital: true },

  // 해외 상장
  overseas_listing_decision: { endpoint: "ovLstDecsn", ko: "해외상장 결정", capital: false },
  overseas_delisting_decision: { endpoint: "ovDlstDecsn", ko: "해외상장폐지 결정", capital: false },
  overseas_listing: { endpoint: "ovLst", ko: "해외상장", capital: false },
  overseas_delisting: { endpoint: "ovDlst", ko: "해외상장폐지", capital: false },
};

const EVENT_TYPES = Object.keys(EVENT) as [string, ...string[]];

const Input = z
  .object({
    corp: z.string().min(1).describe("회사명/종목코드/corp_code"),
    mode: z
      .enum(["single", "timeline"])
      .default("single")
      .describe(
        "single: 단일 event_type 조회. timeline: 여러 자본 관련 이벤트를 날짜순 통합 (킬러 모드)",
      ),
    event_type: z
      .enum(EVENT_TYPES)
      .optional()
      .describe("single 모드 필수. 36개 이벤트 중 하나"),
    event_types: z
      .array(z.enum(EVENT_TYPES))
      .optional()
      .describe(
        "timeline 모드용 수동 선택. 미지정 시 자본 관련 이벤트(capital=true) 전체 자동 선택",
      ),
    start: z.string().optional().describe("시작일 (YYYY-MM-DD / YYYYMMDD)"),
    end: z.string().optional().describe("종료일 (YYYY-MM-DD / YYYYMMDD)"),
  })
  .refine(
    (v) => v.mode !== "single" || !!v.event_type,
    { message: "mode=single 일 때 event_type 필수" },
  );

type Row = Record<string, unknown>;

function validCorpCode(code: unknown): code is string {
  return typeof code === "string" && /^\d{8}$/.test(code.trim());
}

// 숫자형 접수번호는 충돌 대조에만 쓴다. 결정일이나 귀속을 확인하는 근거로 삼지 않는다.
function receiptKey(value: unknown): string {
  if (typeof value === "string") return value.trim();
  return typeof value === "number" && Number.isSafeInteger(value) && /^\d{14}$/.test(String(value))
    ? String(value) : "";
}

async function fetchEvent(
  ctx: ToolCtx,
  corp_code: string,
  type: string,
  bgn_de?: string,
  end_de?: string,
) {
  const { endpoint } = EVENT[type];
  const empty = { type, endpoint, count: 0, items: [] };
  try {
    const raw = await ctx.client.getJson<Row>(`${endpoint}.json`, {
      corp_code,
      bgn_de,
      end_de,
    });
    const status = typeof raw?.status === "string" && /^\d{3}$/.test(raw.status) ? raw.status : null;
    if (status && status !== "000" && status !== "013") {
      return { ...empty, status, coverage: "failed", error: "주요사항보고서 응답 오류 " + statusCause(status) };
    }
    if (raw?.corp_code !== undefined &&
        (typeof raw.corp_code !== "string" || raw.corp_code.trim() !== corp_code)) {
      return { ...empty, status, coverage: "failed", error: "주요사항보고서 응답의 법인코드가 일치하지 않습니다." };
    }
    if (!status || hasDartError(raw, status) || (raw.group != null && (!Array.isArray(raw.group) || raw.group.length))) {
      return { ...empty, status, coverage: "failed", error: "주요사항보고서 응답 오류" };
    }
    if (status === "013" && (raw.list == null || (Array.isArray(raw.list) && !raw.list.length))) {
      return { ...empty, status, coverage: "no_data", message: "조회된 자료가 없습니다." };
    }
    if (status !== "000" || !Array.isArray(raw.list) || !raw.list.length) {
      return { ...empty, status, coverage: "failed", error: "주요사항보고서 목록 오류" };
    }
    const excluded = { invalid_row: 0, other_corp: 0 };
    // 타사 접수와 코드 손상을 구분한다. 손상된 행만으로 무기명 행의 소속을 추정하지 않는다.
    const foreign = new Set<string>();
    const damaged = new Set<string>();
    const confirmed = new Set<string>();
    for (const row of raw.list) {
      if (row?.corp_code === undefined) continue;
      const no = receiptKey(row.rcept_no);
      if (!no) continue;
      if (!validCorpCode(row.corp_code)) damaged.add(no);
      else if (row.corp_code.trim() !== corp_code) foreign.add(no);
      else if (typeof row.rcept_no === "string" && /^\d{14}$/.test(no) &&
          calendarDay(no.slice(0, 8)) && !hasDartError(row)) confirmed.add(no);
    }
    const items = [];
    let unverified = 0;
    for (const row of raw.list) {
      if (!row || typeof row !== "object" || Array.isArray(row)) {
        excluded.invalid_row++;
        continue;
      }
      // 오류 본문이 목록 안에 섞인 경우에도 외부 메시지를 그대로 노출하지 않는다.
      const { message: _message, error: _error, ...item } = row as Row;
      if (hasDartError(row)) {
        excluded.invalid_row++;
        continue;
      }
      if (item.corp_code !== undefined) {
        if (!validCorpCode(item.corp_code)) {
          excluded.invalid_row++;
          continue;
        }
        if (item.corp_code.trim() !== corp_code) {
          excluded.other_corp++;
          continue;
        }
      } else {
        const no = receiptKey(item.rcept_no);
        if (foreign.has(no)) {
          excluded.other_corp++;
          continue;
        }
        if (damaged.has(no) && !confirmed.has(no)) {
          excluded.invalid_row++;
          continue;
        }
      }
      const { date, date_source } = eventDate(item);
      if (!item.corp_code && !date && !item.rcept_no) {
        excluded.invalid_row++;
        continue;
      }
      // 법인코드나 날짜가 빠진 원행은 남기되 검증된 유형으로 집계하지 않는다.
      if (!item.corp_code || !date) unverified++;
      items.push({ ...item, date, date_source });
    }
    const coverage = excluded.invalid_row || excluded.other_corp || unverified ? "partial" : "complete";
    return { type, endpoint, status, coverage, excluded, unverified_count: unverified, count: items.length, items };
  } catch (e) {
    return { ...empty, status: null, coverage: "failed", error: "주요사항보고서 조회 실패" + failureCause(e) };
  }
}

function summarize(sections: { type: string; coverage: string }[]) {
  const unverified_types = sections
    .filter((s) => s.coverage === "partial" || s.coverage === "failed")
    .map((s) => s.type);
  const failed_types = sections.filter((s) => s.coverage === "failed").map((s) => s.type);
  return { complete: sections.length > 0 && !unverified_types.length, unverified_types, failed_types };
}

function toIsoDate(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const m = /^(\d{4})\s*년\s*(\d{1,2})\s*월\s*(\d{1,2})\s*일$/.exec(value.trim());
  const day = calendarDay(m ? m[1] + m[2].padStart(2, "0") + m[3].padStart(2, "0") : value);
  return day ? `${day.slice(0, 4)}-${day.slice(4, 6)}-${day.slice(6)}` : null;
}

/**
 * 사건 날짜. DS005 응답에는 rcept_dt 가 없으므로 결정일을 쓴다.
 * 정정공시가 나오면 rcept_no 가 정정본 번호로 바뀐다. 2022년 결정을 2026년에 정정하면 2026… 으로
 * 시작하므로, 접수번호 앞 8자리는 결정일이 없을 때만 쓴다(유상증자 등).
 */
function eventDate(item: Row) {
  for (const key of ["bddd", "fric_bddd", "aq_dd", "dp_dd"]) {
    const date = toIsoDate(item[key]);
    if (date) return { date, date_source: key };
  }
  const no = typeof item.rcept_no === "string" ? item.rcept_no.trim() : "";
  const date = /^\d{14}$/.test(no) ? toIsoDate(no.slice(0, 8)) : null;
  return { date: date ?? "", date_source: date ? "rcept_no" : null };
}

export function pickEventDate(item: Record<string, string>): string {
  return eventDate(item).date;
}

function periodDay(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const day = calendarDay(value);
  if (!day) throw new Error("유효한 달력 날짜를 입력하세요.");
  return day;
}

export const getCorporateEventTool = defineTool({
  name: "get_corporate_event",
  description:
    "DS005 주요사항보고서 36종 이벤트 조회. " +
    "mode='single' 은 단일 event_type 상세, " +
    "mode='timeline' 은 자본 관련 이벤트(증자·감자·CB/BW/EB·자사주·합병분할·영업양수도 등)를 지정 기간 병렬 수집 후 날짜순 통합. " +
    "date_source는 결정일의 원본 필드명이며, rcept_no이면 마지막 정정본일 수 있는 접수일, null이면 날짜 미확인입니다. " +
    "complete가 false이면 unverified_types에 미확인 유형, failed_types에 조회 실패 유형이 표시됩니다.",
  input: Input,
  handler: async (ctx, args) => {
    const record = resolveCorp(ctx.resolver, args.corp);
    const bgn_de = periodDay(args.start);
    const end_de = periodDay(args.end);
    if (bgn_de && end_de && bgn_de > end_de) throw new Error("시작일이 종료일보다 늦습니다.");

    if (args.mode === "single") {
      const result = await fetchEvent(ctx, record.corp_code, args.event_type!, bgn_de, end_de);
      return {
        mode: "single",
        resolved: record,
        period: { start: bgn_de ?? null, end: end_de ?? null },
        ...result,
        ...summarize([result]),
      };
    }

    // timeline 모드
    const targets = [...new Set(args.event_types ?? EVENT_TYPES.filter((t) => EVENT[t].capital))];

    const sections = await Promise.all(
      targets.map((t) => fetchEvent(ctx, record.corp_code, t, bgn_de, end_de)),
    );

    // 통합 타임라인: 각 item 에 event_type/ko 메타 주입하고 날짜 역순 정렬
    const timeline: Array<Record<string, unknown>> = [];
    for (const section of sections) {
      for (const item of section.items) {
        timeline.push({
          ...item,
          event_type: section.type,
          event_ko: EVENT[section.type].ko,
        });
      }
    }
    timeline.sort((a, b) => String(b.date).localeCompare(String(a.date)));

    const typeCounts: Record<string, number> = {};
    for (const entry of timeline) {
      const t = String(entry.event_type);
      typeCounts[t] = (typeCounts[t] ?? 0) + 1;
    }

    return {
      mode: "timeline",
      resolved: record,
      period: { start: bgn_de ?? null, end: end_de ?? null },
      event_types: targets,
      ...summarize(sections),
      total_events: timeline.length,
      event_type_counts: typeCounts,
      timeline,
      sections_meta: sections.map(({ items, ...meta }) => ({
        message: null,
        error: null,
        ...meta,
      })),
    };
  },
});
