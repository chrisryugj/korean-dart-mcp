import { expect, it, vi } from "vitest";
import type { ToolCtx } from "./_helpers.js";
import { getCorporateEventTool, pickEventDate } from "./get-corporate-event.js";

// 네이버 2021~2024년 조회의 실제 응답에서 필요한 항목만 남겼다. rcept_dt 는 오지 않는다.
const disposal2024 = { rcept_no: "20240701000614", dp_dd: "2024년 07월 01일" };
const disposal2022 = { rcept_no: "20260323001224", dp_dd: "2022년 04월 01일" }; // 2026년에 정정한 2022년 결정
const merger2023 = { rcept_no: "20230201000001", bddd: "2023년 01월 31일" };

it("rcept_dt 가 없는 응답도 결정일로 날짜를 채우고 최신순으로 합친다", async () => {
  const lists: Record<string, object[]> = {
    "tsstkDpDecsn.json": [disposal2022, disposal2024],
    "cmpMgDecsn.json": [merger2023],
  };
  const ctx = {
    resolver: { resolve: () => ({ corp_code: "00000001", corp_name: "시험회사" }) },
    client: {
      getJson: async (path: string) =>
        lists[path] ? { status: "000", list: lists[path] } : { status: "013", message: "조회된 데이타가 없습니다." },
    },
  } as unknown as ToolCtx;
  const r = (await getCorporateEventTool.handler({ corp: "시험회사", mode: "timeline" }, ctx)) as any;
  expect(r.timeline.map((e: any) => [e.date, e.event_type])).toEqual([
    ["2024-07-01", "treasury_disposal"],
    ["2023-01-31", "company_merger"],
    ["2022-04-01", "treasury_disposal"],
  ]);
  expect(r.timeline.map((e: any) => e.date_source)).toEqual(["dp_dd", "bddd", "dp_dd"]);
});

it.each([
  [{ rcept_no: "20240305000129", aq_dd: "2024년 03월 05일" }, "2024-03-05"],
  [{ rcept_no: "20200526000070", fric_bddd: "2020년 03월 03일" }, "2020-03-03"], // HLB 유무상증자
  [{ rcept_no: "20221129000416", ssl_bgd: "2022년 08월 16일" }, "2022-11-29"], // HLB 유상증자: 결정일 항목이 없다
  [{ bddd: "2023년 02월 29일", aq_dd: "2024년 2월 29일" }, "2024-02-29"],
  [{ bddd: "2024-02.29", rcept_no: "20230229000001" }, ""],
  [{ bddd: "결정20240229", rcept_no: "20240229오류" }, ""],
  [{}, ""],
])("pickEventDate(%j) → %s", (item, date) => {
  expect(pickEventDate(item as Record<string, string>)).toBe(date);
});

const corp_code = "00000001";
const single = { corp: "시험회사", event_type: "company_merger" };
function context(getJson: (path: string, params: Record<string, unknown>) => unknown) {
  return { resolver: { resolve: () => ({ corp_code }) }, client: { getJson } } as unknown as ToolCtx;
}

it("달력 오류와 역순 기간은 호출 전에 거부하고 생략한 시작일은 2015년으로 채운다", async () => {
  const queries: Record<string, unknown>[] = [];
  const ctx = context((_, params) => {
    queries.push(params);
    return { status: "013", message: "모의비밀" };
  });
  for (const args of [{ start: "" }, { end: "20230229" }, { start: "20240301", end: "2024/02/29" }]) {
    await expect(getCorporateEventTool.handler({ ...single, ...args }, ctx)).rejects.toThrow();
  }
  expect(queries).toHaveLength(0);
  const result = await getCorporateEventTool.handler({ ...single, end: "2024.02.29" }, ctx);
  expect(queries).toEqual([{ corp_code, bgn_de: "20150101", end_de: "20240229" }]);
  expect(result).toMatchObject({ mode: "single", period: { start: "20150101", end: "20240229" },
    complete: true, coverage: "no_data", unverified_types: [], failed_types: [], items: [] });
  expect(JSON.stringify(result)).not.toContain("모의비밀");
});

it("기간을 모두 생략하면 2015년부터 오늘(한국 시각)까지 조회한다", async () => {
  // DART 는 둘 중 하나만 빠져도 오류(100)로 답한다. 0.10.8 까지 이 호출은 늘 0건이었다.
  vi.useFakeTimers({ now: new Date("2026-12-26T16:00:00Z") });
  try {
    const queries: Record<string, unknown>[] = [];
    const ctx = context((_, params) => (queries.push(params), { status: "013" }));
    await getCorporateEventTool.handler(single, ctx);
    await getCorporateEventTool.handler({ ...single, start: "2024년 1월 5일" }, ctx);
    expect(queries).toEqual([
      { corp_code, bgn_de: "20150101", end_de: "20261227" }, { corp_code, bgn_de: "20240105", end_de: "20261227" },
    ]);
  } finally {
    vi.useRealTimers();
  }
});

it("단일 조회에서 잘못된 결정일은 접수일과 구분하고 손상 행과 타사는 제외한다", async () => {
  const ctx = context(() => ({ status: "000", list: [
    null, [], {}, { corp_code: "00000002" }, { corp_code, bddd: "2024년 02월 30일", rcept_no: "20240301000001" },
    { corp_code, rcept_no: 123 },
  ] }));
  expect(await getCorporateEventTool.handler(single, ctx)).toMatchObject({
    complete: false, coverage: "partial", unverified_types: [single.event_type], failed_types: [],
    excluded: { invalid_row: 3, other_corp: 1 }, count: 2,
    items: [{ date: "2024-03-01", date_source: "rcept_no" }, { date: "", date_source: null }],
  });
});

it("단일 조회의 오류와 누락된 목록은 무자료로 처리하지 않는다", async () => {
  for (const response of [{ status: "모의비밀" }, { status: "000" }, { status: "000", list: [] }]) {
    const result = await getCorporateEventTool.handler(single, context(() => response));
    expect(result).toMatchObject({
      complete: false, coverage: "failed", failed_types: [single.event_type], items: [],
    });
    expect(JSON.stringify(result)).not.toContain("모의비밀");
  }
});

it("API 제한과 HTTP 오류, 시간 초과를 원격 문구 없이 구분한다", async () => {
  const limited = await getCorporateEventTool.handler(single, context(() => ({
    status: "020", success: false, message: "원격본문",
  })));
  expect(limited).toMatchObject({
    status: "020", coverage: "failed", error: "주요사항보고서 응답 오류 [020] 요청 제한 초과",
  });
  expect(JSON.stringify(limited)).not.toContain("원격본문");
  for (const reason of ["DART cmpMgDecsn.json → HTTP 503", "DART 응답 시간 초과 (15초)"]) {
    const failed = await getCorporateEventTool.handler(single, context(() => { throw new Error(reason); }));
    expect(failed).toMatchObject({
      status: null, coverage: "failed", error: `주요사항보고서 조회 실패 (${reason})`,
    });
  }
});

it("주요사항 상위 법인 불일치와 무자료 응답의 별도 그룹은 실패로 본다", async () => {
  for (const response of [
    { status: "013", corp_code: "00000002" },
    { status: "000", corp_code: "00000002", list: [merger2023] },
    { status: "013", group: [{ list: [merger2023] }] },
  ]) {
    expect(await getCorporateEventTool.handler(single, context(() => response)))
      .toMatchObject({ complete: false, coverage: "failed", count: 0 });
  }
});

it("주요사항 목록의 오류행을 이벤트로 세지 않는다", async () => {
  const ctx = context(() => ({ status: "000", list: [
    { ...merger2023, corp_code }, { ...merger2023, corp_code, status: "020", message: "오류" },
  ] }));
  expect(await getCorporateEventTool.handler(single, ctx))
    .toMatchObject({ count: 1, complete: false, excluded: { invalid_row: 1 } });
});

it("타사와 접수번호가 같은 무기명 이벤트는 순서에 관계없이 제외한다", async () => {
  const rows = [merger2023, { ...merger2023, corp_code: "00000002" }, { ...disposal2024, corp_code }];
  for (const list of [rows, [...rows].reverse()]) {
    const result = await getCorporateEventTool.handler(single, context(() => ({ status: "000", list })));
    expect(result).toMatchObject({ count: 1, complete: false, excluded: { other_corp: 2 },
      items: [{ rcept_no: disposal2024.rcept_no }] });
  }
});

it("타사의 숫자형 접수번호도 같은 번호의 무기명 상세와 대조한다", async () => {
  for (const numeric of [true, false]) {
    const receipt = merger2023.rcept_no;
    const other = { corp_code: "00000002", rcept_no: numeric ? Number(receipt) : receipt };
    const detail = { rcept_no: numeric ? receipt : Number(receipt), amt: "다른 회사" };
    const result = await getCorporateEventTool.handler(single, context(() => ({ status: "000", list: [detail, other] })));
    expect(result).toMatchObject({ count: 0, complete: false, excluded: { other_corp: 2 } });
  }
});

it("법인코드 손상과 타사 접수를 구분하고 같은 법인의 접수가 확인된 무기명 행은 남긴다", async () => {
  const own = { ...merger2023, corp_code };
  const broken = { ...merger2023, corp_code: "잘못된 코드" };
  const detail = { rcept_no: merger2023.rcept_no, amt: "상세" };
  const rows = [broken, detail, own, { ...broken, corp_code: 12345678 }];
  for (const list of [rows, [...rows].reverse()]) {
    const result = await getCorporateEventTool.handler(single, context(() => ({ status: "000", list })));
    expect(result).toMatchObject({
      count: 2, coverage: "partial", unverified_count: 1, excluded: { invalid_row: 2, other_corp: 0 },
      items: expect.arrayContaining([expect.objectContaining(own), expect.objectContaining(detail)]),
    });
  }
  const unresolved = await getCorporateEventTool.handler(single, context(() => ({ status: "000", list: [broken, detail] })));
  expect(unresolved).toMatchObject({ count: 0, excluded: { invalid_row: 2, other_corp: 0 } });
  const mixed = await getCorporateEventTool.handler(single, context(() => ({
    status: "000", list: [...rows, { ...merger2023, corp_code: "00000002" }],
  })));
  expect(mixed).toMatchObject({ count: 1, items: [own], excluded: { invalid_row: 2, other_corp: 2 } });
});

it("통합 조회에서 중복 호출을 막고 실패 유형과 013을 구별하며 정정 전 결정일과 생성 정보를 보존한다", async () => {
  const calls: string[] = [];
  const secret = "https://example.invalid/?crtfc_key=모의비밀";
  const ctx = context((path) => {
    calls.push(path);
    if (path === "tsstkDpDecsn.json") return { status: "000", list: [
      { ...disposal2022, corp_code, message: secret, date: "오류", date_source: "오류", event_type: "오류", event_ko: "오류" },
    ] };
    if (path === "piicDecsn.json") throw new Error(secret);
    if (path === "fricDecsn.json") return { status: "000", list: {} };
    if (path === "cmpMgDecsn.json") return { status: "013", list: [merger2023] };
    if (path === "crDecsn.json") return { status: "020", message: secret };
    return { status: "013" };
  });
  const failed = ["rights_offering", "bonus_issue", "company_merger", "capital_reduction"];
  const event_types = [...failed, "treasury_disposal", "cb_issuance"];
  const result = await getCorporateEventTool.handler({ corp: single.corp, mode: "timeline",
    start: "20260101", end: "20261231", event_types: [...event_types, "treasury_disposal"] }, ctx);
  expect(calls).toHaveLength(event_types.length);
  expect(JSON.stringify(result)).not.toMatch(/https:|모의비밀/);
  expect(result).toMatchObject({
    complete: false, unverified_types: failed, failed_types: failed, event_types, total_events: 1,
    event_type_counts: { treasury_disposal: 1 },
    timeline: [{ date: "2022-04-01", date_source: "dp_dd", event_type: "treasury_disposal", event_ko: "자기주식 처분 결정" }],
  });
});
