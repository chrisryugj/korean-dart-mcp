import { calendarDay, statusCause } from "./_helpers.js";

type Item = Record<string, string>;
type Scope = { corp_code: string; bsns_year: string; reprt_code: string };
export interface PeriodicResponse { status: string; message?: string; list?: Item[] }

/** 주주·임직원 현황과 정기보고서 상세에서 같은 자료를 서로 다르게 세지 않는다. */
export function periodicRows(raw: PeriodicResponse, scope: Scope, singlePeriod: boolean) {
  const items: Item[] = [];
  const problems: string[] = [];
  let rejected = 0;
  let unknown = 0;
  let unknownDates = 0;
  if (raw.status !== "000") {
    if (raw.status !== "013") problems.push(("정기보고서 조회에 실패했습니다. " + statusCause(raw.status)).trim());
    else if (raw.list != null && (!Array.isArray(raw.list) || raw.list.length)) {
      problems.push("자료 없음 응답에 다른 자료가 섞여 있습니다.");
    }
  } else if (!Array.isArray(raw.list)) {
    problems.push("정기보고서 목록이 없거나 형식이 다릅니다.");
  } else if (!raw.list.length) {
    problems.push("정상 응답 코드이지만 정기보고서 목록이 비었습니다.");
  } else {
    for (const row of raw.list) {
      if (!row || typeof row !== "object" || Array.isArray(row) || !Object.keys(row).length) {
        rejected++;
        continue;
      }
      // 감사 표의 사업연도에는 전기·전전기 행도 있어 요청 연도와 다를 수 있다.
      const fields = ["corp_code", "reprt_code", "bsns_year", "stlm_dt"];
      if (fields.some((k) => row[k] != null && typeof row[k] !== "string" && typeof row[k] !== "number")) {
        rejected++;
        continue;
      }
      const year = String(row.bsns_year ?? "").trim().match(/^(\d{4})(?:년도?)?$/)?.[1];
      // 결산일로 사업연도를 추정하지 않는다. 낯선 날짜 표기는 원문을 남겨 확인할 수 있게 한다.
      const date = String(row.stlm_dt ?? "").trim();
      const unchecked = date !== "" && date !== "-" && !calendarDay(date);
      if ((row.corp_code != null && String(row.corp_code).trim() !== scope.corp_code)
          || (row.reprt_code != null && String(row.reprt_code).trim() !== scope.reprt_code)
          || (singlePeriod && year && year !== scope.bsns_year)
          || (unchecked && (typeof row.stlm_dt !== "string" || /^\d{4}([./-]?)\d{2}\1\d{2}$/.test(date)))) {
        rejected++;
        continue;
      }
      if (unchecked) unknownDates++;
      if (!row.corp_code || (singlePeriod && row.bsns_year != null && !year)) unknown++;
      items.push(row);
    }
  }
  if (rejected) problems.push("요청 조건이나 형식에 맞지 않는 " + rejected + "행을 제외했습니다.");
  if (unknown) problems.push("회사 또는 연도 표기를 대조할 수 없는 " + unknown + "행이 있습니다.");
  if (unknownDates) problems.push("결산일 표기를 확인할 수 없는 " + unknownDates + "행은 원문을 유지했습니다.");
  problems.push(...periodicDifferences(items, singlePeriod));
  return {
    status: typeof raw.status === "string" && /^\d{3}$/.test(raw.status) ? raw.status : null,
    count: items.length, items, partial: problems.length > 0,
    ...(problems.length ? { warning: problems.join(" ") } : {}),
  };
}

/** 서로 다른 접수일 수 있으므로 어느 한쪽을 임의로 최신본으로 간주하지 않는다. */
export function periodicDifferences(items: Item[], singlePeriod = true) {
  const notes: string[] = [];
  const receipts = new Set(items.map((row) => row.rcept_no).filter(Boolean));
  if (receipts.size > 1) notes.push("접수번호가 서로 달라 같은 보고서로 합산할 수 없습니다.");
  if (singlePeriod && new Set(items.map((row) => calendarDay(row.stlm_dt)).filter(Boolean)).size > 1) {
    notes.push("결산기준일이 서로 다릅니다.");
  }
  return notes;
}
