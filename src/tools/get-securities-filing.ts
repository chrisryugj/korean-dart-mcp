import { z } from "zod";
import { calendarDay, defineTool, failureCause, hasDartError, resolveCorp, statusCause, writtenDay } from "./_helpers.js";

const FILING: Record<string, { endpoint: string; ko: string }> = {
  equity: { endpoint: "estkRs", ko: "지분증권" },
  debt: { endpoint: "bdRs", ko: "채무증권" },
  depositary_receipt: { endpoint: "stkdpRs", ko: "증권예탁증권(DR)" },
  merger: { endpoint: "mgRs", ko: "합병" },
  exchange_transfer: { endpoint: "extrRs", ko: "주식의 포괄적 교환·이전" },
  split: { endpoint: "dvRs", ko: "분할" },
};
const FILING_TYPES = Object.keys(FILING) as [string, ...string[]];

type Fields = Record<string, unknown>;

function isObject(value: unknown): value is Fields {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

// 그룹과 행이 하나일 때는 객체로도 온다.
function toArray(x: unknown): unknown[] {
  return Array.isArray(x) ? x : x != null ? [x] : [];
}

function corpRelation(data: Fields, code: string) {
  if (data.corp_code === undefined) return "absent";
  if (typeof data.corp_code !== "string" || !/^\d{8}$/.test(data.corp_code.trim())) return "invalid";
  return data.corp_code.trim() === code ? "same" : "foreign";
}

function rowData(row: unknown): Fields | null {
  if (!isObject(row) || hasDartError(row) || (row.success !== undefined && row.success !== true)) return null;
  // 상태 필드는 행 유효성 판정과 중복 비교, 반환 데이터에서 모두 뺀다.
  const { status, success, message, error, error_code, err_code, errorCode,
    error_message, error_msg, err_msg, errorMessage, ...fields } = row;
  const values = Object.values(fields);
  return values.every((v) => v == null || typeof v === "string" || typeof v === "number") &&
    values.some((v) => typeof v === "number" || (typeof v === "string" && v.trim() !== "")) ? fields : null;
}

function receiptDay(no: string) {
  return /^\d{14}$/.test(no) ? calendarDay(no.slice(0, 8)) : null;
}

function receipt(row: Fields) {
  const value = row.rcept_no;
  const text = typeof value === "string" ? value.trim() : "";
  const day = receiptDay(text);
  // 숫자형 접수번호는 타사 상세를 차단할 때만 문자열과 대조한다.
  const digits = typeof value === "number" && Number.isSafeInteger(value) ? String(value) : "";
  const blockKey = text || (digits && receiptDay(digits) ? digits : "");
  return { present: value !== undefined, text, day, blockKey };
}

function validGroup(group: unknown, code: string): group is Fields & { title?: string | null } {
  return isObject(group) && !hasDartError(group) && group.list != null &&
    (group.corp_code === undefined || corpRelation(group, code) === "same") &&
    (group.title == null || typeof group.title === "string");
}

function filingGroups(raw: Fields, code: string, start: string, end: string) {
  const groups: { title: string | null; count: number; items: Fields[] }[] = [];
  const excluded = { invalid_group: 0, invalid_row: 0, wrong_corp: 0 };
  const listed = toArray(raw.list);
  const grouped = toArray(raw.group);
  const conflicts = new Set<string>();
  const damaged = new Set<string>();
  const confirmed = new Set<string>();
  const copies = new Map<string, number>();
  let dateIssues = 0;
  let invalidParentReceipts = 0;
  let receiptConflicts = 0;

  // 타사 접수는 항상 차단한다. 코드 손상만 있으면 정상 그룹이나 행에서 같은 법인의 접수를 확인한다.
  for (const group of [...grouped, { list: listed }]) {
    if (!isObject(group)) continue;
    const parent = corpRelation(group, code);
    const parentNo = receipt(group);
    const usable = validGroup(group, code);
    if (parent === "foreign" && parentNo.blockKey) conflicts.add(parentNo.blockKey);
    else if (parent === "invalid" && parentNo.text) damaged.add(parentNo.text);
    else if (usable && parent === "same" && parentNo.day) confirmed.add(parentNo.text);
    for (const row of toArray(group.list)) {
      if (!isObject(row)) continue;
      const child = corpRelation(row, code);
      const childNo = receipt(row);
      if (parent === "foreign" || child === "foreign") {
        const key = childNo.blockKey || parentNo.blockKey;
        if (key) conflicts.add(key);
        continue;
      }
      const no = childNo.present ? childNo : parentNo;
      if (parent === "invalid" || child === "invalid") {
        const key = childNo.text || parentNo.text;
        if (key) damaged.add(key);
      } else if (usable && (child === "same" || (parent === "same" && !parentNo.present)) &&
          no.day && rowData(row)) confirmed.add(no.text);
    }
  }

  function addGroup(group: unknown, standalone = false) {
    if (!validGroup(group, code)) {
      excluded.invalid_group++;
      return;
    }
    const rows = toArray(group.list);
    const parentNo = receipt(group);
    if (parentNo.present && !parentNo.day) invalidParentReceipts++;
    const items: Fields[] = [];
    for (const row of rows) {
      const item = rowData(row);
      if (!item) {
        excluded.invalid_row++;
        continue;
      }
      const relation = corpRelation(item, code);
      const itemNo = receipt(item);
      const no = itemNo.present ? itemNo : parentNo;
      const corpKey = itemNo.text || parentNo.text;
      if (relation === "foreign" || (relation === "absent" && conflicts.has(itemNo.blockKey || parentNo.blockKey))) {
        excluded.wrong_corp++;
      } else if (relation === "invalid" || (relation === "absent" && damaged.has(corpKey) && !confirmed.has(corpKey))) {
        excluded.invalid_row++;
      } else {
        // 상속한 접수번호는 비교에만 쓰고 반환할 원행에는 보태지 않는다.
        if (listed.length && grouped.length) {
          const comparable = no.day ? { ...item, rcept_no: no.text } : item;
          const key = JSON.stringify(comparable, Object.keys(comparable).sort());
          const count = copies.get(key) ?? 0;
          if (standalone && count) {
            copies.set(key, count - 1);
            continue;
          }
          if (!standalone) copies.set(key, count + 1);
        }
        if (parentNo.day && itemNo.day && parentNo.text !== itemNo.text) receiptConflicts++;
        if ((itemNo.present && !itemNo.day) || (no.day && (no.day < start || no.day > end))) dateIssues++;
        items.push(item);
      }
    }
    if (items.length || !rows.length) groups.push({ title: group.title ?? null, count: items.length, items });
  }

  for (const group of grouped) addGroup(group);
  if (!groups.some((g) => g.count)) groups.length = 0;
  if (listed.length) addGroup({ list: listed }, true);
  const warnings: string[] = [];
  if (invalidParentReceipts) warnings.push(`접수번호가 유효하지 않은 그룹이 ${invalidParentReceipts}개입니다.`);
  if (receiptConflicts) warnings.push(`그룹과 접수번호가 다른 ${receiptConflicts}행을 보존했습니다.`);
  if (dateIssues) warnings.push(`접수일이 불명확하거나 조회 기간을 벗어난 ${dateIssues}행을 보존했습니다. 정정 여부를 확인하세요.`);
  if (excluded.invalid_group) warnings.push(`형식이나 법인코드가 맞지 않는 그룹 ${excluded.invalid_group}개를 제외했습니다.`);
  if (excluded.invalid_row) warnings.push(`형식이나 소속 법인을 확인할 수 없는 ${excluded.invalid_row}행을 제외했습니다.`);
  if (excluded.wrong_corp) warnings.push(`법인코드가 일치하지 않는 ${excluded.wrong_corp}행을 제외했습니다.`);
  if (raw.status === "013") {
    if (groups.length || warnings.length) warnings.unshift("자료 없음 코드(013)와 응답 내용이 일치하지 않습니다.");
    groups.length = 0;
  } else if (!groups.length && !warnings.length) {
    warnings.push("정상 응답 코드(000)이지만 증권신고서 목록이 비었습니다.");
  }
  return { groups, excluded, warning: warnings.join(" ") };
}

const Input = z.object({
  corp: z.string("회사를 입력하세요.").min(1, "회사를 입력하세요.").describe("회사명/종목코드/corp_code"),
  filing_type: z
    .enum(FILING_TYPES, "증권신고서 유형 6종 중 한 가지를 선택하세요.")
    .describe(
      "증권신고서 유형 한 가지를 선택하세요. equity(지분증권)/debt(채무증권)/depositary_receipt(예탁증권)/merger(합병)/exchange_transfer(주식의 포괄적 교환·이전)/split(분할)",
    ),
  begin: z.string("시작일을 문자열로 입력하세요.").describe("시작 접수일(2015년부터, YYYY-MM-DD 또는 YYYYMMDD)"),
  end: z.string("종료일을 문자열로 입력하세요.").optional().describe("종료 접수일(생략하면 시작일과 동일)"),
});

export const getSecuritiesFilingTool = defineTool({
  name: "get_securities_filing",
  description:
    "DS006 증권신고서 6종 중 한 유형의 발행조건·인수인·자금사용목적·외부평가 등을 조회합니다. " +
    "total_items는 반환한 표의 행 수입니다. 한 신고서에 여러 행이 있을 수 있어 신고서 건수나 정정에 따른 대체 관계, 최신본은 판단하지 않습니다. " +
    "partial이 참이면 누락 또는 응답 이상에 관한 warning을 확인하세요.",
  input: Input,
  handler: async (ctx, args) => {
    const bgn_de = writtenDay(args.begin);
    const end_de = args.end === undefined ? bgn_de : writtenDay(args.end);
    if (!bgn_de) throw new Error("유효한 달력 날짜를 시작일로 입력하세요.");
    if (!end_de) throw new Error("유효한 달력 날짜를 종료일로 입력하세요.");
    // 시작일이 2015년 전이어도 DART 는 2015년부터의 자료를 준다.
    if (end_de < "20150101") throw new Error("증권신고서는 2015년부터 조회할 수 있습니다.");
    if (bgn_de > end_de) throw new Error("시작일이 종료일보다 늦습니다.");

    const record = resolveCorp(ctx.resolver, args.corp);
    const meta = FILING[args.filing_type];
    let raw: unknown;
    try {
      raw = await ctx.client.getJson(`${meta.endpoint}.json`, { corp_code: record.corp_code, bgn_de, end_de });
    } catch (e) {
      throw new Error("DART 증권신고서 조회 실패" + failureCause(e));
    }
    if (!isObject(raw) || typeof raw.status !== "string" || !/^\d{3}$/.test(raw.status)) {
      throw new Error("DART 증권신고서 조회 실패");
    }
    if (raw.status !== "000" && raw.status !== "013") throw new Error("DART 증권신고서 조회 실패 " + statusCause(raw.status));
    if (hasDartError(raw, raw.status)) throw new Error("DART 증권신고서 조회 실패");
    if (raw.corp_code !== undefined && corpRelation(raw, record.corp_code) !== "same") {
      throw new Error("증권신고서 응답의 법인코드가 일치하지 않습니다.");
    }

    const { groups, excluded, warning } = filingGroups(raw, record.corp_code, bgn_de, end_de);
    const partial = warning.length > 0;
    const noData = raw.status === "013" && !partial;
    return {
      tool: "get_securities_filing",
      filing_type: args.filing_type,
      filing_ko: meta.ko,
      endpoint: meta.endpoint,
      resolved: record,
      period: { start: bgn_de, end: end_de },
      status: raw.status,
      message: partial ? "증권신고서 응답 확인 필요" : noData ? "조회된 자료가 없습니다." : "정상",
      group_count: groups.length,
      total_items: groups.reduce((n, group) => n + group.count, 0),
      partial,
      excluded,
      ...(partial ? { warning } : {}),
      ...(noData ? { note: `해당 기간(${bgn_de}~${end_de})에 조회된 ${meta.ko} 증권신고서 자료가 없습니다.` } : {}),
      groups,
    };
  },
});
