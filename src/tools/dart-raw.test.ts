import { afterEach, expect, it, vi } from "vitest";
import { DartClient } from "../lib/dart-client.js";
import { dartRawTool } from "./dart-raw.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

function mockRaw() {
  const urls: URL[] = [];
  const response = { status: "000", list: [{ corp_code: "00126380" }] };
  vi.stubGlobal("fetch", async (url: string) => {
    urls.push(new URL(url));
    return new Response(JSON.stringify(response));
  });
  const ctx = { client: new DartClient({ apiKey: "test" }) } as Parameters<typeof dartRawTool.handler>[1];
  const call = (params: Record<string, string>, operation = "list") =>
    dartRawTool.handler({ operation, params }, ctx);
  return { call, urls, response };
}

it.each(["", "   ", "\t "])("list에 명시한 빈 corp_code %j는 요청 전에 거부한다", async (corp_code) => {
  const { call, urls } = mockRaw();
  await expect(call({ corp_code, bgn_de: "20260101" })).rejects.toThrow(/corp_code/);
  expect(urls).toHaveLength(0);
});

it("list에서 회사 조건을 생략하면 날짜만으로 조회할 수 있다", async () => {
  const { call, urls, response } = mockRaw();
  expect(await call({ bgn_de: "20260101" })).toMatchObject({ response });
  expect(urls).toHaveLength(1);
  expect(urls[0]!.searchParams.has("corp_code")).toBe(false);
  expect(urls[0]!.searchParams.get("bgn_de")).toBe("20260101");
});

it.each(["bgn_de", "end_de", "pblntf_ty", "pblntf_detail_ty", "corp_cls", "last_reprt_at"])(
  "list에서 비어 있는 %s 조건을 동의 없이 생략하지 않는다",
  async (field) => {
    const { call, urls } = mockRaw();
    await expect(call({ bgn_de: "20260101", [field]: "" })).rejects.toThrow(field);
    expect(urls).toHaveLength(0);
  },
);

it("조건이 아닌 형식과 다른 작업의 빈 선택 인자는 기존대로 넘긴다", async () => {
  const { call, urls } = mockRaw();
  await call({ bgn_de: "20260101", page_no: "", sort: "" });
  await call({ corp_code: "00126380", sj_div: "" }, "fnlttSinglAcnt");
  expect(urls).toHaveLength(2);
  expect(urls[0]!.searchParams.has("page_no")).toBe(false);
  expect(urls[1]!.searchParams.has("sj_div")).toBe(false);
});

it.each([
  ["list", "00126380"],
  ["fnlttMultiAcnt", "00126380,00164779"],
])("%s의 회사 코드는 원문 그대로 보낸다", async (operation, corp_code) => {
  const { call, urls, response } = mockRaw();
  expect(await call({ corp_code }, operation)).toMatchObject({ response });
  expect(urls).toHaveLength(1);
  expect(urls[0]!.searchParams.get("corp_code")).toBe(corp_code);
});
