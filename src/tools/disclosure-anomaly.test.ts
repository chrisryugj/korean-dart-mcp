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

async function run(audits: Record<string, object[]>, reports: string[] = []) {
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
        return list ? { status: "000", list } : { status: "013", message: "조회된 데이타가 없습니다." };
      },
    },
  } as unknown as ToolCtx;
  return (await disclosureAnomalyTool.handler(
    { corp: "시험회사", start: "20220101", end: "20241231" },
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
