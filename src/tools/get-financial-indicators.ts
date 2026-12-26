/**
 * get_financial_indicators — DS003 주요 재무지표 (단일/다중)
 *
 * fnlttSinglIndx(2022001) / fnlttCmpnyIndx(2022002) 를 1개 도구로.
 * 부채비율·유동비율·ROE·영업이익률 등을 *사전계산값(idx_val)* 으로 제공 →
 * 원본 재무제표(fnlttSinglAcntAll)에서 직접 계산할 필요 없음.
 *
 * 핵심: OpenDART 는 idx_cl_code(지표분류)를 한 번에 1개만 받으므로,
 *       category="all" 이면 4분류(수익성/안정성/성장성/활동성)를 병렬 호출 후 병합.
 *       회사 1개 → fnlttSinglIndx, 2개+ → fnlttCmpnyIndx(corp_code 콤마 결합).
 */

import { decimal } from "../lib/financial-value.js";
import { z } from "zod";
import { calendarDay, defineTool, failureCause, resolveCorp, statusCause } from "./_helpers.js";

const IDX_CL: Record<string, { code: string; ko: string }> = {
  profitability: { code: "M210000", ko: "수익성지표" },
  stability: { code: "M220000", ko: "안정성지표" },
  growth: { code: "M230000", ko: "성장성지표" },
  activity: { code: "M240000", ko: "활동성지표" },
};
const REPRT: Record<string, string> = {
  annual: "11011",
  half: "11012",
  q1: "11013",
  q3: "11014",
};

const Input = z.object({
  corps: z
    .array(z.string().min(1))
    .min(1)
    .describe("회사명/종목코드/corp_code 배열. 1개=fnlttSinglIndx, 2개+=fnlttCmpnyIndx"),
  bsns_year: z.string().regex(/^\d{4}$/).describe("사업연도 4자리 (2023년 3분기~ 제공)"),
  reprt: z
    .enum(["annual", "half", "q1", "q3"])
    .default("annual")
    .describe("annual(사업보고서)/half(반기)/q1(1분기)/q3(3분기)"),
  category: z
    .enum(["profitability", "stability", "growth", "activity", "all"])
    .default("all")
    .describe("지표분류: profitability/stability/growth/activity 또는 all(4종 병렬 호출 후 병합)"),
});

type Row = Record<string, unknown>;
type PivotRow = {
  category: string;
  category_ko: string;
  idx_code: string;
  idx_nm: string;
  stlm_dt: string | null;
  stlm_dt_by_corp: Record<string, string | null>;
  fs_div_by_corp?: Record<string, string>;
  values: Record<string, string | null>;
};

function isRow(value: unknown): value is Row {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function field(value: unknown): string {
  if (typeof value !== "string" && typeof value !== "number") return "";
  const text = String(value).trim();
  return text === "-" ? "" : text;
}

type Cell = {
  value: string; amount: string; date: string | null; missingDate: boolean;
  name: string; basis: string; currency: string;
};
/** 값 없이 온 행도 회사별로 명시된 결산일과 재무제표 기준을 모은다. */
type Blank = { dates: Set<string>; bases: Set<string> };
type Indicator = { code: string; name: string; cells: Map<string, Cell | null>; blank: Map<string, Blank> };

function collectCategory(
  category: string, response: unknown, failure: string | null, requested: Set<string>, year: string, report: string,
  singleCode: string | undefined,
) {
  const label = IDX_CL[category].ko;
  const raw: Row = isRow(response) ? response : {};
  const status = typeof raw.status === "string" && /^\d{3}$/.test(raw.status) ? raw.status : null;
  // 일부 단건 응답은 배열 대신 객체 한 개로 온다. 오류 응답의 목록과 원격 오류 본문은 쓰지 않는다.
  const rows: unknown[] = status !== "000" ? [] : Array.isArray(raw.list) ? raw.list : isRow(raw.list) ? [raw.list] : [];
  const groups = new Map<string, Indicator>();
  let excluded = 0;
  let unverified = 0;
  const metadata = ["corp_code", "bsns_year", "reprt_code", "idx_cl_code", "idx_code", "idx_nm", "stlm_dt"];
  const missingFields = new Set<string>();
  for (const row of rows) {
    if (!isRow(row) || metadata
      .some((key) => row[key] != null && typeof row[key] !== "string" && typeof row[key] !== "number")) {
      excluded++;
      continue;
    }
    // JSON 숫자는 이미 반올림됐을 수 있다. 같은 크기의 문자열은 그대로 비교할 수 있다.
    if ((typeof row.idx_val === "number" && Number.isInteger(row.idx_val) && !Number.isSafeInteger(row.idx_val))
        || (row.fs_div != null && typeof row.fs_div !== "string")
        || (row.currency != null && typeof row.currency !== "string")) {
      excluded++;
      continue;
    }
    const explicitCompany = field(row.corp_code);
    const company = explicitCompany || singleCode;
    const rowYear = field(row.bsns_year);
    const rowReport = field(row.reprt_code);
    const rowCategory = field(row.idx_cl_code);
    const code = field(row.idx_code);
    const name = field(row.idx_nm);
    const value = field(row.idx_val);
    const amount = decimal(value);
    const blank = row.idx_val == null || (typeof row.idx_val === "string" && !value);
    const sourceDay = field(row.stlm_dt);
    const day = sourceDay ? calendarDay(sourceDay) : null;
    if (!company || !requested.has(company) || (rowYear && rowYear !== year) || (rowReport && rowReport !== report)
        || (rowCategory && rowCategory !== IDX_CL[category].code) || (!code && !name)
        || (sourceDay && !day) || (amount === null && !blank)) {
      excluded++;
      continue;
    }
    const omitted = metadata.filter((key) => !field(row[key]));
    if (omitted.length) {
      unverified++;
      for (const key of omitted) missingFields.add(key);
    }
    const date = day ? day.slice(0, 4) + "-" + day.slice(4, 6) + "-" + day.slice(6) : null;
    // 코드 없는 지표를 이름만 보고 다른 코드의 지표에 합치지 않는다.
    const key = code ? "code:" + code : "name:" + name;
    let group = groups.get(key);
    if (!group) {
      group = { code, name, cells: new Map(), blank: new Map() };
      groups.set(key, group);
    }
    const basis = field(row.fs_div).toUpperCase();
    if (amount === null) {
      const entry = group.blank.get(company) ?? { dates: new Set<string>(), bases: new Set<string>() };
      if (date) entry.dates.add(date);
      if (basis) entry.bases.add(basis);
      group.blank.set(company, entry);
      continue;
    }
    // 연결·별도와 통화는 응답에 명시된 경우에만 같은 칸의 다른 행과 대조한다.
    const currency = field(row.currency).toUpperCase();
    const prior = group.cells.get(company);
    if (prior === undefined) group.cells.set(company, { value, amount, date, missingDate: !date, name, basis, currency });
    // 충돌을 확인한 칸은 같은 값이 다시 와도 살리지 않는다.
    else if (prior && (prior.amount !== amount || (prior.date && date && prior.date !== date)
        || (prior.name && name && prior.name !== name)
        || (prior.basis && basis && prior.basis !== basis)
        || (prior.currency && currency && prior.currency !== currency))) {
      group.cells.set(company, null);
    } else if (prior) {
      prior.name ||= name;
      prior.basis ||= basis;
      prior.currency ||= currency;
      // 날짜 누락을 표시하면서도 이후 날짜 충돌을 검사할 수 있게 알려진 날짜는 보관한다.
      prior.date ??= date;
      if (!date) prior.missingDate = true;
    }
  }

  const pivot: PivotRow[] = [];
  const seen = new Set<string>();
  let count = 0;
  let conflicts = 0;
  let blanks = 0;
  let mixedDates = false;
  let mixedBasis = false;
  const knownDates = new Map<string, Set<string>>();
  for (const group of groups.values()) {
    // 충돌한 회사만 제외한 뒤 남은 회사 사이에서도 같은 코드가 같은 지표인지 확인한다.
    const names = new Set([...group.cells.values()].map((cell) => cell?.name).filter(Boolean));
    if (names.size > 1) {
      conflicts += group.cells.size;
      continue;
    }
    const values: PivotRow["values"] = {};
    const dates: PivotRow["stlm_dt_by_corp"] = {};
    const bases: Record<string, string> = {};
    for (const [company, cell] of group.cells) {
      if (!cell) { conflicts++; continue; }
      values[company] = cell.value;
      if (cell.basis) bases[company] = cell.basis;
      dates[company] = cell.missingDate ? null : cell.date;
      if (cell.date) {
        const datesForCompany = knownDates.get(company) ?? new Set<string>();
        datesForCompany.add(cell.date);
        knownDates.set(company, datesForCompany);
      }
      seen.add(company);
      count++;
    }
    for (const [company, entry] of group.blank) {
      if (group.cells.has(company)) continue;
      values[company] = null;
      // 중복된 빈칸에서 서로 다른 정보가 온 항목만 미확인으로 남긴다.
      dates[company] = entry.dates.size === 1 ? [...entry.dates][0] : null;
      if (entry.bases.size === 1) bases[company] = [...entry.bases][0];
      blanks++;
    }
    const unique = new Set(Object.values(dates));
    if (!unique.size) continue;
    if ([...unique].filter((date) => date !== null).length > 1) mixedDates = true;
    // 기준이 제공되지 않는 지표에는 임의로 연결·별도를 부여하지 않는다.
    const knownBases = Object.values(bases);
    if (knownBases.length && (new Set(knownBases).size > 1 || knownBases.length < Object.keys(values).length)) {
      mixedBasis = true;
    }
    pivot.push({
      category, category_ko: label, idx_code: group.code, idx_nm: [...names][0] ?? group.name,
      stlm_dt: unique.size === 1 ? [...unique][0] : null, stlm_dt_by_corp: dates, values,
      ...(knownBases.length ? { fs_div_by_corp: bases } : {}),
    });
  }

  const missing = [...requested].filter((code) => !seen.has(code));
  const gaps = pivot.length * requested.size - count - blanks;
  const inconsistent = status === "013" && raw.list != null && (!Array.isArray(raw.list) || raw.list.length > 0);
  const outcome = failure !== null ? "request_error" : inconsistent ? "invalid_response" : status === "013" ? "no_data"
    : !status ? "invalid_response" : status !== "000" ? "api_error"
    : !Array.isArray(raw.list) && !isRow(raw.list) ? "invalid_response"
    : !rows.length ? "empty" : !count ? excluded || conflicts ? "unusable" : blanks && !gaps && !unverified ? "no_value" : "no_data"
    : excluded || conflicts || gaps || unverified || mixedBasis || mixedDates ? "partial" : "ok";
  const message = {
    request_error: "조회 요청에 실패했습니다." + (failure ?? ""), no_data: "제공된 자료가 없습니다.",
    invalid_response: "응답 형식이 올바르지 않습니다.", api_error: "DART가 오류를 반환했습니다. " + statusCause(status),
    empty: "정상 응답 코드이지만 목록이 비었습니다.", unusable: "검증 가능한 값이 없습니다.",
    partial: "일부 지표만 확인했습니다.", ok: "정상 조회했습니다.", no_value: "DART가 이 분류의 값을 모두 비워 보냈습니다.",
  }[outcome];
  const warnings: string[] = [];
  if (outcome !== "ok" && outcome !== "no_value") warnings.push(`${label} ${message}`);
  if (excluded) warnings.push(`${label} 요청 불일치·식별값 누락·날짜 또는 지표값 오류로 ${excluded}행을 제외했습니다.`);
  if (unverified) warnings.push(`${label} ${unverified}행에서 ${[...missingFields].join(", ")} 누락으로 일부 항목을 검증하지 못했습니다.`);
  if (conflicts) warnings.push(`${label} 중복 값·명칭·결산일·재무제표 기준·통화가 충돌한 ${conflicts}칸을 제외했습니다.`);
  if (gaps) warnings.push(`${label} 회사별 값이 없는 칸이 ${gaps}개입니다.`);
  if (mixedBasis) warnings.push(`${label} 회사별 재무제표 기준이 다르거나 일부만 확인돼 직접 비교에 주의가 필요합니다.`);
  if (mixedDates) warnings.push(`${label} 회사별 결산일이 달라 공통 결산일을 표시하지 않았습니다.`);
  return {
    pivot, warnings, knownDates,
    summary: {
      category, status, message, count, outcome, raw_count: rows.length, excluded_count: excluded,
      no_value_count: blanks, unverified_count: unverified, missing_fields: [...missingFields],
      conflict_count: conflicts, missing_corp_codes: missing, missing_cell_count: gaps,
    },
  };
}

/** 서로 다른 결산일을 한 날짜의 값으로 읽지 않도록 각 셀에도 날짜를 표시한다. */
function renderMarkdown(
  companies: Array<{ corp_code: string; corp_name: string }>, pivot: PivotRow[], showDates: boolean,
): string {
  const escape = (s: string) => s.replace(/[\r\n]+/g, " ").replace(/\|/g, "\\|");
  const colliding = (labels: string[]) => {
    const seen = new Set<string>();
    const duplicates = new Set<string>();
    for (const label of labels) {
      if (seen.has(label)) duplicates.add(label);
      seen.add(label);
    }
    return duplicates;
  };
  const duplicateCompanies = colliding(companies.map((c) => c.corp_name));
  const names = companies.map((c) =>
    escape(duplicateCompanies.has(c.corp_name) ? `${c.corp_name} (${c.corp_code})` : c.corp_name));
  const header = `| 지표 | ${names.join(" | ")} |`;
  const duplicateIndicators = colliding(pivot.map((r) => r.category + "/" + r.idx_nm));
  const sep = `|---|${companies.map(() => "---:").join("|")}|`;
  const byCat = new Map<string, string[]>();
  for (const row of pivot) {
    const cells = companies.map(({ corp_code }) => {
      const value = row.values[corp_code];
      if (value == null) return "-";
      const dated = row.stlm_dt && !showDates ? value : `${value} (${row.stlm_dt_by_corp[corp_code] ?? "결산일 미확인"})`;
      return row.fs_div_by_corp ? `${dated} [${escape(row.fs_div_by_corp[corp_code] ?? "기준 미확인")}]` : dated;
    });
    const lines = byCat.get(row.category_ko) ?? [];
    const name = row.idx_nm && row.idx_code && duplicateIndicators.has(row.category + "/" + row.idx_nm)
      ? `${row.idx_nm} (${row.idx_code})` : row.idx_nm || row.idx_code;
    lines.push(`| ${escape(name)} | ${cells.join(" | ")} |`);
    byCat.set(row.category_ko, lines);
  }
  return [...byCat].map(([cat, lines]) => `#### ${cat}\n${header}\n${sep}\n${lines.join("\n")}`).join("\n\n");
}

export const getFinancialIndicatorsTool = defineTool({
  name: "get_financial_indicators",
  description:
    "DS003 주요 재무지표(수익성·안정성·성장성·활동성)를 사전계산값으로 조회. " +
    "corps 1개=단일회사(fnlttSinglIndx), 2개+=다중회사(fnlttCmpnyIndx). " +
    "category='all' 이면 4분류를 병렬 호출해 병합. 검증된 지표만 합치며 미확인·부분 실패는 incomplete와 statuses, 회사별 결산일은 stlm_dt_by_corp에 표시합니다.",
  input: Input,
  handler: async (ctx, args) => {
    const resolved = args.corps.map((c) => resolveCorp(ctx.resolver, c));
    const records = [...new Map(resolved.map((r) => [r.corp_code, r])).values()];
    const op = records.length === 1 ? "fnlttSinglIndx" : "fnlttCmpnyIndx";
    const reprt_code = REPRT[args.reprt];
    const corp_code = records.map((r) => r.corp_code).join(",");
    const cats =
      args.category === "all" ? (Object.keys(IDX_CL) as string[]) : [args.category];

    const companies = records.map(({ corp_code, corp_name }) => ({ corp_code, corp_name }));
    const requested = new Set(companies.map((c) => c.corp_code));
    const singleCode = records.length === 1 ? records[0].corp_code : undefined;
    const results = await Promise.all(cats.map(async (cat) => {
      let response: unknown;
      try {
        response = await ctx.client.getJson<unknown>(`${op}.json`, {
          corp_code, bsns_year: args.bsns_year, reprt_code, idx_cl_code: IDX_CL[cat].code,
        });
      } catch (e) {
        return collectCategory(cat, null, failureCause(e), requested, args.bsns_year, reprt_code, singleCode);
      }
      return collectCategory(cat, response, null, requested, args.bsns_year, reprt_code, singleCode);
    }));

    // 보고서 하나에서 같은 회사의 결산일이 지표마다 달라도 서로 다른 회사의 결산월 차이로 넘기지 않는다.
    const warnings = results.flatMap((r) => r.warnings);
    const conflictingDates: Record<string, string[]> = {};
    for (const company of requested) {
      const days = new Set<string>();
      for (const result of results) {
        for (const day of result.knownDates.get(company) ?? []) days.add(day);
      }
      if (days.size < 2) continue;
      conflictingDates[company] = [...days].sort();
      warnings.push(`${company}의 지표별 결산일이 서로 다릅니다. ${conflictingDates[company].join(", ")}`);
    }
    const showDates = Object.keys(conflictingDates).length > 0;
    const statuses = results.map(({ summary, knownDates }) => {
      if (summary.outcome === "ok" && [...knownDates.keys()].some((code) => conflictingDates[code])) {
        return { ...summary, outcome: "partial", message: "같은 회사의 지표별 결산일이 달라 기간을 확인해야 합니다." };
      }
      return summary;
    });
    const pivot = results.flatMap((r) => r.pivot);
    const incomplete = statuses.some((s) => s.outcome !== "ok" && s.outcome !== "no_value");
    const note = pivot.length ? undefined : statuses.every((s) => s.outcome === "no_data")
      ? "조회된 지표 없음. 회사 코드·사업연도·보고서 종류와 제공 기간을 확인하세요."
      : "확인 가능한 지표가 없습니다. 분류별 조회 상태와 제외 사유를 확인하세요.";
    return {
      tool: "get_financial_indicators",
      endpoint: op,
      companies,
      bsns_year: args.bsns_year,
      reprt_code,
      categories: cats,
      statuses,
      data_points: statuses.reduce((n, s) => n + s.count, 0),
      indicator_rows: pivot.length,
      incomplete,
      ...(showDates ? { conflicting_stlm_dates_by_corp: conflictingDates } : {}),
      warnings,
      ...(note ? { note } : {}),
      pivot,
      markdown: [note ?? renderMarkdown(companies, pivot, showDates), ...warnings].join("\n\n"),
    };
  },
});
