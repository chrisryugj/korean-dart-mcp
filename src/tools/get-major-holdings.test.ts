import { expect, it, vi } from "vitest";
import type { ToolCtx } from "./_helpers.js";
import { getMajorHoldingsTool } from "./get-major-holdings.js";

it("두 종류의 지분공시 모두 접수일 표기가 섞여도 기간 내 최신 한 건을 원문대로 남긴다", async () => {
  const ctx = {
    resolver: { resolve: () => ({ corp_code: "00000001", corp_name: "시험회사" }) },
    client: {
      getJson: async (path: string) => ({
        status: "000",
        list: ["20250310", "2025-03-11", "20250312", "-"].map((rcept_dt) => ({ rcept_dt, repror: path })),
      }),
    },
  } as unknown as ToolCtx;
  const result = await getMajorHoldingsTool.handler(
    { corp: "시험회사", start: "2025-03-10", end: "20250311", limit: 1 },
    ctx,
  );
  expect(result).toMatchObject({
    results: ["majorstock", "elestock"].map((kind) => ({
      kind,
      status: "000",
      total_count: 4,
      filtered_count: 2,
      count: 1,
      truncated: true,
      items: [{ rcept_dt: "2025-03-11", repror: `${kind}.json` }],
    })),
  });
});

const corp = "시험회사";
const corpCode = "00000001";
const day = "20240229";
const kinds = ["majorstock", "elestock"];
const period = { corp, start: "2024.02.29", end: "2024/02/29" };

function context(response: (path: string) => unknown) {
  return {
    resolver: { resolve: () => ({ corp_code: corpCode, corp_name: corp }) },
    client: { getJson: async (path: string) => response(path) },
  } as unknown as ToolCtx;
}

it("윤일의 두 경계를 포함하고 두 종류 모두 타사와 손상 행은 한도 적용 전에 분리한다", async () => {
  const filing = { corp_code: corpCode, rcept_dt: "2024-02-29", rcept_no: "20240229000100", stkrt: "1.00" };
  const ctx = context(() => ({
    status: "000",
    list: [
      null, [], { ...filing, corp_code: "00000002", rcept_no: "20240229000999" },
      { ...filing, corp_code: null }, { rcept_dt: "20230229" }, { rcept_dt: "20240230" },
      { rcept_dt: "20240228" }, { rcept_dt: "20240301" }, filing,
    ],
  }));
  expect(await getMajorHoldingsTool.handler({ ...period, limit: 1 }, ctx)).toMatchObject({
    period: { start: day, end: day },
    partial: true,
    results: kinds.map((kind) => ({
      kind, status: "000", coverage: "partial", total_count: 9, filtered_count: 1, count: 1,
      excluded: { invalid_row: 3, other_corp: 1, invalid_date: 2 }, truncated: false, items: [filing],
    })),
  });
});

it("같은 날은 접수번호 역순으로 정렬하고 정정·원본·번호 없는 행을 모두 보존한다", async () => {
  const original = { rcept_dt: day, rcept_no: "20240229000001", report_tp: "일반" };
  const corrected = { rcept_dt: "2024.02.29", rcept_no: "20240229000011", report_tp: "정정" };
  const unknown = { rcept_dt: "2024/02/29", report_tp: "기타" };
  const ctx = context(() => ({ status: "000", list: [unknown, original, corrected] }));
  for (const limit of [1, 3]) {
    expect(await getMajorHoldingsTool.handler({ ...period, limit }, ctx)).toMatchObject({
      partial: false,
      results: kinds.map((kind) => ({
        kind, coverage: "complete", total_count: 3, filtered_count: 3, count: limit,
        truncated: limit < 3, items: [corrected, original, unknown].slice(0, limit),
      })),
    });
  }
});

it("종료일만 지정하면 윤일의 3년 전 말일부터 지정한 종류만 한 번 조회한다", async () => {
  const calls: string[] = [];
  const ctx = context((path) => {
    calls.push(path);
    return { status: "000", list: [{ rcept_dt: "20210227" }, { rcept_dt: "20210228" }, { rcept_dt: day }] };
  });
  expect(await getMajorHoldingsTool.handler({ corp, end: day, include: ["elestock"] }, ctx)).toMatchObject({
    period: { start: "20210228", end: day },
    limit: 200,
    partial: false,
    results: [{ kind: "elestock", count: 2, items: [{ rcept_dt: day }, { rcept_dt: "20210228" }] }],
  });
  expect(calls).toEqual(["elestock.json"]);
});

it("없는 날짜와 역전된 기간은 두 요청 모두 시작하기 전에 거부한다", async () => {
  let calls = 0;
  const ctx = context(() => { calls++; return { status: "000", list: [] }; });
  for (const args of [{ start: "20230229" }, { end: "2024-02-30" }, { start: "20240301", end: day }]) {
    await expect(getMajorHoldingsTool.handler({ corp, ...args }, ctx)).rejects.toThrow();
  }
  expect(calls).toBe(0);
});

it("조회 결과 없음과 빈 목록은 무자료로, 유효 기간 밖의 행도 제외 오류 없이 집계한다", async () => {
  for (const list of [[], [{ rcept_dt: "20240228" }]]) {
    const ctx = context((path) => path === "majorstock.json"
      ? { status: "013", message: "조회 결과 없음" }
      : { status: "000", list });
    expect(await getMajorHoldingsTool.handler(period, ctx)).toMatchObject({
      partial: false,
      results: [
        { kind: "majorstock", status: "013", coverage: "no_data", count: 0, items: [] },
        { kind: "elestock", status: "000", coverage: "no_data", total_count: list.length, count: 0, items: [] },
      ],
    });
  }
});

it("반환할 행이 없어도 형식·법인 오류로 누락된 경우를 무자료와 구별한다", async () => {
  const ctx = context(() => ({ status: "000", list: [null, { rcept_dt: day, corp_code: "00000002" }] }));
  expect(await getMajorHoldingsTool.handler(period, ctx)).toMatchObject({
    partial: true,
    results: kinds.map((kind) => ({
      kind, coverage: "partial", total_count: 2, filtered_count: 0, count: 0, truncated: false, items: [],
    })),
  });
});

it("목록 결손, 상태 오류, 통신 실패를 종류별로 구분하고 다른 종류의 정상 응답을 보존한다", async () => {
  const filing = { rcept_dt: day };
  for (const failure of [{ status: "000" }, { status: "000", list: {} }, { status: "020" }, new Error("시간 초과")]) {
    const ctx = context((path) => {
      if (path === "elestock.json") return { status: "000", list: [filing] };
      if (failure instanceof Error) throw failure;
      return failure;
    });
    expect(await getMajorHoldingsTool.handler(period, ctx)).toMatchObject({
      partial: true,
      results: [
        { kind: "majorstock", coverage: "failed", count: 0, truncated: false, items: [] },
        { kind: "elestock", coverage: "complete", count: 1, items: [filing] },
      ],
    });
  }
});

it("같은 종류를 중복 호출하지 않고 오류 메시지 원문과 모순된 빈 결과를 내보내지 않는다", async () => {
  const calls: string[] = [];
  const ctx = context((path) => {
    calls.push(path);
    if (path === "majorstock.json") throw new Error("모의원격정보");
    return { status: "013", message: "모의원격정보", list: [{ rcept_dt: day }] };
  });
  const result = await getMajorHoldingsTool.handler({ ...period, include: [...kinds, ...kinds] }, ctx);
  expect(calls).toHaveLength(2);
  expect(JSON.stringify(result)).not.toContain("모의원격정보");
  expect(result).toMatchObject({ partial: true, results: [
    { coverage: "failed" }, { status: "013", coverage: "failed", count: 0 },
  ] });
});

it("접수번호 누락 수는 제한 전에 세고 같은 접수번호의 여러 보고자를 보존한다", async () => {
  const unidentified = { rcept_dt: day };
  const a = { rcept_dt: day, rcept_no: "20240229000001", repror: "가" };
  const b = { ...a, repror: "나" };
  const ctx = context(() => ({ status: "000", list: [unidentified, a, b] }));
  expect(await getMajorHoldingsTool.handler({ ...period, limit: 2, include: ["elestock"] }, ctx))
    .toMatchObject({ results: [{ missing_receipt_count: 1, items: [a, b], truncated: true }] });
});

it("한국 시각으로 날짜가 바뀌면 종료일과 기본 시작일도 함께 바뀐다", async () => {
  const ctx = context(() => ({ status: "013" }));
  vi.useFakeTimers();
  try {
    vi.setSystemTime(new Date("2025-12-31T14:59:59Z"));
    expect(await getMajorHoldingsTool.handler({ corp }, ctx))
      .toMatchObject({ period: { start: "20221231", end: "20251231" } });
    vi.setSystemTime(new Date("2025-12-31T15:00:00Z"));
    expect(await getMajorHoldingsTool.handler({ corp }, ctx))
      .toMatchObject({ period: { start: "20230101", end: "20260101" } });
  } finally {
    vi.useRealTimers();
  }
});
