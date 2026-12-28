import { afterAll, beforeAll, expect, it, vi } from "vitest";
import type { ToolCtx } from "./_helpers.js";
import { insiderSignalTool } from "./insider-signal.js";

const report = (rcept_dt: string, repror: string, change: string) => ({
  rcept_dt,
  repror,
  sp_stock_lmp_irds_cnt: change,
});
const ctx = (list: object[]) =>
  ({
    resolver: { resolve: () => ({ corp_code: "00000001", corp_name: "시험회사" }) },
    client: { getJson: async () => (list.length ? { status: "000", list } : { status: "013" }) },
  }) as unknown as ToolCtx;
const insider = (list: object[], args: object = {}) =>
  insiderSignalTool.handler({ corp: "시험회사", ...args }, ctx(list)) as Promise<any>;

// 2026-12-26 에 12개사로 확인했다. 2024-12-24 접수분까지는 오지 않고 2024-12-27 접수분부터 온다.
beforeAll(() => void vi.useFakeTimers({ now: new Date("2026-12-26T12:00:00"), toFake: ["Date"] }));
afterAll(() => void vi.useRealTimers());
const recent = [report("2025-04-15", "가", "-1,000"), report("2026-12-15", "나", "50")];

it.each([
  ["지난 기간", recent, { start: "20240101", end: "20241130" }],
  ["종료일만 지정", recent, { end: "20241130" }],
  ["최근 2년 보고가 없는 회사", [], { start: "20240101", end: "20241130" }],
])("DART 가 주지 않는 기간을 '보고 없음' 으로 단정하지 않는다: %s", async (_name, list, period) => {
  const r = await insider(list, period);
  expect(r.summary).toMatchObject({ reports_total: 0, signal: "no_data" });
  expect(r.summary_text).toMatch(/자료 없음\. DART 는 최근 2년치 보고만 제공/);
});

it("일부만 겹치는 기간은 집계하고 빈 구간을 알린다", async () => {
  for (const period of [{ start: "20240101", end: "20250430" }, { end: "20250430" }]) {
    const r = await insider(recent, period);
    expect(r.summary).toMatchObject({ reports_total: 1, signal: "neutral_or_mixed" });
    expect(r.summary_text).toContain("최근 2년치 보고만 제공");
  }
  // 겹치는 날이 며칠뿐이면 보고가 없어도 그 전은 모른다고 알린다
  expect((await insider(recent, { end: "20241231" })).summary_text).toMatch(/변동 보고 없음\. DART 는 최근 2년치/);
});

it("DART 가 주는 기간에 보고가 없으면 없다고 한다", async () => {
  // 회사의 첫 보고일(4월 15일)보다 앞이어도 2년 안이면 정말로 없는 것이다.
  const r = await insider(recent, { start: "20250201", end: "20250331" });
  expect(r.summary.signal).toBe("neutral_or_mixed");
  expect(r.summary_text).toBe("시험회사: 20250201~20250331 임원·주요주주 변동 보고 없음.");
  expect((await insider([])).summary_text).toContain("변동 보고 없음");
});

it("최강 클러스터는 최근 매수 분기가 아니라 가장 크게 기운 분기다", async () => {
  const many = (day: string, n: number, change: string) =>
    Array.from({ length: n }, (_, i) => report(day, `${day}-${i}`, change));
  const r = await insider([...many("2025-02-01", 20, "-10"), ...many("2025-11-01", 3, "10")]);
  expect(r.summary.strongest_quarter).toBe("2025Q1");
});

it("접수번호와 모든 필드가 같은 행은 필드 순서가 달라도 전체와 분기에서 한 번만 센다", async () => {
  const buy = { ...report("2025-04-15", "가", "100"), rcept_no: "20250415000101" };
  const sell = { ...report("2025-04-15", "나", "-40"), rcept_no: "20250415000102" };
  const flat = { ...report("2025-04-15", "다", "0"), rcept_no: "20250415000103" };
  const r = await insider([
    buy, sell, flat, { rcept_no: buy.rcept_no, ...report("2025-04-15", "가", "100") }, { ...sell }, { ...flat },
  ], { reporters_topn: 2 });
  expect(r.summary).toMatchObject({
    reports_total: 3, buy_events: 1, sell_events: 1, net_change_shares: 60, unique_buyers: 1, unique_sellers: 1,
  });
  expect(r.summary_text).toContain("3건 보고 (매수 1 / 매도 1)");
  expect(r.quarterly_clusters).toMatchObject([{
    quarter: "2025Q2", net_change: 60, reporters_total: 2, reporters_truncated: false,
    reporters: [{ name: "가", change: 100 }, { name: "나", change: -40 }],
  }]);
});

it("접수번호, 보고자, 주식 종류, 상세와 합계 구분, 증감 수량 중 하나라도 다르면 보존한다", async () => {
  const row = {
    ...report("2025-04-15", "가", "10"), rcept_no: "20250415000101", stock_knd: "보통주", se: "상세",
  };
  const r = await insider([
    row, { ...row, rcept_no: "20250415000102" }, { ...row, repror: "나" },
    { ...row, stock_knd: "우선주" }, { ...row, se: "합계" }, { ...row, sp_stock_lmp_irds_cnt: "20" },
  ]);
  expect(r.summary).toMatchObject({ reports_total: 6, buy_events: 6, unique_buyers: 2, net_change_shares: 70 });
});

it.each([{}, { rcept_no: " " }, { rcept_no: "-" }])(
  "접수번호를 확인할 수 없으면 같은 내용도 각각 센다 (%j)", async (fields) => {
    const row = { ...report("2025-04-15", "가", "10"), ...fields };
    const r = await insider([row, { ...row }]);
    expect(r.summary).toMatchObject({ reports_total: 2, buy_events: 2, net_change_shares: 20 });
  },
);

it.each([["매수", "100", "strong_buy_cluster"], ["매도", "-100", "strong_sell_cluster"]])(
  "%s 인원이 한 분기에 모였을 때만 strong 신호를 준다", async (_name, change, strong) => {
    const names = ["가", "나", "다"];
    const spread = await insider(names.map((n, i) => report(`2026-0${i * 3 + 1}-15`, n, change)));
    expect(spread.summary).toMatchObject({ signal: "neutral_or_mixed", strongest_quarter: null });
    const together = await insider(names.map((n) => report("2026-04-15", n, change)));
    expect(together.summary).toMatchObject({ signal: strong, strongest_quarter: "2026Q2" });
  });
