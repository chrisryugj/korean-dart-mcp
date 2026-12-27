import { afterEach, expect, it, vi } from "vitest";
import type { ToolCtx } from "./_helpers.js";
import { disclosureAnomalyTool } from "./disclosure-anomaly.js";

afterEach(() => vi.useRealTimers());

function setup() {
  const getJson = vi.fn(async (_path: string, _params: Record<string, unknown>) => ({ status: "013" }));
  const ctx = {
    resolver: { resolve: () => ({ corp_code: "00000001", corp_name: "시험회사" }) },
    client: { getJson },
  } as unknown as ToolCtx;
  return {
    getJson,
    run: (args: object) => disclosureAnomalyTool.handler({ corp: "시험회사", ...args }, ctx),
  };
}

it.each([
  [{ end: "2020-02-29" }, "20170228", "20200229"],
  [{ end: "2021.03.01" }, "20180301", "20210301"],
  [{ start: "2024년 02월 29일", end: "20240229" }, "20240229", "20240229"],
  [{}, "20240101", "20270101"],
  [{ start: "2024. 1. 5.", end: "2024. 12. 31." }, "20240105", "20241231"],
  [{ start: "2024-1-5", end: "2024 12 31" }, "20240105", "20241231"],
])("종료일을 기준으로 계산한 기간과 실제 공시 요청이 같다 (%j)", async (args, start, end) => {
  vi.useFakeTimers({ now: new Date("2026-12-31T15:01:00Z"), toFake: ["Date"] });
  const t = setup();
  expect(await t.run(args)).toMatchObject({ period: { start, end } });
  expect(t.getJson.mock.calls[0]).toMatchObject(["list.json", { bgn_de: start, end_de: end }]);
});

it.each([
  { start: "20230229" }, { end: "20240431" }, { start: "" }, { end: " " },
  { start: "20240301", end: "20240229" }, { start: "2024-01.05" }, { start: "2024. 2. 30." },
])("불가능하거나 거꾸로 된 기간은 요청 전에 거부한다 (%j)", async (args) => {
  const t = setup();
  await expect(t.run(args)).rejects.toThrow(/날짜|시작일/);
  expect(t.getJson).not.toHaveBeenCalled();
});
