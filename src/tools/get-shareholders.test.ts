import { expect, it } from "vitest";
import type { ToolCtx } from "./_helpers.js";
import { getShareholdersTool } from "./get-shareholders.js";
import { getPeriodicReportTool } from "./get-periodic-report.js";

const company = { corp_code: "00000001", corp_name: "시험회사" };
const item = { corp_code: company.corp_code, rcept_no: "20250331000123", bsns_year: "2024",
  reprt_code: "11011", stlm_dt: "2024-12-31", stock_knd: "보통주", trmend_posesn_stock_co: "0" };
const one = { corp: "시험회사", year: 2024, sections: ["largest_shareholder"] };
function context(getJson: (name: string, args: Record<string, string>) => unknown) {
  return { resolver: { resolve: () => company }, client: { getJson } } as unknown as ToolCtx;
}
const from = (list: unknown) => context(() => ({ status: "000", list }));

it("회사·사업연도·보고서가 다른 항목과 손상 행을 빼고 유효한 원행만 남긴다", async () => {
  const ctx = from([null, { ...item, corp_code: "00000002" }, { ...item, bsns_year: "2023" },
    { ...item, reprt_code: "11012" }, { ...item, stlm_dt: "2024-02-30" }, item, {}]);
  const accepted = { count: 1, items: [item], partial: true, warning: expect.any(String) };
  expect(await getShareholdersTool.handler(one, ctx)).toMatchObject({ partial: true, sections: [accepted] });
  expect(await getPeriodicReportTool.handler({ ...one, report_type: "largest_shareholder" }, ctx))
    .toMatchObject(accepted);
});

it("연결되는 섹션의 서로 다른 접수와 기준일을 보존하고 함께 해석할 때 경고한다", async () => {
  const calls: string[] = [];
  const other = { ...item, rcept_no: "20250401000123", stlm_dt: "2024-03-31" };
  const result = await getShareholdersTool.handler({ ...one, sections: ["total_stocks", "largest_shareholder", "total_stocks"] },
    context((name, q) => {
      calls.push(name);
      expect(q).toEqual({ corp_code: company.corp_code, reprt_code: "11011", bsns_year: "2024" });
      return { status: "000", list: [name === "stockTotqySttus.json" ? item : other] };
    }));
  expect(calls).toHaveLength(2);
  expect(result).toMatchObject({ partial: true, warning: expect.stringMatching(/접수/),
    sections: [{ items: [item] }, { items: [other] }] });
  expect((result as any).warning).toMatch(/기준일/);
});

it("정정 전후 명부를 임의로 합산하거나 마지막 것만 선택하지 않는다", async () => {
  const other = { ...item, rcept_no: "20250401000123" };
  expect(await getShareholdersTool.handler(one, from([item, other])))
    .toMatchObject({ partial: true, sections: [{ items: [item, other], warning: expect.stringMatching(/접수/) }] });
});

it("자료 없음과 누락된 목록, 통신 장애가 정상 섹션을 덮지 않는다", async () => {
  const result = await getShareholdersTool.handler({ ...one, sections: undefined }, context((name) => {
    if (name === "hyslrSttus.json") return { status: "000", list: [item] };
    if (name === "hyslrChgSttus.json") return { status: "013", message: "자료 없음" };
    if (name === "mrhlSttus.json") return { status: "000" };
    throw new Error("원격오류상세정보");
  }));
  expect(result).toMatchObject({ partial: true, sections: [
    { status: "000", count: 1, partial: false }, { status: "013", count: 0, partial: false },
    { status: "000", count: 0, partial: true }, { partial: true, error: expect.any(String) },
  ] });
  expect(JSON.stringify(result)).not.toContain("원격오류상세정보");
});

it.each(["auditor_opinion", "audit_service_contract", "non_audit_service_contract"])(
  "%s에 나란히 적힌 당기와 전기는 같은 보고서의 원행으로 남긴다", async (report_type) => {
  const rows = [{ ...item, bsns_year: "제12기 (당기)" }, { ...item, bsns_year: "2023년" }];
  expect(await getPeriodicReportTool.handler({ ...one, report_type }, from(rows)))
    .toMatchObject({ items: rows, count: 2, partial: false });
});

it("자료 없음과 본문이 함께 오면 정상적인 무자료로 반환하지 않는다", async () => {
  const ctx = context(() => ({ status: "013", message: "조회 결과 없음", list: [item] }));
  expect(await getShareholdersTool.handler(one, ctx)).toMatchObject({
    partial: true, sections: [{ count: 0, status: "013", partial: true }],
  });
  expect(await getPeriodicReportTool.handler({ ...one, report_type: "total_stocks" }, ctx))
    .toMatchObject({ count: 0, partial: true });
});

it.each(["employees", "executives", "executive_compensation_total", "individual_pay_top5"])(
  "%s 조회에서 다른 연도와 잘못된 결산일은 집계하지 않는다", async (report_type) => {
    const ctx = from([item, { ...item, bsns_year: "2023" }, { ...item, stlm_dt: "2024-11-31" }]);
    expect(await getPeriodicReportTool.handler({ ...one, report_type }, ctx))
      .toMatchObject({ count: 1, items: [item], partial: true });
  },
);

it("정기보고서 오류 상세는 응답 코드가 잘못됐거나 요청이 실패해도 내보내지 않는다", async () => {
  const args = { ...one, report_type: "employees" };
  for (const bad of [() => ({ status: "원격오류본문" }), () => { throw new Error("원격오류본문"); }]) {
    await expect(getPeriodicReportTool.handler(args, context(bad)))
      .rejects.toThrow(/^DART 정기보고서 조회 실패$/);
  }
});

it("정상 코드지만 비어 있는 목록에는 불완전 표시를 붙인다", async () => {
  expect(await getPeriodicReportTool.handler({ ...one, report_type: "employees" }, from([])))
    .toMatchObject({ count: 0, status: "000", partial: true });
});

it("형식이 손상된 회사 코드나 일자를 문자열로 바꿔 통과시키지 않는다", async () => {
  const rows = [{ ...item, corp_code: [item.corp_code] }, { ...item, bsns_year: [item.bsns_year] },
    { ...item, reprt_code: [item.reprt_code] }, { ...item, stlm_dt: 0 }];
  expect(await getShareholdersTool.handler(one, from(rows)))
    .toMatchObject({ partial: true, sections: [{ items: [], count: 0 }] });
});

it.each(["2024년 12월 31일", "2024.12.31."])("낯선 결산일 표기 %s는 행을 보존하고 알려준다", async (stlm_dt) => {
  const rows = [{ ...item, stlm_dt }];
  expect(await getShareholdersTool.handler(one, from(rows)))
    .toMatchObject({ partial: true, sections: [{ items: rows, warning: expect.stringMatching(/결산일/) }] });
});

it("대시 앞뒤의 공백과 사업연도가 다른 결산일로 주주를 제외하지 않는다", async () => {
  const rows = [{ ...item, stlm_dt: " - " }, { ...item, stlm_dt: "2025-03-31" }];
  expect(await getPeriodicReportTool.handler({ ...one, report_type: "largest_shareholder" }, from(rows)))
    .toMatchObject({ items: rows, count: 2, partial: false });
});

it("배당의 비교 연도 열을 보존하고 요청과 다른 연도 및 무효 날짜 행을 제외한다", async () => {
  const valid = { ...item, thstrm: "22", frmtrm: "18", lwfr: "17" };
  const ctx = from([valid, { ...item, bsns_year: "2023" }, { ...item, stlm_dt: "20240230" }]);
  expect(await getPeriodicReportTool.handler({ ...one, report_type: "dividends" }, ctx))
    .toMatchObject({ items: [valid], count: 1, partial: true });
});
