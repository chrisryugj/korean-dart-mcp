import { expect, it } from "vitest";
import type { ToolCtx } from "./_helpers.js";
import { getFinancialsTool } from "./get-financials.js";

function run(divs: string[], args: object = {}) {
  const ctx = {
    resolver: { resolve: () => ({ corp_code: "00000001", corp_name: "시험회사" }) },
    client: { getJson: async () => ({ status: "000", list: divs.map((sj_div) => ({ sj_div, account_nm: sj_div })) }) },
  } as unknown as ToolCtx;
  return getFinancialsTool.handler({ corps: ["시험회사"], year: 2024, scope: "full", ...args }, ctx) as Promise<any>;
}

it("손익을 포괄손익계산서 하나로 낸 회사도 기본 조회에 손익이 나온다", async () => {
  // 카카오 2024: BS 65, CIS 28, CF 41, SCE 97 (IS 없음)
  const r = await run(["BS", "CIS", "CF", "SCE"]);
  expect(r.sj_div_filter).toEqual(["BS", "CIS"]);
  expect(r.items.map((i: any) => i.sj_div)).toEqual(["BS", "CIS"]);
});

it("손익계산서가 따로 있으면 기본값은 그대로다", async () => {
  expect((await run(["BS", "IS", "CIS", "CF"])).items.map((i: any) => i.sj_div)).toEqual(["BS", "IS"]);
});

it("지정한 필터는 바꾸지 않는다", async () => {
  expect((await run(["BS", "CIS", "CF"], { sj_div: ["CF"] })).sj_div_filter).toEqual(["CF"]);
});

const company = "00000001";
const second = "00000002";
const quarter = { corp_code: company, bsns_year: "2024", reprt_code: "11014" };
const fullArgs = { scope: "full", report: "q3" };

function mockQuery(raw: unknown) {
  const calls: Array<{ path: string; query: Record<string, string> }> = [];
  const ctx = {
    resolver: { resolve: (corp_code: string) => ({ corp_code, corp_name: "시험회사" }) },
    client: { getJson: async (path: string, query: Record<string, string>) => {
      calls.push({ path, query });
      return raw;
    } },
  } as unknown as ToolCtx;
  const request = (args: object = {}) => getFinancialsTool.handler({
    corps: [company], year: 2024, report: "q3", ...args,
  }, ctx) as Promise<any>;
  return { request, calls };
}

it("다른 회사·연도·분기·별도 손익 행을 먼저 걸러 연결 CIS의 기본 선택을 지킨다", async () => {
  const cis = { ...quarter, sj_div: "CIS", account_nm: "당기순이익" };
  const bs = { sj_div: "BS", account_nm: "자산총계" };
  const other = { ...quarter, sj_div: "IS", fs_div: "CFS" };
  const { request, calls } = mockQuery({ status: "000", list: [
    { ...other, corp_code: second }, { ...other, bsns_year: "2023" },
    { ...other, reprt_code: "11011" }, { ...other, fs_div: "OFS" },
    { ...other, corp_code: second, bsns_year: "2023", fs_div: "OFS" },
    bs, cis, { ...quarter, sj_div: "CF" },
  ] });
  const r = await request(fullArgs);
  expect(calls).toEqual([{ path: "fnlttSinglAcntAll.json", query: { ...quarter, fs_div: "CFS" } }]);
  expect(r).toMatchObject({
    mode: "full", year: 2024, report: "q3", resolved: [{ corp_code: company }],
    fs: "consolidated", total_count: 8, count: 2, excluded_count: 5,
    missing_corp_codes: [], sj_div_filter: ["BS", "CIS"], items: [bs, cis],
  });
  expect(r.warnings.join(" ")).toMatch(/5건/);
  for (const key of ["corp_code", "bsns_year", "reprt_code", "fs_div"]) {
    expect(r.warnings.join(" ")).toContain(key);
  }
});

it("별도 영업현금흐름·자본변동의 통화·누적·비교 값과 자본 항목별 원행을 그대로 둔다", async () => {
  const cf = {
    ...quarter, sj_div: "CF", fs_div: "OFS", account_nm: "영업활동현금흐름", currency: "USD",
    thstrm_amount: "0", thstrm_add_amount: "9,007,199,254,740,993", frmtrm_q_amount: "-12",
    frmtrm_add_amount: "1,200", frmtrm_amount: "-", bfefrmtrm_amount: "70",
  };
  const sce = {
    ...quarter, sj_div: "SCE", account_nm: "당기순이익", currency: "KRW",
    account_detail: "자본|이익잉여금", thstrm_amount: "45", frmtrm_amount: "30",
  };
  const other = { ...sce, account_detail: "자본|비지배지분", thstrm_amount: "10" };
  const { request, calls } = mockQuery({ status: "000", list: [
    { ...cf, fs_div: "CFS" }, cf, { ...sce, reprt_code: "11012" }, sce, other,
  ] });
  const r = await request({ ...fullArgs, fs: "separate", sj_div: ["CF", "SCE"] });
  expect(calls).toEqual([{ path: "fnlttSinglAcntAll.json", query: { ...quarter, fs_div: "OFS" } }]);
  expect(r).toMatchObject({ count: 3, excluded_count: 2, missing_corp_codes: [], sj_div_filter: ["CF", "SCE"] });
  expect(r.items).toEqual([cf, sce, other]);
});

it("단일사 주요계정은 요청 회사·연도·분기만 대조하고 연결·별도와 식별값 생략 행을 보존한다", async () => {
  const account = { ...quarter, sj_div: "IS", account_nm: "매출액", fs_div: "CFS", currency: "KRW" };
  const single = { ...account, fs_div: "OFS", currency: "USD" };
  const sparse = { account_nm: "자본총계", thstrm_amount: "0" };
  const { request, calls } = mockQuery({ status: "000", list: [
    account, single, sparse, { ...account, corp_code: second },
    { ...account, bsns_year: "2022" }, { ...account, reprt_code: "11013" },
  ] });
  const r = await request({ fs: "separate" });
  expect(calls).toEqual([{ path: "fnlttSinglAcnt.json", query: quarter }]);
  expect(r).toMatchObject({
    mode: "summary_single", year: 2024, report: "q3", resolved: [{ corp_code: company }],
    excluded_count: 3, count: 3, missing_corp_codes: [], unattributed_count: 0,
  });
  expect(r.items).toEqual([account, single, sparse]);
});

it("다중사에서 다른 회사와 보고서를 제외하고 코드 생략 행을 누락 회사의 자료로 배정하지 않는다", async () => {
  const account = { ...quarter, sj_div: "BS", account_nm: "자산총계", thstrm_amount: "120" };
  const anonymous = { account_nm: "자산총계", thstrm_amount: "9" };
  const { request, calls } = mockQuery({ status: "000", list: [
    { ...account, corp_code: "00000003" }, { ...account, corp_code: second, reprt_code: "11013" },
    { ...account, corp_code: second, bsns_year: "2023" }, account, anonymous,
  ] });
  const r = await request({ corps: [company, second] });
  expect(calls).toEqual([{ path: "fnlttMultiAcnt.json", query: { ...quarter, corp_code: company + "," + second } }]);
  expect(r).toMatchObject({
    mode: "summary_multi", year: 2024, report: "q3", resolved: [{ corp_code: company }, { corp_code: second }],
    excluded_count: 3, missing_corp_codes: [second], unattributed_count: 1, count: 2,
  });
  expect(r.items).toEqual([account, anonymous]);
  expect(r.warnings.join(" ")).toContain(second);
});

it("해당 회사의 빈 응답과 다른 기간으로 모두 제외된 결과, 표 선택으로 빈 결과를 구별한다", async () => {
  const empty = await mockQuery({ status: "000", list: [] }).request({ corps: [company, second] });
  expect(empty).toMatchObject({ total_count: 0, excluded_count: 0, count: 0, missing_corp_codes: [company, second] });
  expect(empty.warnings.length).toBeGreaterThan(0);
  const row = { ...quarter, sj_div: "CF" };
  const stale = await mockQuery({ status: "000", list: [{ ...row, bsns_year: "2023" }] }).request(fullArgs);
  expect(stale).toMatchObject({ total_count: 1, excluded_count: 1, count: 0, missing_corp_codes: [company] });
  const filtered = await mockQuery({ status: "000", list: [row] }).request({ ...fullArgs, sj_div: ["SCE"] });
  expect(filtered).toMatchObject({ total_count: 1, excluded_count: 0, count: 0, missing_corp_codes: [] });
  expect(filtered.warnings.join(" ")).toContain("선택한 재무제표");
});

it("선택한 두 표 중 하나만 오면 나머지 표를 경고하고 반환한 행은 유지한다", async () => {
  const cf = { sj_div: "CF", account_nm: "영업활동현금흐름", thstrm_amount: "500" };
  const { request } = mockQuery({ status: "000", list: [cf] });
  const r = await request({ ...fullArgs, sj_div: ["CF", "SCE"] });
  expect(r.items).toEqual([cf]);
  expect(r.warnings.join(" ")).toContain("SCE");
});

it.each([
  { raw: null }, { raw: {} }, { raw: { status: "000", list: "잘못된 목록" } },
  { raw: { status: "000", list: [null] } }, { raw: { status: "000", list: [{}] } },
  { raw: { status: "000", list: [{ sj_div: "IS", bsns_year: {} }] } },
])("응답 구조가 잘못되면 무자료 대신 형식 오류를 알린다 ($#)", async ({ raw }) => {
  await expect(mockQuery(raw).request()).rejects.toThrow(/형식 오류/);
});

it.each([{}, { corps: [company, second] }, fullArgs])("자료 없음도 기존 DART 오류 코드와 메시지를 유지한다 ($#)", async (args) => {
  const { request } = mockQuery({ status: "013", message: "조회된 데이터가 없습니다." });
  await expect(request(args)).rejects.toThrow("DART 응답 오류 [013]: 조회된 데이터가 없습니다.");
});

it("DART 요청 한도 오류는 상태 코드를 유지해 실패로 반환한다", async () => {
  await expect(mockQuery({ status: "020", message: "요청 한도" }).request(fullArgs)).rejects.toThrow(/020.*요청 한도/);
});

it("연결 판정은 명칭과 코드가 서로 모순되거나 별도를 가리키면 기본 손익 선택에서 뺀다", async () => {
  const bs = { ...quarter, sj_div: "BS", fs_nm: "연결 재무제표" };
  const cis = { ...quarter, sj_div: "CIS", fs_div: "CFS" };
  const wrong = { ...quarter, sj_div: "IS", fs_nm: "개별재무제표" };
  const r = await mockQuery({ status: "000", list: [
    bs, cis, wrong, { ...wrong, fs_div: "CFS" }, { ...wrong, fs_nm: "별도 재무제표" },
  ] }).request(fullArgs);
  expect(r).toMatchObject({ excluded_count: 3, items: [bs, cis], sj_div_filter: ["BS", "CIS"] });
  expect(r.warnings.join(" ")).toContain("fs_nm");
  const sep = await mockQuery({ status: "000", list: [bs, wrong, { ...wrong, fs_div: "CFS" }] })
    .request({ ...fullArgs, fs: "separate" });
  expect(sep.items).toEqual([wrong]);
});

it("분기 매출의 누적 금액과 비교 기간 충돌을 서로 다른 필드로 알리고 두 원행을 지킨다", async () => {
  const a = { ...quarter, sj_div: "IS", account_id: "ifrs-full_Revenue", account_nm: "매출액", currency: "KRW",
    thstrm_nm: "제 5 기 3분기", thstrm_amount: "100", thstrm_add_amount: "9,007,199,254,740,993",
    frmtrm_q_nm: "제 4 기 3분기", frmtrm_q_amount: "99", frmtrm_add_amount: "291" };
  const b = { ...a, thstrm_add_amount: "9007199254740992", frmtrm_q_nm: "제 4 기 반기", frmtrm_add_amount: "292" };
  const r = await mockQuery({ status: "000", list: [a, b] }).request(fullArgs);
  expect(r.items).toEqual([a, b]);
  expect(r.conflict_count).toBe(1);
  expect(r.conflict_fields).toEqual(["frmtrm_add_amount", "frmtrm_q_nm", "thstrm_add_amount"]);
  expect(r.warnings.join(" ")).toContain("누적");
});

it("통화와 접수번호가 섞인 행, 전기와 전전기 금액 충돌을 보존하며 경고한다", async () => {
  const a = { ...quarter, sj_div: "BS", fs_div: "OFS", account_nm: "자산총계", currency: "KRW",
    rcept_no: "20241101000001", frmtrm_amount: "45", bfefrmtrm_amount: "30" };
  const b = { ...a, rcept_no: "20241102000001", currency: "USD", frmtrm_amount: "40", bfefrmtrm_amount: "20" };
  const r = await mockQuery({ status: "000", list: [a, b] }).request();
  expect(r.items).toEqual([a, b]);
  expect(r.conflict_fields).toEqual(["bfefrmtrm_amount", "currency", "frmtrm_amount", "rcept_no"]);
  expect(r.warnings.join(" ")).toMatch(/통화/);
});

it("회사·기준·세부 자본·계정·표가 다른 행이나 값 표기 차이를 충돌로 세지 않는다", async () => {
  const a = { ...quarter, sj_div: "SCE", fs_div: "OFS", account_nm: "당기순이익", account_detail: "자본|이익잉여금",
    currency: "KRW", thstrm_amount: "9,007,199,254,740,993", frmtrm_amount: "-0.00" };
  const b = { ...a, thstrm_amount: "10", currency: "USD" };
  const list = [a, { ...a, thstrm_amount: "9007199254740993.00", frmtrm_amount: "0" },
    { ...b, fs_div: "CFS" }, { ...b, account_detail: "자본|비지배지분" }, { ...b, sj_div: "IS" },
    { ...b, account_nm: "기초자본" }, { ...b, corp_code: second }, { ...b, corp_code: undefined }];
  const r = await mockQuery({ status: "000", list }).request({ corps: [company, second] });
  expect(r.items).toEqual(list);
  expect(r.conflict_count).toBe(0);
  expect(r.conflict_fields).toEqual([]);
});

it("같은 회사의 한 보고서에서 서로 다른 표가 다른 접수번호를 가리키면 알린다", async () => {
  const a = { ...quarter, sj_div: "BS", account_nm: "자산총계", rcept_no: "20241101000001" };
  const b = { ...quarter, sj_div: "IS", account_nm: "매출액", rcept_no: "20241102000001" };
  const r = await mockQuery({ status: "000", list: [a, b] }).request(fullArgs);
  expect(r.items).toEqual([a, b]);
  expect(r.warnings.join(" ")).toContain("접수번호");
});

it("정밀도가 손실되는 JSON 금액은 정확한 정수 원문으로 간주하지 않는다", async () => {
  const unsafe = { ...quarter, sj_div: "IS", account_nm: "매출액", thstrm_add_amount: 2 ** 53 };
  await expect(mockQuery({ status: "000", list: [unsafe] }).request(fullArgs)).rejects.toThrow(/정밀도/);
});

it("표준계정코드가 없는 같은 이름의 계정은 순서가 다르면 충돌로 보지 않는다", async () => {
  // 현대자동차 연결 재무상태표에는 "금융업채권"이 유동(ord 9)과 비유동(ord 21)에 한 번씩 있다
  const loan = { ...quarter, sj_div: "BS", account_id: "-표준계정코드 미사용-", account_nm: "금융업채권" };
  const rows = [{ ...loan, ord: "9", thstrm_amount: "514" }, { ...loan, ord: "21", thstrm_amount: "764" }];
  expect(await mockQuery({ status: "000", list: rows }).request(fullArgs)).toMatchObject({ conflict_count: 0, warnings: [] });
  rows[1].ord = "9";
  expect(await mockQuery({ status: "000", list: rows }).request(fullArgs)).toMatchObject({ conflict_count: 1 });
});
