import { expect, it, vi } from "vitest";
import type { ToolCtx } from "./_helpers.js";
import { searchDisclosuresTool } from "./search-disclosures.js";

type Query = Record<string, string | number | undefined>;

function setup(reply: (q: Query) => object) {
  const getJson = vi.fn(async (_path: string, q: Query) => reply(q));
  const ctx = {
    client: { getJson },
    resolver: { resolve: () => ({ corp_code: "00000001", corp_name: "시험회사" }) },
  } as unknown as ToolCtx;
  return { getJson, run: async (args: object) => (await searchDisclosuresTool.handler(args, ctx)) as any };
}
const filing = (rcept_dt: unknown, report_nm = "사업보고서") => ({ rcept_dt, rcept_no: `${rcept_dt}000001`, report_nm });

it("days 는 지정한 종료일에서 거꾸로 센다", async () => {
  const t = setup(() => ({ status: "013" }));
  const r = await t.run({ days: 3, end: "2024-06-05" });
  expect(r.period).toEqual({ start: "20240602", end: "20240605" });
});

it("90일이 넘는 전체 회사 조회도 최신순이고, limit 은 오래된 쪽을 자른다", async () => {
  const t = setup((q) => ({ status: "000", total_page: 1, list: [filing(q.end_de), filing(q.bgn_de)] }));
  const r = await t.run({ all_pages: true, begin: "20240101", end: "20240430" });
  expect(r.items.map((i: any) => i.rcept_dt)).toEqual(["20240430", "20240331", "20240330", "20240101"]);
  const cut = await t.run({ all_pages: true, begin: "20240101", end: "20240430", limit: 1 });
  expect(cut.items[0].rcept_dt).toBe("20240430");
});

it("all_pages 는 정정공시도 돌려주고, preset 은 기본으로 뺀다", async () => {
  const t = setup(() => ({ status: "000", total_page: 1, list: [filing("20240401", "[기재정정]사업보고서")] }));
  const period = { corp: "시험회사", begin: "20240101", end: "20240430" };
  expect(await t.run({ ...period, all_pages: true })).toMatchObject({ returned: 1, include_corrections: true });
  expect(await t.run({ ...period, preset: "annual_report" })).toMatchObject({ returned: 0, include_corrections: false });
});

it("중간 페이지가 실패하면 일부만 돌려주지 않고 오류를 낸다", async () => {
  const t = setup((q) =>
    q.page_no === 1
      ? { status: "000", total_page: 2, list: [filing("20240401")] }
      : { status: "020", message: "사용한도를 초과하였습니다." },
  );
  await expect(t.run({ corp: "시험회사", all_pages: true })).rejects.toThrow(/020/);
});

it("30쪽 상한에 걸리면 truncated 로 알린다", async () => {
  const t = setup((q) => ({ status: "000", total_page: 31, list: [filing(`202404${q.page_no}`)] }));
  expect(await t.run({ corp: "시험회사", all_pages: true })).toMatchObject({ pages_fetched: 30, truncated: true });
});
