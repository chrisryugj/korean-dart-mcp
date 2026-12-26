import { expect, it } from "vitest";
import type { ToolCtx } from "./_helpers.js";
import { getMajorHoldingsTool } from "./get-major-holdings.js";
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

// 2026-12-26 삼성전자 elestock 은 3,403건이고 가장 이른 접수일이 2025-01-06 이다.
const recent = [report("2025-01-06", "가", "-1,000"), report("2026-12-15", "나", "50")];

it("DART 가 주지 않는 기간을 '보고 없음' 으로 단정하지 않는다", async () => {
  const r = await insider(recent, { start: "20240101", end: "20241231" });
  expect(r).toMatchObject({ data_from: "20250106", summary: { reports_total: 0, signal: "no_data" } });
  expect(r.summary_text).not.toContain("변동 보고 없음");
  expect(r.summary_text).toContain("20250106 이후 보고만 제공");
  const h = (await getMajorHoldingsTool.handler(
    { corp: "시험회사", start: "20240101", end: "20241231", include: ["elestock"] },
    ctx(recent),
  )) as any;
  expect(h.results[0]).toMatchObject({ total_count: 2, filtered_count: 0, data_from: "20250106" });
});

it("일부만 겹치는 기간은 집계하고 빈 구간을 알린다", async () => {
  const r = await insider(recent, { start: "20240101", end: "20250131" });
  expect(r.summary).toMatchObject({ reports_total: 1, signal: "neutral_or_mixed" });
  expect(r.summary_text).toContain("20250106 이후 보고만 제공");
});

it("자료가 있는 기간에 보고가 없으면 없다고 한다", async () => {
  const r = await insider(recent, { start: "20250601", end: "20250630" });
  expect(r.summary.signal).toBe("neutral_or_mixed");
  expect(r.summary_text).toContain("변동 보고 없음");
  expect((await insider([])).summary_text).toContain("변동 보고 없음");
});

it("최강 클러스터는 최근 매수 분기가 아니라 가장 크게 기운 분기다", async () => {
  const many = (day: string, n: number, change: string) =>
    Array.from({ length: n }, (_, i) => report(day, `${day}-${i}`, change));
  const r = await insider([...many("2025-02-01", 20, "-10"), ...many("2025-11-01", 3, "10")]);
  expect(r.summary.strongest_quarter).toBe("2025Q1");
});
