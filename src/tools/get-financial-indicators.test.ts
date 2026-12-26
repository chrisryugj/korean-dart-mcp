import { expect, it } from "vitest";
import type { ToolCtx } from "./_helpers.js";
import { getFinancialIndicatorsTool } from "./get-financial-indicators.js";

const a = "00000001";
const b = "00000002";
const row = {
  corp_code: a, bsns_year: "2024", reprt_code: "11011", idx_cl_code: "M210000",
  idx_code: "M211000", idx_nm: "자기자본이익률", idx_val: "12.5", stlm_dt: "2024-12-31",
};

function mock(replies: Record<string, unknown>) {
  const calls: Array<{ path: string; query: Record<string, string> }> = [];
  const ctx = {
    resolver: { resolve: (corp_code: string) => ({ corp_code, corp_name: corp_code }) },
    client: { getJson: async (path: string, query: Record<string, string>) => {
      calls.push({ path, query });
      const reply = replies[query.idx_cl_code];
      if (reply instanceof Error) throw reply;
      return reply;
    } },
  } as unknown as ToolCtx;
  const request = (args: object = {}) => getFinancialIndicatorsTool.handler({
    corps: [a], bsns_year: "2024", category: "profitability", ...args,
  }, ctx) as Promise<any>;
  return { request, calls };
}

function run(list: unknown, args: object = {}) {
  return mock({ M210000: { status: "000", list } }).request(args);
}

it("단일사 단건 응답에서 숫자 0과 윤일을 살린다", async () => {
  const { request, calls } = mock({ M210000: { status: "000", list: {
    ...row, reprt_code: "11013", stlm_dt: "20240229", idx_val: 0,
  } } });
  const r = await request({ reprt: "q1" });
  expect(calls).toEqual([{ path: "fnlttSinglIndx.json", query: {
    corp_code: a, bsns_year: "2024", reprt_code: "11013", idx_cl_code: "M210000",
  } }]);
  expect(r).toMatchObject({
    incomplete: false, indicator_rows: 1, data_points: 1, warnings: [],
    statuses: [{ status: "000", count: 1, outcome: "ok" }],
    pivot: [{ idx_code: "M211000", stlm_dt: "2024-02-29", stlm_dt_by_corp: { [a]: "2024-02-29" }, values: { [a]: "0" } }],
  });
});

it("다중사에서 명시된 회사·연도·보고서·분류가 다르거나 귀속이 불명인 값은 집계 전에 제외한다", async () => {
  const other = { ...row, idx_val: "999" };
  const { request, calls } = mock({ M210000: { status: "000", list: [
    row, { ...other, corp_code: "00000003" }, { ...other, corp_code: undefined },
    { ...other, bsns_year: "2023" }, { ...other, reprt_code: "11014" },
    { ...other, idx_cl_code: "M220000" }, { ...other, corp_code: {} },
  ] } });
  const r = await request({ corps: [a, b] });
  expect(calls).toEqual([{ path: "fnlttCmpnyIndx.json", query: {
    corp_code: "00000001,00000002", bsns_year: "2024", reprt_code: "11011", idx_cl_code: "M210000",
  } }]);
  expect(r).toMatchObject({
    incomplete: true, data_points: 1, indicator_rows: 1,
    statuses: [{ outcome: "partial", excluded_count: 6, missing_corp_codes: [b], missing_cell_count: 1 }],
  });
  expect(r.pivot[0].values).toEqual({ [a]: "12.5" });
  expect(r.markdown).not.toContain("999");
});

it("단일사에서만 생략된 회사 코드를 보완하고 다른 회사의 값은 끼워 넣지 않는다", async () => {
  const sparse = { idx_nm: "영업이익률", idx_val: "-1.12" };
  const r = await run([sparse, { ...row, corp_code: b }, { ...row, corp_code: false }]);
  expect(r).toMatchObject({
    incomplete: true, data_points: 1, statuses: [{ unverified_count: 1, excluded_count: 2 }],
    pivot: [{ idx_nm: "영업이익률", stlm_dt: null, stlm_dt_by_corp: { [a]: null }, values: { [a]: "-1.12" } }],
  });
  expect(r.warnings.join(" ")).toContain("누락");
  expect(r.markdown).toContain("결산일 미확인");
  expect((await run([sparse], { corps: [a, b] })).data_points).toBe(0);
});

it("보고서 정보가 생략돼도 귀속이 분명한 값은 남기고 결산일을 다른 회사에서 빌리지 않는다", async () => {
  const r = await run([row, { corp_code: b, idx_code: "M211000", idx_val: "0.00" }], { corps: [a, b] });
  expect(r).toMatchObject({
    incomplete: true, data_points: 2, statuses: [{ unverified_count: 1, missing_corp_codes: [] }],
    pivot: [{ stlm_dt: null, stlm_dt_by_corp: { [a]: "2024-12-31", [b]: null }, values: { [a]: "12.5", [b]: "0.00" } }],
  });
  expect(r.markdown).not.toContain("(null)");
  expect(r.markdown).toContain("0.00 (결산일 미확인)");
});

it("결산일이 다른 두 회사의 값은 각자의 기준일로 표시하고 공통값을 비운다", async () => {
  const second = { ...row, corp_code: b, idx_val: "-2", stlm_dt: "2024-09-30" };
  const r = await run([row, second], { corps: [a, b] });
  expect(r.pivot[0]).toMatchObject({ stlm_dt: null, stlm_dt_by_corp: { [a]: "2024-12-31", [b]: "2024-09-30" } });
  expect(r.warnings.join(" ")).toContain("결산일이 달라");
  expect(r.markdown).toContain("-2 (2024-09-30)");
  const same = await run([row, { ...second, stlm_dt: "20241231" }], { corps: [a, b] });
  expect(same.pivot[0].stlm_dt).toBe("2024-12-31");
  expect(same.incomplete).toBe(false);
});

it("식별할 수 없는 지표와 무효 날짜·숫자가 아닌 값을 제외한다", async () => {
  const r = await run([null, {}, { ...row, idx_code: "", idx_nm: "" },
    { ...row, stlm_dt: "2024-02-30" }, { ...row, stlm_dt: "2024-12-31T00:00:00Z" },
    ...["NaN", "1,2", false].map((idx_val) => ({ ...row, idx_val })),
  ]);
  expect(r).toMatchObject({
    incomplete: true, data_points: 0, indicator_rows: 0, pivot: [],
    statuses: [{ outcome: "unusable", excluded_count: 8, missing_corp_codes: [a] }],
  });
});

it("DART 가 값 없이 보낸 지표는 빈칸으로 남기고 조회가 불완전하다고 하지 않는다", async () => {
  // 삼성전자 2024 수익성지표 15행 가운데 4행은 idx_val 자체가 없다
  const { idx_val, ...bare } = { ...row, idx_code: "M211100", idx_nm: "세전계속사업이익률" };
  for (const blank of [bare, { ...bare, idx_val: null }, { ...bare, idx_val: " " }, { ...bare, idx_val: "-" }]) {
    const r = await run([row, blank]);
    expect(r).toMatchObject({
      incomplete: false, warnings: [], data_points: 1, indicator_rows: 2,
      statuses: [{ outcome: "ok", excluded_count: 0, no_value_count: 1, missing_cell_count: 0 }],
    });
    expect(r.pivot[1]).toMatchObject({ idx_nm: "세전계속사업이익률", stlm_dt: "2024-12-31", values: { [a]: null } });
    expect(r.markdown).toContain("| 세전계속사업이익률 | - |");
  }
  // 활동성지표처럼 한 분류가 통째로 비는 회사도 있다
  expect(await run([bare])).toMatchObject({ incomplete: false, warnings: [], statuses: [{ outcome: "no_value", excluded_count: 0 }] });
  // 뒤에 값이 오면 그 값을 쓴다
  expect((await run([{ ...bare }, { ...bare, idx_val: "3" }])).pivot[0].values).toEqual({ [a]: "3" });
});

it("두 회사 모두 연결 기준이면 한 회사의 지표값이 비어도 기준과 결산일을 보존한다", async () => {
  const r = await run([
    { ...row, fs_div: "CFS" }, { ...row, corp_code: b, idx_val: null, fs_div: " cfs " },
  ], { corps: [a, b] });
  expect(r).toMatchObject({
    incomplete: false, warnings: [], data_points: 1,
    statuses: [{ outcome: "ok", no_value_count: 1, missing_cell_count: 0, missing_corp_codes: [b] }],
    pivot: [{ values: { [a]: row.idx_val, [b]: null }, fs_div_by_corp: { [a]: "CFS", [b]: "CFS" },
      stlm_dt: row.stlm_dt, stlm_dt_by_corp: { [a]: row.stlm_dt, [b]: row.stlm_dt } }],
  });
});

it("빈칸의 중복 정보가 충돌하면 순서와 무관하게 미확인으로 남기고 실제 값이 있으면 우선한다", async () => {
  const first = { ...row, fs_div: "CFS" };
  const blank = { ...first, corp_code: b, idx_val: "-" };
  const other = { ...blank, fs_div: "OFS", stlm_dt: "2024-09-30" };
  const valid = { ...first, corp_code: b, idx_val: "0" };
  for (const order of [[blank, other, other], [other, other, blank]]) {
    const r = await run([first, ...order], { corps: [a, b] });
    expect(r).toMatchObject({ incomplete: true, data_points: 1,
      statuses: [{ outcome: "partial", no_value_count: 1, conflict_count: 0 }],
      pivot: [{ values: { [a]: row.idx_val, [b]: null }, stlm_dt: null, stlm_dt_by_corp: { [b]: null } }],
    });
    expect(r.pivot[0].fs_div_by_corp).toEqual({ [a]: "CFS" });
    expect(r.warnings.join(" ")).toContain("재무제표 기준");
    for (const rows of [[valid, ...order], [...order, valid]]) {
      expect(await run([first, ...rows], { corps: [a, b] })).toMatchObject({
        incomplete: false, warnings: [], data_points: 2, statuses: [{ outcome: "ok", no_value_count: 0 }],
        pivot: [{ values: { [b]: "0" }, fs_div_by_corp: { [b]: "CFS" }, stlm_dt: row.stlm_dt }],
      });
    }
  }
});

it("같은 셀의 동등한 표기는 한 번만 세고 다른 회사의 누락은 지표별로 센다", async () => {
  const second = { ...row, corp_code: b, idx_val: "0" };
  const r = await run([
    row, { ...row, idx_val: "+12.500" }, second, { ...second, idx_val: "-0.00" },
    { ...row, idx_code: "M212000", idx_nm: "영업이익률", idx_val: "1,234.00" },
  ], { corps: [a, b] });
  expect(r).toMatchObject({
    incomplete: true, indicator_rows: 2, data_points: 3,
    statuses: [{ count: 3, raw_count: 5, conflict_count: 0, missing_cell_count: 1, missing_corp_codes: [] }],
  });
  expect(r.pivot[1].values).toEqual({ [a]: "1,234.00" });
});

it("상충한 값이나 날짜는 순서를 바꿔도 되살리지 않고 다른 회사의 값은 지킨다", async () => {
  const large = { ...row, idx_val: "9007199254740992" };
  for (const rows of [
    [large, { ...large, idx_val: "9007199254740993" }, large],
    [row, { ...row, stlm_dt: null }, { ...row, stlm_dt: "2024-06-30" }, row],
  ]) {
    for (const order of [rows, [...rows].reverse()]) {
      const r = await run([...order, { ...row, corp_code: b }], { corps: [a, b] });
      expect(r).toMatchObject({ data_points: 1, incomplete: true, statuses: [{ conflict_count: 1, missing_corp_codes: [a] }] });
      expect(r.pivot[0].values).toEqual({ [b]: "12.5" });
    }
  }
  expect((await run([row, { ...row, idx_nm: "부채비율" }])).data_points).toBe(0);
});

it("한 분류가 실패해도 나머지 값은 분류별로 보존하고 오류 원문은 노출하지 않는다", async () => {
  const { request, calls } = mock({
    M210000: { status: "000", list: [row] },
    M220000: { status: "000", list: [{ ...row, idx_cl_code: "M220000", idx_nm: "부채비율", idx_val: "8" }] },
    M230000: new Error("외부 오류 원문"),
    M240000: { status: "020", list: [row], message: "원격 응답 본문" },
  });
  const r = await request({ category: "all" });
  expect(calls.map((c) => c.query.idx_cl_code).sort()).toEqual(["M210000", "M220000", "M230000", "M240000"]);
  expect(r).toMatchObject({
    incomplete: true, data_points: 2, indicator_rows: 2,
    statuses: [{ outcome: "ok" }, { outcome: "ok" }, { outcome: "request_error" }, { outcome: "api_error", status: "020" }],
    pivot: [{ category: "profitability", values: { [a]: "12.5" } }, { category: "stability", values: { [a]: "8" } }],
  });
  expect(JSON.stringify(r)).not.toMatch(/외부 오류 원문|원격 응답 본문/);
});

it("013 자료 없음과 비어 있거나 형식이 잘못된 000 응답을 구별한다", async () => {
  const { request } = mock({
    M210000: { status: "013", list: [] }, M220000: { status: "000", list: [] },
    M230000: { status: "000" }, M240000: { status: "000", list: "응답 오류" },
  });
  const r = await request({ category: "all" });
  expect(r).toMatchObject({
    data_points: 0, incomplete: true, pivot: [],
    statuses: [{ outcome: "no_data", status: "013" }, { outcome: "empty" },
      { outcome: "invalid_response" }, { outcome: "invalid_response" }],
  });
  expect(r.note).toBeTruthy();
  expect(r.markdown).not.toContain("응답 오류");
});

it("자료 없음 코드와 실제 목록이 충돌하면 자료 부재를 단정하지 않는다", async () => {
  const r = await mock({ M210000: { status: "013", list: [row] } }).request();
  expect(r).toMatchObject({ incomplete: true, data_points: 0, pivot: [],
    statuses: [{ status: "013", outcome: "invalid_response" }] });
  expect(r.note).not.toContain("조회된 지표 없음");
});

it("같은 회사가 반복되면 한 번만 요청하고 표의 열도 중복하지 않는다", async () => {
  const { request, calls } = mock({ M210000: { status: "000", list: [row] } });
  const r = await request({ corps: [a, a] });
  expect(r.companies).toHaveLength(1);
  expect(calls).toMatchObject([{ path: "fnlttSinglIndx.json", query: { corp_code: a } }]);
});

it("같은 회사의 지표별 결산일이 다르면 두 값과 각각의 날짜를 보존하고 완전 판정을 보류한다", async () => {
  const other = { ...row, idx_code: "M212000", idx_nm: "영업이익률", idx_val: "20", stlm_dt: "20230930" };
  for (const rows of [[row, other], [other, row]]) {
    const r = await run(rows);
    expect(r).toMatchObject({
      incomplete: true, data_points: 2, statuses: [{ outcome: "partial", conflict_count: 0 }],
      conflicting_stlm_dates_by_corp: { [a]: ["2023-09-30", "2024-12-31"] },
    });
    expect(r.markdown).toContain("12.5 (2024-12-31)");
    expect(r.markdown).toContain("20 (2023-09-30)");
    expect(r.warnings.join(" ")).toContain(a);
  }
  const same = await run([row, { ...other, stlm_dt: "20241231" }]);
  expect(same).toMatchObject({ incomplete: false, data_points: 2, warnings: [] });
});

it("네 분류를 합칠 때도 회사별로 결산일을 대조하고 상충한 회사만 구분한다", async () => {
  const replies = Object.fromEntries(["M210000", "M220000", "M230000", "M240000"].map((code, i) => {
    const item = { ...row, idx_cl_code: code, idx_code: code + "1" };
    return [code, { status: "000", list: [
      { ...item, stlm_dt: i === 2 ? "2024.06.30" : row.stlm_dt }, { ...item, corp_code: b },
    ] }];
  }));
  const r = await mock(replies).request({ corps: [a, b], category: "all" });
  expect(r).toMatchObject({ incomplete: true, data_points: 8 });
  expect(r.conflicting_stlm_dates_by_corp).toEqual({ [a]: ["2024-06-30", "2024-12-31"] });
  expect(r.statuses.map((s: any) => s.outcome)).toEqual(["partial", "partial", "partial", "partial"]);
  expect(r.pivot[2].stlm_dt_by_corp).toEqual({ [a]: "2024-06-30", [b]: "2024-12-31" });
  expect(r.markdown).toContain("12.5 (2024-06-30)");
});

it("이미 정밀도를 잃을 수 있는 숫자형 정수는 버리고 큰 정수 문자열과 정상 소수는 남긴다", async () => {
  const list = JSON.parse("[9007199254740993,-9007199254740993]");
  const r = await run([...list.map((idx_val: number) => ({ ...row, idx_val })),
    { ...row, idx_val: "9007199254740993" }, { ...row, corp_code: b, idx_val: 1.25 },
  ], { corps: [a, b] });
  expect(r).toMatchObject({ incomplete: true, data_points: 2,
    statuses: [{ excluded_count: 2, conflict_count: 0 }],
    pivot: [{ values: { [a]: "9007199254740993", [b]: "1.25" } }],
  });
  expect((await run([{ ...row, idx_val: Number.MAX_SAFE_INTEGER }])).incomplete).toBe(false);
});

it.each([["fs_div", "CFS", "OFS"], ["currency", "KRW", "USD"]])(
  "같은 지표의 %s가 명시적으로 다르면 중간에 누락이 있어도 해당 회사의 칸만 제외한다",
  async (key, first, second) => {
    const rows = [{ ...row, [key]: first }, row, { ...row, [key]: second }];
    for (const order of [rows, [...rows].reverse(), [row, rows[0], rows[2]]]) {
      const r = await run([...order, row, { ...row, corp_code: b }], { corps: [a, b] });
      expect(r).toMatchObject({ incomplete: true, data_points: 1,
        statuses: [{ outcome: "partial", conflict_count: 1, missing_corp_codes: [a] }] });
      expect(r.pivot[0].values).toEqual({ [b]: row.idx_val });
    }
    expect(await run([row, { ...row, [key]: first }, { ...row, [key]: " " + first.toLowerCase() + " " }]))
      .toMatchObject({ incomplete: false, data_points: 1, warnings: [] });
  },
);

it("회사의 재무제표 기준이 다르거나 한쪽에만 있으면 값을 보존하고 비교에 주의를 준다", async () => {
  for (const other of ["OFS", undefined]) {
    const x = { ...row, fs_div: "CFS" };
    const y = { ...row, corp_code: b, fs_div: other };
    for (const list of [[x, y], [y, x]]) {
      const r = await run(list, { corps: [a, b] });
      expect(r).toMatchObject({ incomplete: true, statuses: [{ outcome: "partial" }], data_points: 2 });
      expect(r.pivot[0].fs_div_by_corp).toEqual(other ? { [a]: "CFS", [b]: other } : { [a]: "CFS" });
      expect(r.markdown).toContain(other ?? "기준 미확인");
      expect(r.warnings.join(" ")).toContain("재무제표 기준");
    }
  }
  const same = await run([{ ...row, fs_div: "CFS" }, { ...row, corp_code: b, fs_div: "cfs" }], { corps: [a, b] });
  expect(same).toMatchObject({ incomplete: false, data_points: 2, warnings: [] });
});

it("이름이 같아도 표에서 회사 코드와 지표 코드를 구별한다", async () => {
  const ctx = {
    resolver: { resolve: (corp_code: string) => ({ corp_code, corp_name: "동명" }) },
    client: { getJson: async () => ({ status: "000", list: [a, b].flatMap((corp_code) =>
      [row.idx_code, "M212000"].map((idx_code) => ({ ...row, corp_code, idx_code }))) }) },
  } as unknown as ToolCtx;
  const r = await getFinancialIndicatorsTool.handler({
    corps: [a, b], bsns_year: "2024", category: "profitability",
  }, ctx) as any;
  expect(r).toMatchObject({ incomplete: false, data_points: 4 });
  for (const code of [a, b, row.idx_code, "M212000"]) expect(r.markdown).toContain("(" + code + ")");
});

it("중복 지표의 명칭 충돌이 다른 회사의 정상값을 가리지 않는다", async () => {
  const invalid = { ...row, idx_nm: "영업이익률" };
  const good = { ...row, corp_code: b };
  for (const rows of [[row, invalid, good], [good, invalid, row], [invalid, good, row]]) {
    const r = await run(rows, { corps: [a, b] });
    expect(r).toMatchObject({ data_points: 1, incomplete: true, statuses: [{ conflict_count: 1 }] });
    expect(r.pivot[0].values).toEqual({ [b]: "12.5" });
    expect(r.pivot[0].idx_nm).toBe(row.idx_nm);
  }
  const conflict = await run([invalid, good], { corps: [a, b] });
  expect(conflict).toMatchObject({ data_points: 0, statuses: [{ conflict_count: 2 }] });
});
