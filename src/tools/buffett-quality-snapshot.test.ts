import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ToolCtx } from "./_helpers.js";
import { buffettQualitySnapshotTool } from "./buffett-quality-snapshot.js";

beforeEach(() => vi.useFakeTimers({ now: new Date("2027-01-10T00:00:00Z") }));
afterEach(() => vi.useRealTimers());

/** published 까지의 사업보고서만 있는 회사. 보고서 하나에 3년치가 들어 있다. */
function setup(published: number, accounts?: Record<string, string>[]) {
  const getJson = vi.fn(async (_path: string, q: { bsns_year: string }) => {
    const year = Number(q.bsns_year);
    if (year > published) return { status: "013", message: "조회된 데이타가 없습니다." };
    if (accounts) return { status: "000", list: accounts };
    const row = (account_nm: string, base: number) => ({
      account_nm,
      fs_div: "CFS",
      thstrm_amount: String(base + year * 10),
      frmtrm_amount: String(base + (year - 1) * 10),
      bfefrmtrm_amount: String(base + (year - 2) * 10),
    });
    return { status: "000", list: [row("당기순이익", 0), row("자본총계", 1000), row("부채총계", 500)] };
  });
  const ctx = {
    client: { getJson },
    resolver: { resolve: (corp_name: string) => ({ corp_code: "00000001", corp_name }) },
  } as unknown as ToolCtx;
  return { getJson, run: async (args: object) => (await buffettQualitySnapshotTool.handler(args, ctx)) as any };
}

it("작년 사업보고서가 아직 없으면 재작년을 기준으로 최근 연도를 모두 보여 준다", async () => {
  const r = await setup(2025).run({ corps: ["가"], years: 5 });
  expect(r.series.map((s: any) => s.year)).toEqual([2021, 2022, 2023, 2024, 2025]);
  expect(r.window).toMatchObject({ start_year: 2021, end_year: 2025 });
});

it("작년 사업보고서가 있으면 작년이 기준이다", async () => {
  const t = setup(2026);
  expect((await t.run({ corps: ["가"], years: 3 })).window.end_year).toBe(2026);
  expect(t.getJson).toHaveBeenCalledTimes(1);
});

it("지정한 기준연도는 바꾸지 않는다", async () => {
  expect((await setup(2025).run({ corps: ["가"], years: 3, end_year: 2026 })).series).toEqual([]);
});

it("비교 결과에 실제 기준연도와 관측한 해 수를 쓴다", async () => {
  const r = await setup(2025).run({ corps: ["가", "나"], years: 4 });
  expect(r).toMatchObject({ end_year: 2025, rows: [{ years_observed: 4 }, { years_observed: 4 }] });
});

it("매출원가와 비지배지분 귀속 순이익을 총액이나 비율 계산에 쓰지 않는다", async () => {
  const r = await setup(2025, [
    { account_nm: "매출원가", thstrm_amount: "70" },
    { account_nm: "비지배지분 당기순이익", thstrm_amount: "3" },
    { account_nm: "영업이익", thstrm_amount: "12" },
    { account_nm: "자본총계", thstrm_amount: "100" },
  ]).run({ corps: ["가"], years: 3, end_year: 2025 });
  expect(r.series[2]).toMatchObject({
    revenue: null, net_income: null, operating_income: 12, op_margin_pct: null, roe_pct: null,
  });
});

it("부문별 매출과 이익만 있으면 총액을 비워 둔다", async () => {
  const r = await setup(2025, [
    { account_nm: "반도체부문 매출액", thstrm_amount: "70" },
    { account_nm: "영업이익(국내부문)", thstrm_amount: "12" },
    { account_nm: "해외부문 당기순이익", thstrm_amount: "3" },
  ]).run({ corps: ["가"], years: 3, end_year: 2025 });
  expect(r.series[2]).toMatchObject({ revenue: null, operating_income: null, net_income: null });
});

it("총액의 표준 ID가 없으면 영업수익과 손실 병기 계정을 인식한다", async () => {
  const r = await setup(2025, [
    { account_id: "ifrs-full_CostOfSales", account_nm: "매출액", thstrm_amount: "70" },
    { account_id: "ifrs-full_ProfitLossAttributableToNoncontrollingInterests", account_nm: "당기순이익", thstrm_amount: "3" },
    { account_nm: "영업수익", thstrm_amount: "200" },
    { account_nm: "영업이익(손실)", thstrm_amount: "20" },
    { account_nm: "당기순이익(손실)", thstrm_amount: "-5" },
  ]).run({ corps: ["가"], years: 3, end_year: 2025 });
  expect(r.series[2]).toMatchObject({ revenue: 200, operating_income: 20, net_income: -5, op_margin_pct: 10 });
});

it("부문별 행과 이름만 일치하는 행보다 총액의 표준 ID를 우선한다", async () => {
  const r = await setup(2025, [
    { account_id: "ifrs-full_Revenue", account_nm: "매출액", account_detail: "국내부문", thstrm_amount: "60" },
    { account_id: "dart_OperatingIncomeLoss", account_nm: "영업이익(해외부문)", thstrm_amount: "8" },
    { account_nm: "당기순이익", thstrm_amount: "3" },
    { account_id: "ifrs-full_Revenue", account_nm: "고객과의 계약에서 생기는 수익", account_detail: "-", thstrm_amount: "100" },
    { account_id: "dart_OperatingIncomeLoss", account_nm: "영업손익", thstrm_amount: "10" },
    { account_id: "ifrs-full_ProfitLoss", account_nm: "당기손익", thstrm_amount: "7", frmtrm_amount: "6" },
  ]).run({ corps: ["가"], years: 3, end_year: 2025 });
  expect(r.series[2]).toMatchObject({ revenue: 100, operating_income: 10, net_income: 7 });
  expect(r.series[1].net_income).toBe(6);
});

it("총액 계정의 띄어쓰기와 주석 번호를 허용하고 귀속 대상은 구별한다", async () => {
  const r = await setup(2025, [
    { account_nm: "매출원가 (주석 1)", thstrm_amount: "70" },
    { account_nm: "매출액(주석2)", thstrm_amount: "200" },
    { account_nm: "영업이익 (손실)", thstrm_amount: "20" },
    { account_nm: "지배주주 당기순이익 (주석 14)", thstrm_amount: "4" },
    { account_nm: "당기순이익 (손실) (주석 15)", thstrm_amount: "5" },
  ]).run({ corps: ["가"], years: 3, end_year: 2025 });
  expect(r.series[2]).toMatchObject({ revenue: 200, operating_income: 20, net_income: 5 });
});
