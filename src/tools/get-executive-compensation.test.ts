import { expect, it } from "vitest";
import type { ToolCtx } from "./_helpers.js";
import { getExecutiveCompensationTool } from "./get-executive-compensation.js";

const company = { corp_code: "00000001", corp_name: "시험회사" };
const item = {
  corp_code: "00000001", bsns_year: "2024", reprt_code: "11011", rcept_no: "20250331000123",
  stlm_dt: "2024-12-31", nmpr: "1", mendng_totamt: "0", jan_avrg_mendng_am: "0",
};

function mock(reply: (path: string) => unknown) {
  const calls: Array<{ path: string; query: Record<string, string> }> = [];
  const ctx = {
    resolver: { resolve: () => company },
    client: { getJson: async (path: string, query: Record<string, string>) => {
      calls.push({ path, query });
      return reply(path);
    } },
  } as unknown as ToolCtx;
  const request = (args: object = {}) => getExecutiveCompensationTool.handler({
    corp: "시험회사", year: 2024, sections: ["total"], ...args,
  }, ctx) as Promise<any>;
  return { request, calls };
}

it("빈 선택은 호출 전에 거절하고 같은 섹션은 한 번만 요청하며 0원도 유지한다", async () => {
  const half = { ...item, reprt_code: "11012", stlm_dt: "2024-06-30" };
  const { request, calls } = mock(() => ({ status: "000", list: [half] }));
  await expect(request({ sections: [] })).rejects.toThrow();
  expect(calls).toHaveLength(0);
  const r = await request({ sections: ["total", "total"], report: "half" });
  expect(calls).toEqual([{ path: "hmvAuditAllSttus.json", query: {
    corp_code: "00000001", bsns_year: "2024", reprt_code: "11012",
  } }]);
  expect(r).toMatchObject({ partial: false, sections: [
    { section: "total", status: "000", count: 1, partial: false, items: [half] },
  ] });
  expect(r.sections[0].items[0].mendng_totamt).toBe("0");
});

it("다른 회사·기간과 무효 날짜·손상 행을 걸러 요청한 회사의 보수만 남긴다", async () => {
  const other = { ...item, mendng_totamt: "9,999,999" };
  const r = await mock(() => ({ status: "000", list: [
    { ...other, corp_code: "00000002" }, { ...other, bsns_year: "2023년" },
    { ...other, reprt_code: "11014" }, { ...other, stlm_dt: "2024-02-30" },
    null, {}, ["손상 행"], item,
  ] })).request();
  expect(r).toMatchObject({ partial: true, sections: [
    { partial: true, count: 1, items: [item], warning: expect.any(String) },
  ] });
  expect(JSON.stringify(r)).not.toContain("9,999,999");
});

it("한 섹션의 정정 전후 원행을 버리거나 합산하지 않고 접수번호 혼재를 알린다", async () => {
  const amended = { ...item, rcept_no: "20250401000123", mendng_totamt: "2,000,000" };
  const r = await mock(() => ({ status: "000", list: [item, amended] })).request();
  expect(r).toMatchObject({ partial: true, sections: [
    { count: 2, items: [item, amended], partial: true, warning: expect.stringMatching(/접수/) },
  ] });
});

it("섹션별로는 온전해도 다른 접수번호와 결산일을 섞어 해석하지 않도록 경고한다", async () => {
  const other = { ...item, rcept_no: "20250401000123", stlm_dt: "2024-03-31" };
  const { request, calls } = mock((path) => ({
    status: "000", list: [path === "hmvAuditAllSttus.json" ? item : other],
  }));
  const r = await request({ sections: ["top5", "total", "top5"] });
  expect(calls.map((call) => call.path)).toEqual(["indvdlByPay.json", "hmvAuditAllSttus.json"]);
  expect(r).toMatchObject({ partial: true, sections: [
    { section: "top5", partial: false, items: [other] }, { section: "total", partial: false, items: [item] },
  ] });
  expect(r.warning).toMatch(/접수/);
  expect(r.warning).toMatch(/기준일/);
});

it("여섯 섹션의 정상값·자료 없음·누락·오류를 구분하고 원격 문구를 노출하지 않는다", async () => {
  const { request, calls } = mock((path) => {
    if (path === "hmvAuditAllSttus.json") return { status: "000", list: [item] };
    if (path === "hmvAuditIndvdlBySttus.json") return { status: "013", message: "원격 무자료 본문" };
    if (path === "indvdlByPay.json") return { status: "000" };
    if (path === "unrstExctvMendngSttus.json") return { status: "000", list: "원격 문자열" };
    if (path === "drctrAdtAllMendngSttusGmtsckConfmAmount.json") {
      return { status: "020", message: "원격 오류 본문", list: [item] };
    }
    throw new Error("원격 예외 상세");
  });
  const r = await request({ sections: undefined });
  expect(calls).toHaveLength(6);
  expect(r).toMatchObject({ partial: true, sections: [
    { section: "total", partial: false, count: 1, items: [item] },
    { section: "individual_5eok", status: "013", partial: false, count: 0, items: [] },
    { section: "top5", status: "000", partial: true, count: 0, items: [] },
    { section: "unregistered", status: "000", partial: true, count: 0, items: [] },
    { section: "approval_limit", status: "020", partial: true, count: 0, items: [] },
    { section: "by_type", status: null, partial: true, count: 0, items: [], error: expect.any(String) },
  ] });
  expect(JSON.stringify(r)).not.toContain("원격");
});

it("자료 없음과 데이터가 함께 오거나 응답 상태가 손상되면 미확인으로 처리한다", async () => {
  for (const reply of [{ status: "013", list: [item] }, { status: "오류상세", list: [item] }, null]) {
    const r = await mock(() => reply).request();
    expect(r).toMatchObject({ partial: true, sections: [{ partial: true, count: 0, items: [] }] });
    expect(JSON.stringify(r)).not.toContain("오류상세");
  }
});

it("전부 실패해도 섹션 개수만으로 정상으로 보이지 않는다", async () => {
  const r = await mock(() => { throw new Error("통신 오류 본문"); }).request({ sections: undefined });
  expect(r.sections).toHaveLength(6);
  expect(r.partial).toBe(true);
  for (const section of r.sections) expect(section).toMatchObject({ status: null, partial: true, count: 0, items: [] });
  expect(JSON.stringify(r)).not.toContain("통신 오류 본문");
});
