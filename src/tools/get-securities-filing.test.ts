import { expect, it, vi } from "vitest";
import type { ToolCtx } from "./_helpers.js";
import { getSecuritiesFilingTool } from "./get-securities-filing.js";

const record = { corp_code: "00000001", corp_name: "시험회사" };
const args = { corp: record.corp_name, filing_type: "equity", begin: "2024-02-29" };
const row = { corp_code: record.corp_code, rcept_no: "20240229000001", amt: "1,000" };
const other = { ...row, corp_code: "00000002", amt: "타사 자료" };

function context(response: unknown) {
  const getJson = vi.fn(async () => {
    if (response instanceof Error) throw response;
    return response;
  });
  return { resolver: { resolve: () => record }, client: { getJson } } as unknown as ToolCtx;
}

const run = (response: unknown) => getSecuritiesFilingTool.handler(args, context(response));

it("정상과 무자료 문구를 고정하고 성공 상태를 벗긴 데이터로만 중복을 비교한다", async () => {
  const meta = { status: "000", success: true, message: "원격본문", error_code: "000" };
  const result = await run({ ...meta, group: { list: { ...row, ...meta } }, list: row });
  expect(result).toMatchObject({ partial: false, message: "정상", total_items: 1 });
  expect(result).toHaveProperty("groups", [{ title: null, count: 1, items: [row] }]);
  const empty = await run({ status: "013", message: "원격본문" });
  expect(empty).toMatchObject({ partial: false, message: "조회된 자료가 없습니다.", total_items: 0 });
  const invalid = await run({ status: "000", list: [meta, { ...row, success: false }] });
  expect(invalid).toMatchObject({ partial: true, excluded: { invalid_row: 2 }, total_items: 0 });
  expect(JSON.stringify([result, empty, invalid])).not.toContain("원격본문");
});

it("그룹 외 목록의 별도 접수는 보존하고 순서만 다른 같은 행은 중복 집계하지 않는다", async () => {
  const second = { ...row, rcept_no: "20240229000002" };
  const mirrored = { amt: row.amt, rcept_no: row.rcept_no, corp_code: row.corp_code };
  expect(await run({ status: "000", group: { list: row }, list: [mirrored, second] }))
    .toMatchObject({ total_items: 2, groups: [{ items: [row] }, { items: [second] }] });
});

it("타사 접수번호의 무기명 상세행과 목록 속 조회 오류를 제외한다", async () => {
  const second = { ...row, rcept_no: "20240229000002" };
  const result = await run({ status: "000", group: [
    { list: [{ rcept_no: other.rcept_no, purpose: "다른 회사의 운영자금" }] },
    { list: [other, second, { status: "020", message: "내부 오류" }] },
  ] });
  expect(result).toMatchObject({ partial: true, total_items: 1, groups: [{ items: [second] }] });
  expect(JSON.stringify(result)).not.toMatch(/다른 회사|내부 오류/);
});

it("그룹 내부의 중복은 보존하고 별도 목록은 대응되는 행 수만 뺀다", async () => {
  const result = await run({ status: "000", group: { list: [row, row] }, list: [row, row, row] });
  expect(result).toMatchObject({ partial: false, total_items: 3, groups: [{ count: 2 }, { count: 1 }] });
});

it("그룹 접수번호를 상속한 원행과 별도 목록의 동일한 상세만 하나씩 짝짓는다", async () => {
  const detail = { amt: 1 };
  const copy = { rcept_no: row.rcept_no, amt: 1 };
  const group = { rcept_no: row.rcept_no, list: detail };
  const result = await run({ status: "000", group, list: copy });
  expect(result).toMatchObject({ partial: false, total_items: 1 });
  expect(result).toHaveProperty("groups", [{ title: null, count: 1, items: [{ amt: 1 }] }]);
  const second = { ...copy, rcept_no: "20240229000002" };
  const extra = { ...copy, amt: 2 };
  const multiple = await run({ status: "000", group, list: [copy, copy, second, extra] });
  expect(multiple).toMatchObject({ partial: false, total_items: 4,
    groups: [{ items: [detail] }, { items: [copy, second, extra] }] });
});

it("그룹에서만 타사임이 드러나도 별도 목록에 남은 같은 접수의 상세 금액은 제외한다", async () => {
  const result = await run({ status: "000", group: [
    { corp_code: other.corp_code, list: { rcept_no: row.rcept_no } },
    { status: "020", list: row },
  ], list: [{ rcept_no: row.rcept_no, amt: "타사 금액" }, { message: "오류" }] });
  expect(result).toMatchObject({ partial: true, total_items: 0, groups: [],
    excluded: { invalid_group: 2, invalid_row: 1, wrong_corp: 1 } });
  expect(JSON.stringify(result)).not.toContain("타사 금액");
});

it("그룹의 접수번호만으로도 타사임이 확인되는 상세 금액을 제외한다", async () => {
  const result = await run({ status: "000", group: { rcept_no: row.rcept_no, list: [{ corp_code: other.corp_code }] },
    list: [{ rcept_no: row.rcept_no, amt: "타사 금액" }] });
  expect(result).toMatchObject({ partial: true, total_items: 0, groups: [], excluded: { wrong_corp: 2 } });
});

it("타사 행과 그룹의 유효한 정수 접수번호로 문자열 상세를 차단하되 조회 법인을 확정하지 않는다", async () => {
  const numeric = { ...other, rcept_no: 20240229000001 };
  const detail = { rcept_no: row.rcept_no, amt: "타사 금액" };
  for (const data of [
    { list: [numeric, detail] },
    { group: { corp_code: other.corp_code, rcept_no: numeric.rcept_no, list: { amt: 1 } }, list: detail },
    { group: { rcept_no: numeric.rcept_no, list: { corp_code: other.corp_code } }, list: detail },
  ]) {
    const result = await run({ status: "000", ...data });
    expect(result).toMatchObject({ partial: true, total_items: 0, groups: [] });
    expect(JSON.stringify(result)).not.toContain("타사 금액");
  }
  const own = { ...row, rcept_no: numeric.rcept_no };
  const broken = { ...row, corp_code: "파손" };
  expect(await run({ status: "000", list: [own, broken, detail] })).toMatchObject({
    partial: true, total_items: 1, groups: [{ items: [own] }], excluded: { invalid_row: 2 },
  });
  const badDay = { ...detail, rcept_no: "20240230000001", amt: "날짜 오류" };
  expect(await run({ status: "000", list: [{ ...other, rcept_no: 20240230000001 }, badDay] }))
    .toMatchObject({ partial: true, total_items: 1, groups: [{ items: [badDay] }], excluded: { wrong_corp: 1 } });
});

it("잘못된 코드가 같은 접수번호의 정상 상세를 가리지 않고 실제 타사 연결은 우선한다", async () => {
  const detail = { rcept_no: row.rcept_no, purpose: "운영자금" };
  const broken = [{ ...row, corp_code: "파손" }, { ...row, corp_code: 12345678 }];
  const groups = [{ list: detail }, { list: broken }];
  for (const group of [groups, [...groups].reverse()]) {
    expect(await run({ status: "000", group, list: row })).toMatchObject({
      partial: true, total_items: 2, groups: [{ items: [detail] }, { items: [row] }],
      excluded: { invalid_row: 2, wrong_corp: 0 },
    });
  }
  const mixed = await run({ status: "000", group: groups, list: [row, other] });
  expect(mixed).toMatchObject({ total_items: 1, groups: [{ items: [row] }],
    excluded: { invalid_row: 2, wrong_corp: 2 } });
  const byGroup = await run({ status: "000", group: { corp_code: record.corp_code, list: detail }, list: broken });
  expect(byGroup).toMatchObject({ total_items: 1, groups: [{ items: [detail] }],
    excluded: { invalid_row: 2, wrong_corp: 0 } });
  for (const rcept_no of ["", null, 20240229000001]) {
    const group = { corp_code: record.corp_code, rcept_no, list: detail };
    expect(await run({ status: "000", group, list: broken })).toMatchObject({
      partial: true, total_items: 0, excluded: { invalid_row: 3, wrong_corp: 0 },
    });
  }
});

it("손상된 그룹이나 행만으로는 별도 목록의 무기명 상세를 조회 법인에 귀속하지 않는다", async () => {
  const detail = { rcept_no: row.rcept_no, purpose: "소속 불명" };
  const broken = { corp_code: "파손", rcept_no: row.rcept_no };
  for (const group of [
    { ...broken, list: { amt: "잘못된 부모의 상세" } },
    { corp_code: null, list: row },
    { list: [broken, { ...row, success: false }] },
  ]) {
    const result = await run({ status: "000", group, list: detail });
    expect(result).toMatchObject({ partial: true, total_items: 0, groups: [], excluded: { wrong_corp: 0 } });
  }
  const confirmed = await run({ status: "000", group: [
    { ...broken, list: { amt: "잘못된 부모의 상세" } }, { list: row },
  ], list: detail });
  expect(confirmed).toMatchObject({ total_items: 2, groups: [{ items: [row] }, { items: [detail] }],
    excluded: { invalid_group: 1, wrong_corp: 0 } });
  const invalidNo = [row, broken, detail].map((item) => ({ ...item, rcept_no: "20240230000001" }));
  expect(await run({ status: "000", list: invalidNo })).toMatchObject({
    total_items: 1, groups: [{ items: [invalidNo[0]] }], excluded: { invalid_row: 2, wrong_corp: 0 },
  });
});

it("접수일이 조회 범위 밖이거나 날짜가 아니면 원행을 남기고 알린다", async () => {
  for (const rcept_no of ["20231231000001", "20240230000001"]) {
    const item = { ...row, rcept_no };
    expect(await run({ status: "000", list: item }))
      .toMatchObject({ partial: true, warning: expect.stringMatching(/접수/), groups: [{ items: [item] }] });
  }
});

it("그룹 접수번호가 없으면 그대로 두고 기간 밖이거나 잘못된 번호면 원행을 보존하고 알린다", async () => {
  const detail = { amt: 1 };
  expect(await run({ status: "000", group: { list: detail } })).toMatchObject({ partial: false, total_items: 1 });
  for (const rcept_no of ["20231231000001", "20240230000001", "", null, 20240229000001]) {
    const result = await run({ status: "000", group: { rcept_no, list: detail } });
    expect(result).toMatchObject({ partial: true, total_items: 1, warning: expect.stringMatching(/접수/) });
    expect(result).toHaveProperty("groups", [{ title: null, count: 1, items: [{ amt: 1 }] }]);
  }
});

it("그룹 번호가 손상되거나 행 번호와 다르면 경고하고 행의 접수번호로만 중복을 비교한다", async () => {
  const detail = { rcept_no: row.rcept_no, amt: 1 };
  const second = { ...detail, rcept_no: "20240229000002" };
  for (const rcept_no of [second.rcept_no, "", null, 20240229000001]) {
    const result = await run({ status: "000", group: { rcept_no, list: detail }, list: [second, detail] });
    expect(result).toMatchObject({ partial: true, total_items: 2, warning: expect.stringMatching(/접수/),
      groups: [{ items: [detail] }, { items: [second] }] });
  }
});

it("유형 하나와 윤일 하루를 조회하고 같은 접수의 여러 행과 정정 행을 원래 순서로 보존한다", async () => {
  const correction = { ...row, rcept_no: "20240229000002", report_nm: "정정" };
  const detail = { rcept_no: row.rcept_no, purpose: "운영자금" };
  const ctx = context({ status: "000", message: "정상", group: [
    { title: "발행조건", list: [row, correction] }, { title: "인수인", list: [] }, { title: "자금사용목적", list: detail },
  ], list: [row] });
  expect(await getSecuritiesFilingTool.handler(args, ctx)).toMatchObject({
    tool: "get_securities_filing", filing_type: "equity", filing_ko: "지분증권", endpoint: "estkRs",
    resolved: record, period: { start: "20240229", end: "20240229" }, status: "000", message: "정상",
    partial: false, group_count: 3, total_items: 3,
    groups: [
      { title: "발행조건", count: 2, items: [row, correction] },
      { title: "인수인", count: 0, items: [] },
      { title: "자금사용목적", count: 1, items: [detail] },
    ],
  });
  expect(ctx.client.getJson).toHaveBeenCalledTimes(1);
  expect(ctx.client.getJson).toHaveBeenCalledWith("estkRs.json", {
    corp_code: record.corp_code, bgn_de: "20240229", end_de: "20240229",
  });
});

it("단일 그룹과 단일 행을 받아들이고 빈 그룹이 별도 목록을 가리지 않는다", async () => {
  for (const data of [{ group: { list: row } }, { list: row }, { group: [{ list: [] }], list: [row] }]) {
    expect(await run({ status: "000", ...data })).toMatchObject({
      partial: false, group_count: 1, total_items: 1, groups: [{ title: null, count: 1, items: [row] }],
    });
  }
});

it("013에 행이 없을 때만 조회된 자료가 없다고 안내한다", async () => {
  for (const data of [{}, { list: [] }, { group: { title: "발행조건", list: [] } }]) {
    expect(await run({ status: "013", ...data })).toMatchObject({
      status: "013", partial: false, total_items: 0, groups: [], note: expect.stringMatching(/자료가 없습니다/),
    });
    const empty = await run({ status: "000", ...data });
    expect(empty).toMatchObject({ partial: true, total_items: 0, warning: expect.stringMatching(/비었/) });
    expect(empty).not.toHaveProperty("note");
  }
});

it("013에 포함된 그룹·단일 목록·손상 행을 반환하거나 무자료로 판정하지 않는다", async () => {
  for (const data of [{ group: { list: row } }, { group: [{ list: [] }], list: other }, { list: [null] }]) {
    const result = await run({ status: "013", message: "자료가 없습니다", ...data });
    expect(result).toMatchObject({ partial: true, groups: [], total_items: 0, warning: expect.stringMatching(/013/) });
    expect(result).not.toHaveProperty("note");
    expect(JSON.stringify(result)).not.toContain("타사 자료");
  }
});

it("손상된 그룹·행과 불일치 법인코드를 제외하고 남은 행만 센다", async () => {
  const result = await run({ status: "000", group: [
    null, {}, { title: [], list: row }, { corp_code: other.corp_code, list: row },
    { title: "유효", list: [null, [], {}, "행", { amt: " ", rcept_no: null }, { corp_code: [record.corp_code] }, other, row] },
  ] });
  expect(result).toMatchObject({
    partial: true, total_items: 1, group_count: 1, groups: [{ title: "유효", count: 1, items: [row] }],
    excluded: { invalid_group: 4, invalid_row: 6, wrong_corp: 1 }, warning: expect.stringMatching(/법인코드/),
  });
  expect(JSON.stringify(result)).not.toContain("타사 자료");
});

it("유효한 그룹이 없으면 별도 목록을 살리되 제외 경고를 유지한다", async () => {
  for (const list of [undefined, row]) {
    const result = await run({ status: "000", group: [false, { list: other }], list });
    expect(result).toMatchObject({ partial: true, total_items: list ? 1 : 0, warning: expect.stringMatching(/제외/) });
    expect(result).not.toHaveProperty("note");
  }
});

it("통신·상태 오류는 원격 본문과 행을 내보내지 않고 실패한다", async () => {
  for (const bad of [null, {}, { status: 0 }, { status: "원격본문" }, new Error("원격본문")]) {
    await expect(run(bad)).rejects.toThrow(/^DART 증권신고서 조회 실패$/);
  }
  await expect(run({ status: "020", message: "원격본문", list: row }))
    .rejects.toThrow(/^DART 증권신고서 조회 실패 \[020\] 요청 제한 초과$/);
  for (const reason of ["DART estkRs.json → HTTP 503", "DART 응답 시간 초과 (15초)"]) {
    await expect(run(new Error(reason))).rejects.toThrow(new Error(`DART 증권신고서 조회 실패 (${reason})`));
  }
  await expect(run({ status: "000", corp_code: other.corp_code, list: row })).rejects.toThrow(/법인코드/);
});

it("2015년 전의 시작일과 구분자를 허용하고 잘못된 날짜·역순·범위 밖 요청은 조회 전에 거부한다", async () => {
  const ctx = context({ status: "013" });
  for (const dates of [
    { begin: "20230229" }, { end: "20240431" }, { end: "" }, { begin: "2024.02/29" },
    { end: "20240228" }, { begin: "20140101", end: "20141231" },
  ]) {
    await expect(getSecuritiesFilingTool.handler({ ...args, ...dates }, ctx)).rejects.toThrow(/시작일|종료일|2015/);
  }
  expect(ctx.client.getJson).not.toHaveBeenCalled();
  expect(await getSecuritiesFilingTool.handler({ ...args, begin: "2015.01.01", end: "2015/01/02" }, ctx))
    .toMatchObject({ period: { start: "20150101", end: "20150102" } });
  expect(await getSecuritiesFilingTool.handler({ ...args, begin: "2010-01-01", end: "2015년 1월 2일" }, ctx))
    .toMatchObject({ period: { start: "20100101", end: "20150102" } });
});
