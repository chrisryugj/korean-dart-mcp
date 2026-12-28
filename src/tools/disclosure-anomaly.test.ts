import { describe, expect, it, vi } from "vitest";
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

  it.each([
    ["2024년(제21기)", "2023년(제20기)"],
    ["2024년도 (제21기)", "2023년도 (제20기)"],
    ["제 18기(2024년)", "제 17기(2023년)"],
    ["제7기 (2024)", "제6기 (2023)"],
    ["FY2024 (당기)", "FY2023 (전기)"],
    ["제07기 (당기)", "제06기 (전기)"],
    ["제7(당)기", "제6(전)기"],
    ["제27(당) 기", "제26(전) 기"],
    ["제4(당기)", "제3(전기)"],
    ["제46기(당분기)", "제45기(전기)"],
    ["제22기 (당분기말)", "제21기 (전기)"],
    ["제56기(당기) (2024.1.1~2024.12.31)", "제55기(전기) (2023.1.1~2023.12.31)"],
    ["제××기 (당기)", "제23기 (전기)"],
    ["제02기 (당기)", "제01기 (설립일)"],
    ["제32기(당기)", "제31기(당기)"],
    ["제20기(당기", "제19기(전기)"],
    ["제69기 당기)", "제68기(전기)"],
    ["제24기(당기말)", "제23기(전기)"],
    ["제1기(당기)", "제1기(설립시점)"],
    ["제39기(2024년) 연간 제39기(2024년) 3분기", "제38기(2023년) 연간 제38기(2023년) 3분기"],
    ["제30기 연간", "제29기 연간"],
    ["제17기(당기) 제17기(당반기)", "제16기(전기) 제16기(전반기)"],
    ["제62기 연간 제62기 3분기 제62기 반기", "제61기 연간 제61기 3분기 제61기 반기"],
    ["2024년", "2024년 상반기"],
  ])("실제 응답의 표기 %s 를 당기로, %s 를 지난 기로 읽는다", async (now, before) => {
    for (const items of [[row(now, "가"), row(before, "나", "한정")], [row(before, "나", "한정"), row(now, "가")]]) {
      expect(await current(items)).toMatchObject({
        score: 0, audit_incomplete: false, audit_timeline: [{ auditor: "가", opinion: "적정의견", message: null }],
      });
    }
  });

  it("같은 기수가 당기와 전기에 모두 나오면 두 회사의 표가 섞인 것이라 고르지 않는다", async () => {
    const r = await current([row("제4기(당기)", "가"), row("제5기(당기)", "나"), row("제3기(전기)", "가"), row("제4기(전기)", "가")]);
    expect(r).toMatchObject({ audit_incomplete: true, audit_timeline: [{ auditor: null, message: "당기 감사정보 미확인" }] });
  });

  it("연결재무제표가 없는 회사의 빈 당기 행은 의견이 빠진 것으로 보지 않는다", async () => {
    for (const none of ["-", "해당사항 없음"]) {
      const r = await current([row("제20기 (당기)", "가"), row("제20기 (당기)", none, "", none), row("제19기 (전기)", "나")]);
      expect(r).toMatchObject({ audit_incomplete: false, audit_timeline: [{ auditor: "가", opinion: "적정의견", message: null }] });
    }
    // 당기가 모두 비었으면 지난 기의 감사인으로 채우지 않는다
    const empty = await current([row("제20기 (당기)", "-", "-"), row("제19기", "나")]);
    expect(empty).toMatchObject({ audit_incomplete: true, audit_timeline: [{ auditor: null, message: "당기 감사정보 미확인" }] });
  });

  it("적정을 다르게 적은 의견도 읽고, 뜻을 알 수 없는 의견은 원문을 함께 알린다", async () => {
    for (const opinion of ["적정(공정)", "적정 (감사의견)", "적정(별도, 연결)", "별도 : 적정 연결 : 적정",
      "별도재무제표 :적정 연결재무제표 :적정", "적정 예외사항 없음 예외사항 없음"]) {
      expect(await current([row("제10기(당기)", "가", opinion)])).toMatchObject({ audit_incomplete: false, audit_timeline: [{ opinion }] });
    }
    expect(await current([row("제10기(당기)", "가", "별도 : 적정 연결 : 한정")])).toMatchObject({ score: 40 });
    expect(await current([row("제10기(당기)", "가", "감사받지 않은 재무제표")])).toMatchObject({
      audit_incomplete: true, audit_timeline: [{ opinion: null, message: "당기 감사의견 미확인: 감사받지 않은 재무제표" }],
    });
  });

  it("강조사항이 없다는 여러 표기는 강조사항으로 싣지 않는다", async () => {
    for (const none of ["특이사항 없음", "해당없음", "해당사항 없음.", "- 해당사항 없음", '"해당사항 없음"', "강조사항 없음"]) {
      expect((await current([row("제10기(당기)", "가", "적정", none)])).audit_timeline[0].emphasis).toBeNull();
    }
    expect((await current([row("제10기(당기)", "가", "적정", "계속기업 불확실성")])).audit_timeline[0].emphasis).toBe("계속기업 불확실성");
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

it.each([[41, 41, false], [101, 100, true]])("공시 %i쪽 가운데 %i쪽을 읽고 잘렸는지 알린다", async (total, read, truncated) => {
  const asked: number[] = [];
  const ctx = {
    resolver: { resolve: () => ({ corp_code: "00000001", corp_name: "시험회사" }) },
    client: { getJson: async (path: string, q: { page_no: number }) => {
      if (path !== "list.json") return { status: "013" };
      asked.push(q.page_no);
      // 정정공시는 가장 오래된 쪽에만 있다.
      return { status: "000", total_page: total, list: [{ report_nm: q.page_no === 41 ? "[기재정정]사업보고서" : "분기보고서" }] };
    } },
  } as unknown as ToolCtx;
  const r = (await disclosureAnomalyTool.handler({ corp: "시험회사", end: "20241231" }, ctx)) as any;
  expect(asked).toEqual(Array.from({ length: read }, (_, i) => i + 1));
  expect(r.stats).toMatchObject({ disclosures_total: read, amendments: 1, disclosures_truncated: truncated });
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

it("되풀이해 적거나 오타가 난 감사인 이름은 같은 감사인으로 본다", async () => {
  const r = await run({
    2023: [row("제38기(당기)", "삼일회계법인 삼일회계법인 삼일회계법인")],
    2024: [row("제39기(당기)", "삼일회계법인"), row("제39기(당기)", "삼일회게법인")],
  });
  expect(r.stats).toMatchObject({ auditor_changes: 0, unique_auditors: ["삼일회계법인"] });
});

it("감사인 이름이 상충한 해는 미확인으로 두고, 앞뒤 해의 감사인이 다르면 교체 한 번으로 집계한다", async () => {
  const auditors = [row("제10기", "가"), row("제10기", "나", "한정")];
  for (const rows of [auditors, [...auditors].reverse()]) {
    const r = await run({ 2022: [row("제9기", "가")], 2023: rows, 2024: [row("제11기", "다")] });
    expect(r).toMatchObject({ score: 50, audit_incomplete: true, stats: { auditor_changes: 1 } });
    expect(r.summary_text).toContain("가 → 미확인 → 다");
    expect(r.audit_timeline[1]).toMatchObject({ auditor: null, opinion: "한정", message: expect.stringContaining("감사인") });
  }
});

describe("감사인 비교 연도", () => {
  const audits = {
    2022: [row("제1기", "가")], 2023: [row("제2기", "가")], 2024: [row("제3기", "나")], 2025: [row("제4기", "나")],
  };
  const at = async (now: string, list: Record<string, object[]>, args: object = {}) => {
    vi.useFakeTimers({ now: new Date(now), toFake: ["Date"] });
    const asked: number[] = [];
    try {
      const ctx = {
        resolver: { resolve: () => ({ corp_code: "00000001", corp_name: "시험회사" }) },
        client: { getJson: async (path: string, q: Record<string, string>) => {
          if (path === "list.json") return { status: "013" };
          asked.push(Number(q.bsns_year));
          return list[q.bsns_year] ? { status: "000", list: list[q.bsns_year] } : { status: "013" };
        } },
      } as unknown as ToolCtx;
      const r = (await disclosureAnomalyTool.handler({ corp: "시험회사", ...args }, ctx)) as any;
      return { years: r.audit_years, changes: r.stats.auditor_changes, incomplete: r.audit_incomplete, asked };
    } finally {
      vi.useRealTimers();
    }
  };

  it("올해 사업보고서가 아직 없으면 재작년의 감사인 교체까지 본다", async () => {
    expect(await at("2026-12-28T03:00:00Z", audits)).toEqual({
      years: [2023, 2024, 2025], changes: 1, incomplete: false, asked: [2024, 2025, 2026, 2023],
    });
  });

  it("3월까지는 작년 사업보고서도 아직 없을 수 있다", async () => {
    expect(await at("2027-01-15T03:00:00Z", audits)).toMatchObject({ years: [2023, 2024, 2025], changes: 1 });
    expect(await at("2026-03-20T03:00:00Z", audits)).toMatchObject({ years: [2023, 2024, 2025], changes: 1 });
  });

  it("나왔어야 할 작년 보고서가 없으면 앞 해로 메우지 않고 알린다", async () => {
    const { 2025: _, ...late } = audits;
    expect(await at("2026-12-28T03:00:00Z", late)).toMatchObject({ years: [2023, 2024, 2025], incomplete: true });
  });

  it("지정한 연도와 지난 기간은 그대로 조회한다", async () => {
    expect((await at("2026-12-28T03:00:00Z", audits, { audit_years: [2026, 2025] })).years).toEqual([2025, 2026]);
    expect((await at("2026-12-28T03:00:00Z", {}, { end: "20231231" })).years).toEqual([2021, 2022, 2023]);
    expect((await at("2026-12-28T03:00:00Z", audits, { end: "20301231" })).asked).toEqual([2024, 2025, 2026, 2023]);
  });
});
