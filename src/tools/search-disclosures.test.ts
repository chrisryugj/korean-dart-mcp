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
const filing = (rcept_dt: string | number | undefined, report_nm = "사업보고서") => ({ corp_code: "00000001", rcept_dt: String(rcept_dt), rcept_no: `${rcept_dt}000001`, report_nm });

it.each(["", "   ", "\t\n"])("회사를 비워도 전체 공시 검색으로 넓히지 않는다 (%j)", async (corp) => {
  const t = setup(() => ({ status: "013" }));
  await expect(t.run({ corp, all_pages: true })).rejects.toThrow();
  expect(t.getJson).not.toHaveBeenCalled();
});

it("회사를 생략할 때만 전체 공시를 조회한다", async () => {
  const t = setup(() => ({ status: "013" }));
  await t.run({ days: 1 });
  await t.run({ corp: "시험회사", days: 1 });
  expect(t.getJson.mock.calls.map(([, q]) => q.corp_code)).toEqual([undefined, "00000001"]);
});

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

it("한 응답 안의 순서가 섞여 있어도 최신 공시를 남긴다", async () => {
  // 2024년 11~12월 주요사항 첫 쪽의 실제 순서
  const t = setup(() => ({
    status: "000",
    total_page: 1,
    list: [filing("20241204", "[첨부추가]주요사항보고서"), filing("20241231", "[첨부정정]주요사항보고서")],
  }));
  const r = await t.run({ corp: "시험회사", end: "20241231", all_pages: true, limit: 1 });
  expect(r).toMatchObject({ items: [{ rcept_dt: "20241231" }], truncated: true });
});

it("final_only 는 마지막 정정본만 받으므로 preset 도 그것을 빼지 않는다", async () => {
  const t = setup(() => ({ status: "000", total_page: 1, list: [filing("20240401", "[기재정정]사업보고서")] }));
  expect(await t.run({ corp: "시험회사", end: "20240401", preset: "annual_report", final_only: true })).toMatchObject({ returned: 1 });
});

it("all_pages 는 정정공시도 돌려주고, preset 은 기본으로 뺀다", async () => {
  const t = setup(() => ({ status: "000", total_page: 1, list: [filing("20240401", "[기재정정]사업보고서")] }));
  const period = { corp: "시험회사", begin: "20240101", end: "20240430" };
  expect(await t.run({ ...period, all_pages: true })).toMatchObject({ returned: 1, include_corrections: true });
  expect(await t.run({ ...period, all_pages: true, include_corrections: false })).toMatchObject({ returned: 0 });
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
  const t = setup((q) => ({ status: "000", total_page: 31, list: [filing("202404" + String(q.page_no).padStart(2, "0"))] }));
  expect(await t.run({ corp: "시험회사", end: "20240430", all_pages: true })).toMatchObject({ pages_fetched: 30, truncated: true });
});

const batch = { corp: "시험회사", all_pages: true, begin: "2024-01-01", end: "20240430" };
const hundred = Array.from({ length: 100 }, (_, i) => ({
  ...filing("20240401"), rcept_no: "20240401" + String(i + 1).padStart(6, "0"),
}));
const firstPage = { status: "000", total_count: 101, total_page: 2, page_no: 1, list: hundred };

it.each([
  { begin: "20230229", end: "20230315" },
  { end: "20240301오류" },
  { begin: "2024-02-30", end: "2024-06-05", all_pages: true },
  { end: "20241301", preset: "annual_report" },
  { begin: "20240401", end: "20240331", corp: "시험회사" },
])("달력에 없거나 뒤집힌 조회 기간은 요청 전에 거절한다 ($begin, $end)", async (args) => {
  const t = setup(() => ({ status: "013" }));
  await expect(t.run(args)).rejects.toThrow(/날짜|시작일/);
  expect(t.getJson).not.toHaveBeenCalled();
});

it("윤일과 두 끝을 포함한 90일은 한 번, 91일은 둘로 나눈다", async () => {
  const t = setup(() => ({ status: "013" }));
  const args = { begin: "2024-01-01", all_pages: true };
  await t.run({ ...args, end: "20240330" });
  await t.run({ ...args, end: "20240331" });
  await t.run({ ...args, end: "20240331", corp: "시험회사" });
  await t.run({ ...args, begin: "20240229", end: "20240229" });
  expect(t.getJson.mock.calls.map(([, q]) => [q.bgn_de, q.end_de])).toEqual([
    ["20240101", "20240330"],
    ["20240101", "20240330"], ["20240331", "20240331"],
    ["20240101", "20240331"], ["20240229", "20240229"],
  ]);
});

it("기본 기간과 명시한 시작일을 유지하고 40구간을 넘으면 요청하지 않는다", async () => {
  const t = setup(() => ({ status: "013" }));
  expect((await t.run({ end: "20240331" })).period).toEqual({ start: "20240101", end: "20240331" });
  expect((await t.run({ preset: "merger", end: "20240331" })).period.start).toBe("20240324");
  expect((await t.run({ preset: "merger", begin: "20240229", end: "20240331", days: 3 })).period.start).toBe("20240229");
  await expect(t.run({ all_pages: true, begin: "20000101", end: "20240331" })).rejects.toThrow(/40/);
  expect(t.getJson).toHaveBeenCalledTimes(3);
});

it("자료 없음은 첫 쪽에서만 전체 0건으로 확정한다", async () => {
  const t = setup(() => ({ status: "013" }));
  expect(await t.run({ page: 1 })).toMatchObject({ total_count: 0, total_pages: 0, items: [], truncated: false });
  expect(await t.run({ page: 3 })).toMatchObject({
    page: 3, total_count: null, total_pages: null, items: [], truncated: true, warning: expect.stringContaining("013"),
  });
  expect(await t.run(batch)).toMatchObject({ returned: 0, pages_fetched: 0, truncated: false });
});

it.each([
  [{ status: "013" }, "013"],
  [{ status: "000", list: [] }, "비었"],
  [{ status: "000", list: [hundred[0]] }, "중복 접수번호"],
  [{ status: "000", page_no: 1, list: hundred }, "다른 쪽"],
] as const)("예고한 둘째 쪽이 불완전하면 고유한 첫 쪽만 보존한다 (%s)", async (second, reason) => {
  const t = setup((q) => q.page_no === 1 ? firstPage : second);
  const result = await t.run(batch);
  expect(result).toMatchObject({
    truncated: true, total_fetched: 100, returned: 100, warning: expect.stringContaining(reason),
  });
  expect(result.items.map((item: any) => item.rcept_no)).toEqual(hundred.map((item) => item.rcept_no));
});

it("총수가 달라지면 없는 보고서로 단정하지 않고, 정상 대조군은 잘림 없이 반환한다", async () => {
  const final = { status: "000", total_count: "101", total_page: "2", page_no: "2", list: [filing("20240331")] };
  const t = setup((q) => q.page_no === 1 ? firstPage : final);
  const complete = await t.run(batch);
  expect(complete).toMatchObject({ returned: 101, pages_fetched: 2, truncated: false });
  expect(complete).not.toHaveProperty("warning");
  final.total_count = "102";
  expect(await t.run({ ...batch, preset: "merger" })).toMatchObject({
    returned: 0, matched: 0, total_fetched: 101, truncated: true, warning: expect.stringContaining("건수"),
  });
});

it("기간이 나뉘어도 접수번호 중복을 한 번만 세고 같은 날의 별개 정정본은 유지한다", async () => {
  const original = filing("20240330");
  const corrected = { ...original, rcept_no: "20240330000002", report_nm: "[정정]사업보고서" };
  const t = setup((q) => ({
    status: "000", total_page: 1, list: q.bgn_de === "20240101" ? [original] : [original, corrected],
  }));
  expect(await t.run({ all_pages: true, begin: "20240101", end: "20240331" })).toMatchObject({
    chunks: 2, truncated: true, total_fetched: 2, returned: 2, warning: expect.stringContaining("중복"),
    items: [{ rcept_no: original.rcept_no }, { rcept_no: corrected.rcept_no }],
  });
});

it("정정 프리셋과 일반 프리셋의 정정 제외는 같은 표기에 적용한다", async () => {
  const prefixes = ["[정정]", "[기재정정]", "[첨부정정]", "[첨부추가]", "[ 기재 정정 ]", "[정정신고(보고)]", ""];
  const list = prefixes.map((prefix, i) => filing("2024040" + (i + 1), prefix + "사업보고서"));
  const t = setup(() => ({ status: "000", total_page: 1, list }));
  expect(await t.run({ ...batch, preset: "correction_all", include_corrections: false })).toMatchObject({ returned: 6 });
  expect(await t.run({ ...batch, preset: "annual_report" })).toMatchObject({
    returned: 1, items: [{ report_nm: "사업보고서" }],
  });
  expect(await t.run({ ...batch, include_corrections: true })).toMatchObject({ returned: 7 });
});

it("자료 없는 쪽과 함께 도착한 인증 오류나 통신 실패를 부분 성공으로 돌리지 않는다", async () => {
  for (const fail of [false, true]) {
    const t = setup((q) => {
      if (q.page_no === 1) return { ...firstPage, total_page: 3, total_count: 201 };
      if (q.page_no === 2) return { status: "013" };
      if (fail) throw new Error("통신 실패");
      return { status: "010", message: "인증키 오류" };
    });
    await expect(t.run({ ...batch, concurrency: 2 })).rejects.toThrow(fail ? /통신 실패/ : /010/);
  }
});

it.each([true, false])("요청 법인·기간과 다른 행이 정상 접수번호를 먼저 차지하지 않는다 (%s)", async (all_pages) => {
  const good = filing("20240331");
  const t = setup(() => ({ status: "000", total_page: 1, list: [
    { ...good, corp_code: "00000002", report_nm: "다른 회사" },
    { ...good, corp_code: undefined }, { ...good, rcept_dt: "20231231" },
    filing("20240231"), { ...good, rcept_no: "잘못된 번호" }, good,
  ] }));
  const r = await t.run({ ...batch, all_pages });
  expect(r).toMatchObject({ truncated: true, warning: expect.any(String),
    items: [{ corp_code: "00000001", report_nm: "사업보고서", rcept_no: good.rcept_no }] });
  if (!all_pages) expect(r.total_count).toBeNull();
});

it("다른 분할 구간의 날짜는 경고하되 전체 기간의 고유한 접수는 보존한다", async () => {
  const t = setup((q) => ({ status: "000", total_page: 1, list: [filing(
    q.bgn_de === "20240101" ? "20240331" : "20240329")] }));
  const r = await t.run({ all_pages: true, begin: "20240101", end: "20240331" });
  expect(r).toMatchObject({ returned: 2, truncated: true, warning: expect.stringContaining("구간") });
});

it("공시 검색 실패는 코드의 뜻만 표시하고 원격 응답과 요청 세부를 숨긴다", async () => {
  for (const fail of [false, true]) {
    const t = setup(() => {
      if (fail) throw new Error("상세주소");
      return { status: "020", message: "오류원문" };
    });
    await expect(t.run(batch)).rejects.toThrow(fail ? /^DART 공시 목록 통신 실패$/ : /^DART list 오류 \[020\] 요청 제한 초과$/);
  }
});

it("검색 기본일은 한국의 자정에 다음 날로 넘어간다", async () => {
  vi.useFakeTimers({ now: new Date("2024-02-29T15:01:00Z"), toFake: ["Date"] });
  try {
    const r = await setup(() => ({ status: "013" })).run({ days: 1 });
    expect(r.period).toEqual({ start: "20240229", end: "20240301" });
  } finally {
    vi.useRealTimers();
  }
});

it("전체 건수가 없을 때도 중간 쪽이 짧으면 누락 가능성을 알린다", async () => {
  const t = setup((q) => ({
    status: "000", total_page: 2, page_no: q.page_no,
    list: [filing(q.page_no === 1 ? "20240402" : "20240401")],
  }));
  expect(await t.run(batch)).toMatchObject({
    returned: 2, truncated: true, warning: expect.stringContaining("마지막 쪽"),
  });
});
