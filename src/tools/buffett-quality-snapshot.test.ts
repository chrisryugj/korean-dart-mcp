import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ToolCtx } from "./_helpers.js";
import { buffettQualitySnapshotTool } from "./buffett-quality-snapshot.js";

beforeEach(() => vi.useFakeTimers({ now: new Date("2027-01-10T00:00:00Z") }));
afterEach(() => vi.useRealTimers());

/** published 까지의 사업보고서만 있는 회사. 보고서 하나에 3년치가 들어 있다. */
function setup(published: number) {
  const getJson = vi.fn(async (_path: string, q: { bsns_year: string }) => {
    const year = Number(q.bsns_year);
    if (year > published) return { status: "013", message: "조회된 데이타가 없습니다." };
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
