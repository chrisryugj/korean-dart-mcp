import { expect, it } from "vitest";
import type { ToolCtx } from "./_helpers.js";
import { getFinancialsTool } from "./get-financials.js";

function run(divs: string[], args: object = {}) {
  const ctx = {
    resolver: { resolve: () => ({ corp_code: "00000001", corp_name: "시험회사" }) },
    client: { getJson: async () => ({ status: "000", list: divs.map((sj_div) => ({ sj_div, account_nm: sj_div })) }) },
  } as unknown as ToolCtx;
  return getFinancialsTool.handler({ corps: ["시험회사"], year: 2024, scope: "full", ...args }, ctx) as Promise<any>;
}

it("손익을 포괄손익계산서 하나로 낸 회사도 기본 조회에 손익이 나온다", async () => {
  // 카카오 2024: BS 65, CIS 28, CF 41, SCE 97 (IS 없음)
  const r = await run(["BS", "CIS", "CF", "SCE"]);
  expect(r.sj_div_filter).toEqual(["BS", "CIS"]);
  expect(r.items.map((i: any) => i.sj_div)).toEqual(["BS", "CIS"]);
});

it("손익계산서가 따로 있으면 기본값은 그대로다", async () => {
  expect((await run(["BS", "IS", "CIS", "CF"])).items.map((i: any) => i.sj_div)).toEqual(["BS", "IS"]);
});

it("지정한 필터는 바꾸지 않는다", async () => {
  expect((await run(["BS", "CIS", "CF"], { sj_div: ["CF"] })).sj_div_filter).toEqual(["CF"]);
});
