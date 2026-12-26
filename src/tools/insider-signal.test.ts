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
