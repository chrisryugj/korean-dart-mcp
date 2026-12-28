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

/** 사업보고서 하나(2023~2025년)의 매출, 순이익, 자본, 부채. */
const statement = (fs_div: string, rows: Record<string, [number, number, number]>) =>
  Object.entries(rows).map(([account_nm, [y2023, y2024, y2025]]) => ({
    account_nm, fs_div,
    bfefrmtrm_amount: String(y2023), frmtrm_amount: String(y2024), thstrm_amount: String(y2025),
  }));

it("완전자본잠식인 해의 순손실을 높은 ROE와 낮은 부채비율로 바꾸지 않는다", async () => {
  const list = statement("CFS", {
    매출액: [100, 110, 120], 당기순이익: [-50, 20, -30], 자본총계: [-100, 100, 0], 부채총계: [300, 80, 200],
  });
  const r = await setup(2025, list).run({ corps: ["가"], years: 3, end_year: 2025 });
  expect(r.series.map((s: any) => [s.roe_pct, s.debt_to_equity_pct])).toEqual([[null, null], [20, 80], [null, null]]);
  expect(r.ratios).toMatchObject({ avg_roe_pct: 20, latest_debt_to_equity_pct: null, revenue_cagr_pct: 9.54 });
  expect(r.checklist.low_debt.pass).toBe(false);
  expect(r.warnings).toEqual([expect.stringMatching(/^2023·2025년 자본총계가 0 이하/)]);
});

it("한 해라도 완전자본잠식이면 모든 연도 ROE 조건을 통과시키지 않는다", async () => {
  const t = setup(2025);
  t.getJson.mockImplementation(async (_path, q) => ({
    status: "000",
    list: statement("CFS", q.bsns_year === "2025"
      ? { 당기순이익: [20, 20, 20], 자본총계: [100, 100, 100] }
      : { 당기순이익: [-20, 20, 20], 자본총계: [-100, 100, 100] }),
  }) as any);
  const r = await t.run({ corps: ["가"], years: 6, end_year: 2025 });
  expect(r.checklist.consistent_high_roe).toMatchObject({ pass: false, evidence: { roes: [20, 20, 20, 20, 20] } });
});

it("별도에서 연결로 바뀐 회사는 기준을 표시하고 양 끝을 이어 성장률을 내지 않는다", async () => {
  const t = setup(2025);
  const amounts = { 매출액: [100, 110, 120], 당기순이익: [10, 11, 12], 자본총계: [100, 100, 100] } as Record<string, [number, number, number]>;
  const basis = (first: string, last: string) => t.getJson.mockImplementation(async (_path, q) => ({
    status: "000", list: statement(q.bsns_year === "2025" ? last : first, amounts),
  }) as any);
  basis("OFS", "CFS");
  const mixed = await t.run({ corps: ["가"], years: 6, end_year: 2025 });
  expect(mixed.series.map((s: any) => s.fs_div)).toEqual(["OFS", "OFS", "OFS", "CFS", "CFS", "CFS"]);
  expect(mixed.ratios).toMatchObject({ avg_roe_pct: 11, revenue_cagr_pct: null, net_income_cagr_pct: null });
  expect(mixed.warnings).toEqual([expect.stringMatching(/별도 → 2023년 연결.*CAGR은 양 끝의 기준이 달라.*prefer_consolidated 를 false/)]);
  // 이미 별도로 조회했으면 같은 조회를 다시 권하지 않는다
  const separate = await t.run({ corps: ["가"], years: 6, end_year: 2025, prefer_consolidated: false });
  expect(separate.warnings).toEqual([expect.not.stringContaining("prefer_consolidated")]);
  const compared = await t.run({ corps: ["가", "나"], years: 6, end_year: 2025 });
  expect(compared.rows[0].warnings).toEqual(mixed.warnings);
  expect(compared.rankings.by_revenue_cagr_desc).toEqual([]);

  basis("CFS", "CFS");
  const same = await t.run({ corps: ["가"], years: 6, end_year: 2025 });
  expect(same.ratios.revenue_cagr_pct).toBe(3.71);
  expect(same.warnings).toEqual([]);
});
