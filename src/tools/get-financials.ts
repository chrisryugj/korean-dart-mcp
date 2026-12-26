/**
 * get_financials — 재무정보 통합 (주요계정 summary + 전체 재무제표 full)
 *
 * scope="summary" (기본): fnlttSinglAcnt / fnlttMultiAcnt 주요계정
 *   - corps 1개 → 단일사 API
 *   - corps 2+  → 다중사 비교 API
 * scope="full": fnlttSinglAcntAll 전체 재무제표 (수백~천여 행)
 *   - corps 1개 전용 (여러 개면 에러)
 *   - fs 로 연결(CFS) / 별도(OFS) 선택
 *
 * 참고:
 *   summary: https://opendart.fss.or.kr/guide/detail.do?apiGrpCd=DS003&apiId=2019016
 *   full:    https://opendart.fss.or.kr/guide/detail.do?apiGrpCd=DS003&apiId=2019020
 */

import { decimal } from "../lib/financial-value.js";
import { z } from "zod";
import { defineTool, resolveCorp } from "./_helpers.js";

const REPORT_CODE = {
  q1: "11013",
  half: "11012",
  q3: "11014",
  annual: "11011",
} as const;

const FS_DIV = {
  consolidated: "CFS",
  separate: "OFS",
} as const;

const Input = z
  .object({
    corps: z
      .array(z.string().min(1))
      .min(1)
      .describe("회사 배열. scope=summary 면 1개(단일) 또는 2+(다중사 비교). full 은 1개만."),
    year: z.number().int().min(2015),
    report: z
      .enum(["q1", "half", "q3", "annual"])
      .default("annual")
      .describe("q1/half/q3/annual"),
    scope: z
      .enum(["summary", "full"])
      .default("summary")
      .describe(
        "summary: 주요계정 8~10행 (빠름). full: 전체 재무제표(BS/IS/CF/CIS/SCE) 수백~천여 행",
      ),
    fs: z
      .enum(["consolidated", "separate"])
      .default("consolidated")
      .describe("scope=full 시 연결(consolidated)/별도(separate) 선택"),
    sj_div: z
      .array(z.enum(["BS", "IS", "CF", "CIS", "SCE"]))
      .optional()
      .describe(
        "scope=full 시 재무제표 종류 필터 (미지정 시 BS+IS, 손익을 포괄손익계산서 하나로 낸 회사는 BS+CIS — 기본 응답 사이즈 ~70% 절감). " +
          "BS=재무상태표, IS=손익계산서, CF=현금흐름표, CIS=포괄손익계산서, SCE=자본변동표. " +
          "전체 받으려면 [\"BS\",\"IS\",\"CF\",\"CIS\",\"SCE\"] 명시.",
      ),
  })
  .refine((v) => v.scope !== "full" || v.corps.length === 1, {
    message: "scope=full 은 corps 1개만 지원 (다중사 전체 재무제표 API 없음)",
  });

interface DartRawResp {
  status: string;
  message?: string;
  list?: unknown;
}

type Row = Record<string, unknown>;

// 응답 원행을 바꾸지 않고 대조할 필드만 정리한다. 생략한 값은 불일치 근거가 아니다.
function field(value: unknown): string {
  if (value == null) return "";
  if (typeof value !== "string" && typeof value !== "number") {
    throw new Error("DART 재무 응답 형식 오류: 식별 필드가 문자나 숫자가 아닙니다.");
  }
  const text = String(value).trim();
  return text === "-" ? "" : text;
}

function financialRows(raw: DartRawResp, full: boolean): Row[] {
  if (!raw || typeof raw.status !== "string") {
    throw new Error("DART 재무 응답 형식 오류: 상태 코드가 없습니다.");
  }
  if (raw.status !== "000") throw new Error(`DART 응답 오류 [${raw.status}]: ${raw.message ?? ""}`);
  const rows = raw.list ?? [];
  if (!Array.isArray(rows)) throw new Error("DART 재무 응답 형식 오류: list가 배열이 아닙니다.");
  for (const row of rows) {
    if (!row || typeof row !== "object" || Array.isArray(row) ||
        !(field(row.sj_div) || (!full && (field(row.account_nm) || field(row.account_id))))) {
      throw new Error("DART 재무 응답 형식 오류: 재무제표나 계정을 식별할 수 없는 행입니다.");
    }
  }
  return rows;
}

function namedBasis(row: Row): string {
  const label = field(row.fs_nm).replace(/\s/g, "");
  if (/^연결(?:재무제표)?$/.test(label)) return "CFS";
  if (/^(?:별도|개별)(?:재무제표)?$/.test(label)) return "OFS";
  return "";
}

const comparisons = [
  "rcept_no", "currency", "thstrm_nm", "thstrm_dt", "thstrm_amount", "thstrm_add_amount",
  "frmtrm_nm", "frmtrm_dt", "frmtrm_amount", "frmtrm_q_nm", "frmtrm_q_dt", "frmtrm_q_amount",
  "frmtrm_add_amount", "bfefrmtrm_nm", "bfefrmtrm_dt", "bfefrmtrm_amount",
];

// 같은 회사·기준·표·계정·자본 항목에서 같은 필드끼리만 대조한다. 당기와 누적은 서로 다른 값이다.
function checkComparisons(items: Row[], singleCode: string, fallback: string, warnings: string[]) {
  const groups = new Map<string, Map<string, string>>();
  const conflicts = new Set<string>();
  const fields = new Set<string>();
  const receipts = new Map<string, string>();
  const mixed = new Set<string>();
  for (const row of items) {
    const code = field(row.corp_code) || singleCode;
    const basis = field(row.fs_div).toUpperCase() || namedBasis(row) || fallback;
    const receipt = field(row.rcept_no);
    if (code && receipt) {
      if (receipts.has(code) && receipts.get(code) !== receipt) mixed.add(code);
      receipts.set(code, receipt);
    }
    const id = field(row.account_id);
    const name = field(row.account_nm);
    const section = field(row.sj_div).toUpperCase();
    if (comparisons.some((key) => key.endsWith("_amount") && typeof row[key] === "number"
        && Number.isInteger(row[key]) && !Number.isSafeInteger(row[key]))) {
      throw new Error("DART 재무 금액의 정수 정밀도를 보장할 수 없습니다. 문자열 원문을 확인하세요.");
    }
    // 다중사 응답에서 소속이 없거나 주요계정의 연결·별도 구분이 없으면 임의로 묶지 않는다.
    if (!code || !basis || !section || !(id || name)) continue;
    // 표준계정코드가 없으면 유동·비유동의 "금융업채권"처럼 이름이 같은 다른 계정이 있어 순서(ord)까지 본다.
    const order = id.startsWith("-") ? field(row.ord) : "";
    const key = JSON.stringify([code, basis, section, id, name, field(row.account_detail), order]);
    const seen = groups.get(key) ?? new Map<string, string>();
    groups.set(key, seen);
    for (const column of comparisons) {
      const raw = field(row[column]);
      if (!raw) continue;
      const value = column.endsWith("_amount") ? decimal(raw) ?? raw
        : column === "currency" ? raw.toUpperCase() : raw.replace(/\s+/g, "");
      if (seen.has(column) && seen.get(column) !== value) {
        conflicts.add(key);
        fields.add(column);
      }
      seen.set(column, value);
    }
  }
  if (mixed.size) warnings.push("같은 회사의 보고서에 여러 접수번호가 섞였습니다. 정정 여부를 확인하세요. " +
    [...mixed].join(", "));
  const columns = [...fields].sort();
  if (conflicts.size) warnings.push("같은 계정 " + conflicts.size +
    "개에서 값이 충돌합니다. 통화·비교 기간·당기와 누적 금액은 원행을 확인하세요. " + columns.join(", "));
  return { conflict_count: conflicts.size, conflict_fields: columns, mixed_receipt_corp_codes: [...mixed] };
}

export const getFinancialsTool = defineTool({
  name: "get_financials",
  description:
    "재무정보 조회 — scope=summary(주요계정, 단일/다중사 자동) 또는 full(전체 재무제표, 단일사). " +
    "full 기본값은 BS와 IS 또는 CIS입니다. 현금흐름표·자본변동표는 sj_div에 CF·SCE를 지정하세요. " +
    "요청과 다른 행의 제외 수와 누락된 회사 코드를 표시하고 금액과 비교 기간은 원행대로 반환합니다. 같은 계정의 통화·분기·누적 금액 등 충돌과 접수번호 혼재는 warnings에 표시합니다.",
  input: Input,
  handler: async (ctx, args) => {
    const records = args.corps.map((c) => resolveCorp(ctx.resolver, c));
    const codes = records.map((r) => r.corp_code);
    const requested = new Set(codes);
    const full = args.scope === "full";
    const multi = records.length > 1;
    const endpoint = full ? "fnlttSinglAcntAll.json" : multi ? "fnlttMultiAcnt.json" : "fnlttSinglAcnt.json";
    const reprt_code = REPORT_CODE[args.report];
    const bsns_year = String(args.year);
    const raw = await ctx.client.getJson<DartRawResp>(endpoint, {
      corp_code: codes.join(","),
      bsns_year,
      reprt_code,
      ...(full ? { fs_div: FS_DIV[args.fs] } : {}),
    });
    const rows = financialRows(raw, full);
    const mismatch = new Set<string>();
    const matched = new Set<string>();
    let unattributed = 0;
    const eligible = rows.filter((row) => {
      const code = field(row.corp_code);
      const year = field(row.bsns_year);
      const report = field(row.reprt_code);
      const fs = field(row.fs_div).toUpperCase();
      const named = namedBasis(row);
      if (code && !requested.has(code)) { mismatch.add("corp_code"); return false; }
      if (year && year !== bsns_year) { mismatch.add("bsns_year"); return false; }
      if (report && report !== reprt_code) { mismatch.add("reprt_code"); return false; }
      if (full && fs && fs !== FS_DIV[args.fs]) { mismatch.add("fs_div"); return false; }
      if (named && ((fs && fs !== named) || (full && named !== FS_DIV[args.fs]))) {
        mismatch.add("fs_nm");
        return false;
      }
      // 단일사 응답은 요청으로 회사를 알 수 있지만, 다중사에서 생략된 코드를 임의 배정하지 않는다.
      if (code || !multi) matched.add(code || codes[0]);
      else unattributed++;
      return true;
    });

    const warnings: string[] = [];
    const excluded = rows.length - eligible.length;
    const missing = [...requested].filter((code) => !matched.has(code));
    if (!rows.length) warnings.push("DART가 반환한 재무 행이 없습니다.");
    if (excluded) warnings.push(`요청과 다른 재무 행 ${excluded}건을 제외했습니다 (${[...mismatch].join(", ")}).`);
    if (unattributed) warnings.push(`회사 코드가 없는 ${unattributed}건은 특정 회사에 배정하지 않았습니다.`);
    if (multi && missing.length) warnings.push(`응답에서 확인되지 않은 회사 코드: ${missing.join(", ")}`);

    // 요청에 맞는 행으로만 손익계산서 유형을 고른다. 표 필터는 자료 검증과 별도로 집계한다.
    const section = (row: Row) => field(row.sj_div).toUpperCase();
    const sections = new Set(full ? eligible.map(section) : []);
    const filterDivs: readonly string[] = args.sj_div ?? ["BS", sections.has("IS") ? "IS" : "CIS"];
    const items = full ? eligible.filter((row) => filterDivs.includes(section(row))) : eligible;
    if (full && eligible.length) {
      const absent = args.sj_div?.filter((div) => !sections.has(div));
      if (absent?.length) warnings.push(`선택한 재무제표 중 응답에 없는 종류: ${absent.join(", ")}`);
      else if (!items.length) warnings.push("조회된 자료에 선택한 재무제표가 없습니다.");
    }

    const checks = checkComparisons(items, multi ? "" : codes[0], full ? FS_DIV[args.fs] : "", warnings);
    return {
      ...checks,
      mode: full ? "full" : multi ? "summary_multi" : "summary_single",
      resolved: records,
      year: args.year,
      report: args.report,
      ...(full ? { fs: args.fs, sj_div_filter: filterDivs } : {}),
      source_status: raw.status,
      total_count: rows.length,
      excluded_count: excluded,
      missing_corp_codes: missing,
      unattributed_count: unattributed,
      count: items.length,
      items,
      warnings,
    };
  },
});
