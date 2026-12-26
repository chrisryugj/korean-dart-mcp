/**
 * get_major_holdings — DS004 지분공시 2개 엔드포인트 합성
 *
 *  - majorstock.json : 대량보유 상황보고 (5% 룰)
 *  - elestock.json   : 임원·주요주주 소유보고
 *
 * 두 테이블 모두 특정 사업연도·보고서 코드 파라미터 없이 corp_code 만으로 동작.
 * 두 관점(외부 5%+ 주주 vs 임원 본인 보유)을 한 번에 묶어 지분 구조 전체 뷰 제공.
 */

import { z } from "zod";
import { calendarDay, defineTool, failureCause, resolveCorp, statusCause } from "./_helpers.js";

const Input = z.object({
  corp: z.string().min(1).describe("회사명/종목코드/corp_code"),
  include: z
    .array(z.enum(["majorstock", "elestock"])).min(1)
    .optional()
    .describe("조회 대상 (미지정 시 둘 다). majorstock=대량보유 5%룰, elestock=임원·주요주주 본인 보유"),
  start: z
    .string()
    .optional()
    .describe("기간 시작 (YYYY-MM-DD / YYYYMMDD). 미지정 시 종료일의 3년 전."),
  end: z
    .string()
    .optional()
    .describe("기간 종료 (미지정 시 한국 시간 오늘)"),
  limit: z
    .number()
    .int()
    .min(1)
    .max(2000)
    .default(200)
    .describe("최대 반환 행 수 (각 kind 별). 대형 상장사는 누적 수만 건 → 디폴트 200."),
});

interface DartListResp {
  status: string;
  message?: string;
  list?: unknown;
}

/** 종료일만 지정해도 해당 일자에서 거슬러 계산한다. 윤일의 대응일은 2월 말일이다. */
function reportRange(args: { start?: string; end?: string }) {
  const today = new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10);
  const end_de = calendarDay(args.end === undefined ? today : args.end);
  if (!end_de) throw new Error("유효한 달력 날짜를 종료일로 입력하세요.");
  const y = Number(end_de.slice(0, 4)) - 3;
  const md = end_de.slice(4);
  const fallback = String(y).padStart(4, "0") + (md === "0229" ? "0228" : md);
  const bgn_de = calendarDay(args.start === undefined ? fallback : args.start);
  if (!bgn_de) throw new Error("유효한 달력 날짜를 시작일로 입력하세요.");
  if (bgn_de > end_de) throw new Error("시작일이 종료일보다 늦습니다.");
  return { bgn_de, end_de };
}

function selectHoldings(rows: unknown[], corpCode: string, start: string, end: string, limit: number) {
  const excluded = { invalid_row: 0, other_corp: 0, invalid_date: 0 };
  const filtered = [];
  let missingReceipt = 0;
  for (const row of rows) {
    if (!row || typeof row !== "object" || Array.isArray(row)) {
      excluded.invalid_row++;
      continue;
    }
    const item = row as Record<string, unknown>;
    // 법인코드가 생략된 기존 응답은 유지하고, 명시한 코드는 요청 법인과 대조한다.
    if (item.corp_code !== undefined) {
      if (typeof item.corp_code !== "string" || !/^\d{8}$/.test(item.corp_code.trim())) {
        excluded.invalid_row++;
        continue;
      }
      if (item.corp_code.trim() !== corpCode) {
        excluded.other_corp++;
        continue;
      }
    }
    const ymd = calendarDay(item.rcept_dt);
    if (!ymd) {
      excluded.invalid_date++;
      continue;
    }
    if (ymd < start || ymd > end) continue;

    // 같은 날은 접수번호 내림차순이다. 유효한 번호가 없는 행은 그 뒤에 두고, 같은 번호끼리는 원래 순서를 유지한다.
    const no = item.rcept_no;
    const receipt = typeof no === "string" || typeof no === "number" ? String(no).trim() : "";
    const valid = /^\d{14}$/.test(receipt);
    if (!valid) missingReceipt++;
    filtered.push({ item, ymd, receipt: valid ? receipt : "" });
  }
  filtered.sort((a, b) => b.ymd.localeCompare(a.ymd) || b.receipt.localeCompare(a.receipt));
  const items = filtered.slice(0, limit).map(({ item }) => item);
  const partial = Object.values(excluded).some((count) => count > 0);
  return {
    coverage: partial ? "partial" : filtered.length ? "complete" : "no_data",
    excluded,
    missing_receipt_count: missingReceipt,
    total_count: rows.length,
    filtered_count: filtered.length,
    count: items.length,
    truncated: filtered.length > limit,
    items,
  };
}

export const getMajorHoldingsTool = defineTool({
  name: "get_major_holdings",
  description:
    "지분공시 2종 합성 조회: 대량보유(5%룰) + 임원·주요주주 본인 소유. " +
    "DART 는 최근 2년치만 제공하므로, 그 전이 빈 것은 보고가 없다는 뜻이 아닙니다. " +
    "같은 날은 접수번호 역순입니다. 번호 미확인 행은 같은 날의 뒤쪽에 두며 해당 건수는 한도 적용 전 missing_receipt_count로 표시합니다. " +
    "partial은 일부 행 제외 또는 조회 실패, truncated는 반환 한도에 따른 절단을 뜻합니다.",
  input: Input,
  handler: async (ctx, args) => {
    const record = resolveCorp(ctx.resolver, args.corp);
    const targets = [...new Set(args.include ?? (["majorstock", "elestock"] as const))];
    const { bgn_de: startYmd, end_de: endYmd } = reportRange(args);

    const results = await Promise.all(
      targets.map(async (kind) => {
        const empty = { kind, total_count: 0, filtered_count: 0, count: 0, truncated: false, items: [] };
        try {
          const raw = await ctx.client.getJson<DartListResp>(`${kind}.json`, {
            corp_code: record.corp_code,
          });
          if (raw.status !== "000") {
            const status = typeof raw.status === "string" && /^\d{3}$/.test(raw.status) ? raw.status : null;
            const absent = status === "013" && (raw.list == null || (Array.isArray(raw.list) && !raw.list.length));
            return {
              ...empty, status,
              message: absent ? "조회된 자료가 없습니다." : ("지분공시 응답을 확인할 수 없습니다. " + statusCause(status)).trim(),
              coverage: absent ? "no_data" : "failed",
            };
          }
          if (!Array.isArray(raw.list)) {
            return { ...empty, status: raw.status, coverage: "failed", error: "지분공시 목록 누락 또는 형식 오류" };
          }
          return {
            kind,
            status: raw.status,
            ...selectHoldings(raw.list, record.corp_code, startYmd, endYmd, args.limit),
          };
        } catch (e) {
          return { ...empty, coverage: "failed", error: "지분공시 조회 실패" + failureCause(e) };
        }
      }),
    );

    return {
      resolved: record,
      period: { start: startYmd, end: endYmd },
      limit: args.limit,
      partial: results.some((r) => r.coverage === "partial" || r.coverage === "failed"),
      results,
    };
  },
});
