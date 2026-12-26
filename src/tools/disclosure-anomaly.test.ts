import { describe, expect, it } from "vitest";
import type { ToolCtx } from "./_helpers.js";
import { disclosureAnomalyTool, isNonCleanOpinion } from "./disclosure-anomaly.js";

/** accnutAdtorNmNdAdtOpinion 실제 응답의 모양. 연결과 별도로 같은 기수가 두 번 온다. */
const row = (term: string, adtor: string, adt_opinion = "적정의견", emphs_matter = "-") => ({
  bsns_year: term,
  adtor,
  adt_opinion,
  emphs_matter,
});

async function run(audits: Record<string, object[] | Error>, reports: string[] = [], audit_years?: number[]) {
  const ctx = {
    resolver: { resolve: () => ({ corp_code: "00000001", corp_name: "시험회사" }) },
    client: {
      getJson: async (path: string, q: Record<string, string>) => {
        if (path === "list.json") {
          return reports.length
            ? { status: "000", total_page: 1, list: reports.map((report_nm) => ({ report_nm })) }
            : { status: "013" };
        }
        const list = audits[q.bsns_year];
        if (list instanceof Error) throw list;
        return list ? { status: "000", list } : { status: "013", message: "조회된 데이타가 없습니다." };
      },
    },
  } as unknown as ToolCtx;
  return (await disclosureAnomalyTool.handler(
    { corp: "시험회사", start: "20220101", end: "20241231", audit_years },
    ctx,
  )) as any;
}

describe("disclosure_anomaly 감사인", () => {
  it("DART 가 보내는 adtor·emphs_matter 를 읽어 감사인 교체를 센다", async () => {
    const r = await run({
      2022: [row("제54기 (당기)", "안진회계법인"), row("제53기 (전기)", "안진회계법인")],
      2023: [row("제55기 (당기)", "삼정회계법인", "적정", "계속기업 관련 중요한 불확실성")],
      2024: [row("제56기 (당기)", "삼정회계법인")],
    });
    expect(r.stats).toMatchObject({ auditor_changes: 1, unique_auditors: ["안진회계법인", "삼정회계법인"] });
    expect(r.flags).toMatchObject([{ flag: "auditor_change", points: 10 }]);
    expect(r).toMatchObject({ score: 10, verdict: "clean" }); // 주기적 지정일 수 있어 한 번 바뀐 것만으로는 관찰(15점)에 들지 않는다
    expect(r.audit_timeline.map((a: any) => a.emphasis)).toEqual([null, "계속기업 관련 중요한 불확실성", null]);
  });

  it("감사인 교체에는 주기적 지정으로 바뀐 것일 수 있다는 안내를 붙인다", async () => {
    const r = await run({ 2022: [row("1기", "가")], 2023: [row("2기", "나")] });
    expect(r.flags[0]).toMatchObject({ flag: "auditor_change", note: expect.stringContaining("외부감사법 제11조제2항") });
    expect(r.summary_text).toContain("주기적 지정");
  });

  it("이름 안의 줄바꿈과 공백은 교체로 세지 않는다", async () => {
    const r = await run({ 2022: [row("제75기", "삼일\n회계법인")], 2023: [row("제76기", "삼일 회계법인")] });
    expect(r.stats.auditor_changes).toBe(0);
  });

  it("바꿨다가 되돌아온 감사인도 두 번 교체로 센다", async () => {
    const r = await run({ 2022: [row("1기", "가")], 2023: [row("2기", "나")], 2024: [row("3기", "가")] });
    expect(r.stats.auditor_changes).toBe(2);
    expect(r.flags).toMatchObject([{ flag: "auditor_change", points: 30 }]);
    expect(r.summary_text).toContain("감사인 2회 교체 (가 → 나 → 가)");
  });

  it("연결만 비적정이어도 놓치지 않고, 전기 의견은 올해로 세지 않는다", async () => {
    const r = await run({
      2023: [row("제10기 (당기)", "가"), row("제10기 (당기)", "가", "한정"), row("제9기 (전기)", "가")],
      2024: [row("제11기 (당기)", "가", "적 정", "해 당사항 없음"), row("제10기 (전기)", "가", "한정")],
    });
    expect(r.audit_timeline).toMatchObject([
      { opinion: null },
      { opinion: "한정" },
      { opinion: "적 정", emphasis: null },
    ]);
    expect(r.stats.non_clean_opinions ?? r.flags[0].evidence.length).toBe(1);
  });

  it('값이 "-" 인 해는 감사인으로 보지 않는다', async () => {
    const r = await run({ 2023: [row("제55기", "한영회계법인")], 2024: [{ bsns_year: "-", adtor: "-" }] });
    expect(r.stats).toMatchObject({ auditor_changes: 0, unique_auditors: ["한영회계법인"] });
  });
});

describe("감사정보 당기 선별", () => {
  const current = (items: object[]) => run({ 2024: items }, [], [2024]);

  it("전기가 먼저 와도 당기의 감사인·의견·강조사항만 반영한다", async () => {
    const r = await current([
      row("제9기(전기)", "나", "한정", "전기 사항"),
      row("제10기(당기)", "가", "적정", "당기 사항"),
      row("제9기", "나", "부적정"),
      row("제10기 (전기)", "나", "의견거절"),
    ]);
    expect(r).toMatchObject({
      score: 0, verdict: "clean", audit_incomplete: false, flags: [],
      audit_timeline: [{ auditor: "가", opinion: "적정", emphasis: "당기 사항", message: null }],
    });
  });

  it.each([
    ["제10기(당기)", "제10기 당기"],
    ["제10기 당기", "제 10 기（당 기）"],
    ["제10기 (당기)", "10기"],
    ["제10기", "당기 제10기"],
    ["당기(제10기)", "제10기"],
    ["2024년도", "2024년 당기"],
  ])("연결·별도 표기가 %s, %s인 경우 순서와 무관하게 한정을 한 번 반영한다", async (a, b) => {
    const rows = [row(a, "가", "적정"), row(b, "가", "한정")];
    for (const items of [rows, [...rows].reverse()]) {
      expect(await current(items)).toMatchObject({
        score: 40, verdict: "warning",
        flags: [{ flag: "non_clean_audit_opinion", points: 40, evidence: [{ year: 2024, opinion: "한정" }] }],
      });
    }
  });

  it("명시한 당기를 우선하고 표시가 없으면 가장 큰 기수나 요청 연도를 쓴다", async () => {
    const r = await run({
      2022: [row("제10기", "나", "한정"), row("제9기 당기", "가")],
      2023: [row("제9기", "나", "한정"), row("제10기", "가")],
      2024: [row("2023년", "나", "한정"), row("2024", "가")],
    });
    expect(r).toMatchObject({
      audit_years: [2022, 2023, 2024], score: 0, flags: [],
      audit_timeline: [2022, 2023, 2024].map((year) => ({ year, auditor: "가", opinion: "적정의견" })),
    });
  });

  it("무자료·통신 오류·미확인 의견은 정상으로 요약하지 않고 원인을 구분한다", async () => {
    const r = await run({
      2023: new Error("원격 오류 상세"),
      2024: [row("제10기", "가"), row("제10기 당기", "가", "-")],
    });
    expect(r).toMatchObject({
      score: 0, audit_incomplete: true, audit_timeline: [
        { status: "013", message: "감사정보 없음" },
        { status: null, message: "감사정보 조회 실패" },
        { status: "000", message: "당기 감사의견 미확인" },
      ],
    });
    expect(r.summary_text).not.toMatch(/정상|이상 없음/);
    expect(JSON.stringify(r)).not.toContain("원격 오류 상세");
  });

  const filing = {
    ...row("제10기(당기)", "가"), corp_code: "00000001", reprt_code: "11011", rcept_no: "20250320000001",
  };
  const other = { ...filing, ...row("제10기", "가", "의견거절") };

  it("타사와 반기보고서를 제외한 뒤 같은 접수번호의 연결·별도만 합친다", async () => {
    const unrelated = [
      { ...other, corp_code: "00000002", rcept_no: "20250321000002" },
      { ...other, reprt_code: "11012", rcept_no: "20240814000001" },
    ];
    expect(await current([...unrelated, filing])).toMatchObject({
      score: 0, flags: [], audit_timeline: [{ opinion: "적정의견", message: null }],
    });
    expect(await current([filing, ...unrelated, other])).toMatchObject({
      score: 40, audit_timeline: [{ opinion: "의견거절" }],
    });
    expect(await current(unrelated)).toMatchObject({
      flags: [], audit_timeline: [{ auditor: null, opinion: null, message: "당기 감사정보 미확인" }],
    });
  });

  it.each([
    { items: [filing, { ...other, rcept_no: "20250321000002" }] },
    { items: [filing, { ...other, rcept_no: undefined }] },
    { items: [{ ...other, rcept_no: "오류" }] },
  ])("접수번호가 섞이거나 잘못되면 정정 전후를 추측하지 않는다 (%#)", async ({ items }) => {
    const r = await current(items);
    expect(r).toMatchObject({
      flags: [], audit_timeline: [{ auditor: null, opinion: null, message: expect.stringContaining("접수번호") }],
    });
    expect(r.summary_text).toContain("접수번호");
    expect(r.summary_text).not.toMatch(/정상|이상 없음/);
  });

  it.each([
    ["제9기(전기)", "제8기(전전기)"],
    ["제9기(전기)", "제9기"],
    ["제10기 당기", "제9기(당기)"],
    ["2024년", "제10기"],
    ["2024년(당기)", "제2024기"],
    ["당기", "제10기"],
    ["2023년(당기)", "2024년"],
    ["미확인", "-"],
  ])("당기를 특정할 수 없는 %s, %s는 정상이나 비적정으로 단정하지 않는다", async (a, b) => {
    const r = await current([row(a, "가", "적정"), row(b, "나", "한정")]);
    expect(r).toMatchObject({
      flags: [], audit_timeline: [{ auditor: null, opinion: null, emphasis: null, message: "당기 감사정보 미확인" }],
    });
    expect(r.summary_text).toContain("2024년 당기 감사정보 미확인");
    expect(r.summary_text).not.toMatch(/정상|이상 없음/);
  });

  it("당기가 불분명한 해가 있어도 다른 해의 확인된 비적정 신호는 유지한다", async () => {
    const r = await run({
      2023: [row("당기", "가", "한정")],
      2024: [row("제9기 (전기)", "나", "한정")],
    }, [], [2023, 2024]);
    expect(r).toMatchObject({
      score: 40, verdict: "warning", audit_incomplete: true,
      flags: [{ flag: "non_clean_audit_opinion", evidence: [{ year: 2023 }] }],
    });
    expect(r.summary_text).toContain("2024년 당기 감사정보 미확인");
  });
});

describe("isNonCleanOpinion", () => {
  it.each(["부적정", "부적정의견", "비적정", "한정", "의견거절", "Qualified", "Adverse opinion"])("%s", (o) => {
    expect(isNonCleanOpinion(o)).toBe(true);
  });
  it.each([null, "적정", "적 정", "적정의견", "Unqualified"])("%s 는 적정으로 본다", (o) => {
    expect(isNonCleanOpinion(o)).toBe(false);
  });
});

it("자기주식 처분 결정을 실제 보고서 이름으로 센다", async () => {
  const r = await run({}, [
    "주요사항보고서(자기주식처분결정)",
    "주요사항보고서(유상증자결정)",
    "주요사항보고서(전환사채권발행결정)",
    "자기주식처분결과보고서", // 같은 처분의 결과 보고라 다시 세지 않는다
  ]);
  expect(r.stats.capital_stress_filings).toBe(3);
});

it("완전히 빈 행이 앞뒤에 있어도 확인한 당기 비적정 의견을 보존한다", async () => {
  const blank = row("-", "-", "-");
  const adverse = row("제10기(당기)", "가", "한정");
  for (const rows of [[blank, adverse], [adverse, blank]]) {
    const result = await run({ 2024: rows }, [], [2024]);
    expect(result).toMatchObject({ score: 40, audit_timeline: [{ opinion: "한정" }] });
  }
});

it("감사인 이름이 상충하면 연속 교체로 세지 않고 의견은 별도로 확인한다", async () => {
  const auditors = [row("제10기", "가"), row("제10기", "나", "한정")];
  for (const rows of [auditors, [...auditors].reverse()]) {
    const r = await run({ 2022: [row("제9기", "가")], 2023: rows, 2024: [row("제11기", "다")] });
    expect(r).toMatchObject({ score: 40, audit_incomplete: true, stats: { auditor_changes: 0 } });
    expect(r.audit_timeline[1]).toMatchObject({ auditor: null, opinion: "한정", message: expect.stringContaining("감사인") });
  }
});
