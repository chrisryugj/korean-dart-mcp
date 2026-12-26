import { describe, expect, it, vi } from "vitest";
import { safeUnzipToMemory } from "../utils/safe-zip.js";
import {
  buildStatements,
  buildStatementsFull,
  classifyRole,
  renderMarkdown,
  parseInstance,
  parseXbrlZip,
  parseCalculationLinkbase,
  type CalcRelation,
  type XbrlContext,
  type XbrlData,
} from "./xbrl-parser.js";

const role = (code: string) => `http://dart.fss.or.kr/role/ifrs/dart_2024-06-30_role-${code}`;

describe("classifyRole", () => {
  // 2024 사업보고서의 presentation linkbase 에서 옮긴 코드다.
  it.each([
    ["D210000", "BS", "consolidated"], // 삼성전자
    ["D310005", "IS", "separate"],
    ["DX320000", "IS", "consolidated"], // 신한지주
    ["DB220000", "BS", "consolidated"], // 기업은행
    ["D520000", "CF", "consolidated"], // 삼성전자: 영업활동 현금흐름이 여기 있다
    ["DS520005", "CF", "separate"], // 미래에셋증권
    ["DI610000", "SE", "consolidated"], // 삼성생명: 자본변동표
    ["DI320000", "IS", "consolidated"], // 삼성생명
    ["D431410", "CI", "consolidated"], // SK하이닉스
    ["D431415", "CI", "separate"],
    ["D432420", "CI", "consolidated"], // 한미약품
  ])("%s 는 %s, %s", (code, statementType, fs_div) => {
    expect(classifyRole(role(code))).toMatchObject({ statementType, fs_div });
  });

  it("주석 표는 재무제표로 읽지 않는다", () => {
    expect(classifyRole(role("D801500")).statementType).toBeNull();
  });
});

function data(
  roles: Array<{ code: string; tags: string[]; calc?: Array<[string, string]> }>,
  values: Record<string, number>,
): XbrlData {
  const contextRef = "CFY2024dFY_ifrs-full_ConsolidatedAndSeparateFinancialStatementsAxis_ifrs-full_ConsolidatedMember";
  return {
    facts: Object.entries(values).map(([tag, value]) => ({ tag, contextRef, value: String(value) })),
    contexts: new Map([
      [
        contextRef,
        {
          id: contextRef,
          consolidated: true,
          dimensionCount: 1,
          periodType: "duration",
          endDate: "2024-12-31",
          periodBucket: "current",
          pointType: "duration",
        },
      ],
    ]),
    labels: new Map(),
    entityId: null,
    taxonomy: {
      presentations: roles.map(({ code, tags }) => ({
        info: classifyRole(role(code)),
        nodes: tags.map((tag, order) => ({ tag, depth: 0, order, parent: null })),
      })),
      calculations: roles.map(({ code, calc = [] }) => ({
        info: classifyRole(role(code)),
        relations: calc.map(([parent, child], order): CalcRelation => ({ parent, child, weight: 1, order })),
      })),
    },
  };
}
const build = (d: XbrlData) =>
  buildStatementsFull(d, { fs_div: "consolidated", sections: ["BS", "IS", "CF"] });

describe("재무제표의 기간과 금액", () => {
  const revenue = "ifrs-full:Revenue";
  const cost = "ifrs-full:CostOfSales";
  const assets = "ifrs-full:Assets";
  const cumulative: XbrlContext = {
    id: "누적", consolidated: true, dimensionCount: 1, periodBucket: "current",
    periodType: "duration", pointType: "duration", startDate: "2024-01-01", endDate: "2024-09-30",
  };
  const quarter = { ...cumulative, id: "분기", startDate: "2024-07-01" };
  const balance: XbrlContext = {
    id: "기말", consolidated: true, dimensionCount: 1, periodBucket: "current",
    periodType: "instant", pointType: "instant", instant: "2024-09-30",
  };
  const summary = (d: XbrlData) =>
    buildStatements(d, { fs_div: "consolidated", sections: ["BS", "IS", "CF"] });

  it.each([
    [false, false], [false, true], [true, false], [true, true],
  ])("누적 매출과 기간을 함께 선택한다 (맥락 역순 %s, 금액 역순 %s)", (reverseContexts, reverseFacts) => {
    const d = data([{ code: "D310000", tags: [revenue] }], {});
    const contexts = [cumulative, quarter];
    if (reverseContexts) contexts.reverse();
    d.contexts = new Map(contexts.map((ctx) => [ctx.id, ctx]));
    d.facts = [
      { tag: revenue, contextRef: "누적", value: "900" },
      { tag: revenue, contextRef: "분기", value: "300" },
    ];
    if (reverseFacts) d.facts.reverse();
    for (const st of [summary(d), build(d)]) {
      expect(st.periods.current).toEqual({ start: "2024-01-01", end: "2024-09-30" });
      expect(st.statements.IS?.rows).toMatchObject([{ tag: revenue, current: 900, prior: null, priorPrior: null }]);
    }
  });

  it("분기에만 있는 계정은 누적 표와 합계 검증에서 제외하고 기말 잔액은 살린다", () => {
    const d = data([
      { code: "D210000", tags: [assets] },
      { code: "D310000", tags: [revenue, cost], calc: [[revenue, cost]] },
    ], {});
    d.contexts = new Map([balance, cumulative, quarter, { ...balance, id: "반기말", instant: "2024-06-30" }]
      .map((ctx) => [ctx.id, ctx]));
    d.facts = [
      { tag: assets, contextRef: "기말", value: "500" },
      { tag: assets, contextRef: "반기말", value: "400" },
      { tag: revenue, contextRef: "누적", value: "900" },
      { tag: cost, contextRef: "분기", value: "200" },
    ];
    const full = build(d);
    for (const st of [summary(d), full]) {
      expect(st.periods.current).toEqual({ start: "2024-01-01", end: "2024-09-30" });
      expect(st.statements.BS?.rows).toMatchObject([{ tag: assets, current: 500 }]);
      expect(st.statements.IS?.rows).toMatchObject([{ tag: revenue, current: 900 }]);
    }
    expect(full).toMatchObject({ validation_count: 0, validations: [] });
  });

  it("같은 기간의 상충하는 금액은 결측으로 남기고 같은 금액과 전기는 보존한다", () => {
    const d = data([{ code: "D310000", tags: [revenue, cost], calc: [[revenue, cost]] }], {});
    d.contexts = new Map([["누적", cumulative]]);
    d.contexts.set("중복", { ...cumulative, id: "중복" });
    d.contexts.set("전기", {
      ...cumulative, id: "전기", periodBucket: "prior", startDate: "2023-01-01", endDate: "2023-09-30",
    });
    d.facts = [
      { tag: revenue, contextRef: "누적", value: "900" },
      { tag: revenue, contextRef: "중복", value: "901" },
      { tag: revenue, contextRef: "누적", value: "900" },
      { tag: revenue, contextRef: "전기", value: "800" },
      { tag: cost, contextRef: "누적", value: "0" },
      { tag: cost, contextRef: "중복", value: "0" },
    ];
    const full = build(d);
    for (const st of [summary(d), full]) {
      expect(st.statements.IS?.rows).toMatchObject([
        { tag: revenue, current: null, prior: 800 },
        { tag: cost, current: 0, prior: null },
      ]);
    }
    expect(full.validation_count).toBe(0);
  });

  it("전기말과 전년 동기 값을 표별로 유지하고 각 표의 날짜로 합계를 대조한다", () => {
    const cash = "ifrs-full:CashAndCashEquivalents";
    const d = data([
      { code: "D210000", tags: [assets, cash], calc: [[assets, cash]] },
      { code: "D310000", tags: [revenue, cost], calc: [[revenue, cost]] },
      { code: "D520000", tags: [cash] },
    ], {});
    const contexts: XbrlContext[] = [
      { ...balance, id: "전기말", periodBucket: "prior", instant: "2023-12-31" },
      { ...balance, id: "전년동기말", periodBucket: "prior", instant: "2023-09-30" },
      { ...cumulative, id: "전년동기", periodBucket: "prior", startDate: "2023-01-01", endDate: "2023-09-30" },
    ];
    d.contexts = new Map(contexts.map((ctx) => [ctx.id, ctx]));
    d.facts = [
      { tag: assets, contextRef: "전기말", value: "500" },
      { tag: cash, contextRef: "전기말", value: "500" },
      { tag: cash, contextRef: "전년동기말", value: "300" },
      { tag: revenue, contextRef: "전년동기", value: "800" },
      { tag: cost, contextRef: "전년동기", value: "780" },
    ];
    const previousEnd = { end: "2023-12-31" };
    const previousYtd = { start: "2023-01-01", end: "2023-09-30" };
    const full = build(d);
    for (const st of [summary(d), full]) {
      expect(st.periods.prior).toEqual(previousEnd);
      expect(st.statements.BS?.periods?.prior).toEqual(previousEnd);
      expect(st.statements.BS?.rows).toMatchObject([{ tag: assets, prior: 500 }, { tag: cash, prior: 500 }]);
      expect(st.statements.IS?.periods?.prior).toEqual(previousYtd);
      expect(st.statements.IS?.rows).toMatchObject([{ tag: revenue, prior: 800 }, { tag: cost, prior: 780 }]);
      expect(st.statements.CF?.periods?.prior).toEqual(previousYtd);
      expect(st.statements.CF?.rows).toMatchObject([{ tag: cash, prior: 300 }]);
      const md = renderMarkdown(st);
      expect(md).toContain("재무상태표 (BS)\n\n| 계정과목 | 당기 | 2023-12-31 |");
      expect(md).toContain("손익계산서 (IS)\n\n| 계정과목 | 당기 | 2023-01-01 ~ 2023-09-30 |");
    }
    for (const make of [buildStatements, buildStatementsFull]) {
      const income = make(d, { fs_div: "consolidated", sections: ["IS"] });
      expect(income.periods.prior).toEqual(previousYtd);
      expect(income.statements.IS?.rows[0].prior).toBe(800);
    }
    expect(full.validation_count).toBe(2);
    expect(full.validations).toMatchObject([
      { parent: revenue, period: "prior", dates: previousYtd, actual: 800, expected: 780 },
    ]);
    expect(renderMarkdown(full)).toContain("| 매출액 | 2023-01-01 ~ 2023-09-30 | 800 | 780 |");
  });

  it("한 종류의 날짜만 주어진 열에서는 기존처럼 그 자료로 두 표를 구성한다", () => {
    const cash = "ifrs-full:CashAndCashEquivalents";
    const d = data([{ code: "D210000", tags: [cash] }, { code: "D520000", tags: [cash] }], {});
    d.contexts = new Map([["기말", balance]]);
    d.contexts.set("전년동기", {
      ...cumulative, id: "전년동기", periodBucket: "prior", startDate: "2023-01-01", endDate: "2023-09-30",
    });
    d.facts = [
      { tag: cash, contextRef: "기말", value: "500" },
      { tag: cash, contextRef: "전년동기", value: "400" },
    ];
    for (const st of [summary(d), build(d)]) {
      for (const table of [st.statements.BS, st.statements.CF]) {
        expect(table?.rows).toMatchObject([{ tag: cash, current: 500, prior: 400 }]);
        expect(table?.periods).toEqual(st.periods);
      }
    }
  });

  it("당기 누적과 전기 분기의 시작일이 다르면 마크다운에 두 기간을 모두 표시한다", () => {
    const d = data([{ code: "D310000", tags: [revenue] }], {});
    d.contexts = new Map([["누적", cumulative]]);
    d.contexts.set("전기분기", {
      ...quarter, id: "전기분기", periodBucket: "prior", startDate: "2023-07-01", endDate: "2023-09-30",
    });
    d.facts = [
      { tag: revenue, contextRef: "누적", value: "900" },
      { tag: revenue, contextRef: "전기분기", value: "250" },
    ];
    for (const st of [summary(d), build(d)]) {
      expect(renderMarkdown(st)).toContain("| 계정과목 | 2024-01-01 ~ 2024-09-30 | 2023-07-01 ~ 2023-09-30 |");
      expect(st.statements.IS?.rows).toMatchObject([{ tag: revenue, current: 900, prior: 250 }]);
    }
  });

  it("안전 정수 범위를 넘는 금액도 원 단위 충돌은 제외하고 같은 금액은 정확히 보존한다", () => {
    const d = data([{ code: "D310000", tags: [revenue, cost], calc: [[revenue, cost]] }], {});
    d.contexts = new Map([["누적", cumulative]]);
    d.contexts.set("전기", {
      ...cumulative, id: "전기", periodBucket: "prior", startDate: "2023-01-01", endDate: "2023-09-30",
    });
    d.facts = [
      { tag: revenue, contextRef: "누적", value: "9007199254740992" },
      { tag: revenue, contextRef: "누적", value: "9007199254740993" },
      { tag: revenue, contextRef: "누적", value: "9007199254740992" },
      { tag: revenue, contextRef: "전기", value: "800" },
      { tag: cost, contextRef: "누적", value: "9,007,199,254,740,993" },
      { tag: cost, contextRef: "누적", value: "+09007199254740993.00" },
    ];
    const full = build(d);
    for (const st of [summary(d), full]) {
      expect(st.statements.IS?.rows).toMatchObject([
        { tag: revenue, current: null, prior: 800 },
        { tag: cost, current: expect.any(Number), exact_values: { current: "9007199254740993" } },
      ]);
      expect(renderMarkdown(st)).toContain("9,007,199,254,740,993");
      expect(() => JSON.stringify(st)).not.toThrow();
    }
    expect(full.validation_count).toBe(0);
  });

  it("연결 연간 금액과 별도 시점 잔액의 날짜를 독립적으로 고른다", () => {
    const d = data([], {});
    d.contexts = new Map([["연간", { ...cumulative, id: "연간", endDate: "2024-12-31" }]]);
    d.contexts.set("별도", { ...balance, id: "별도", consolidated: false });
    d.facts = [
      { tag: revenue, contextRef: "연간", value: "1,200" },
      { tag: assets, contextRef: "별도", value: "700" },
    ];
    const consolidated = summary(d);
    expect(consolidated.periods.current).toEqual({ start: "2024-01-01", end: "2024-12-31" });
    expect(consolidated.statements.IS?.rows).toMatchObject([{ current: 1200 }]);
    const separate = buildStatements(d, { fs_div: "separate", sections: ["BS"] });
    expect(separate.periods.current).toEqual({ end: "2024-09-30" });
    expect(separate.statements.BS?.rows).toMatchObject([{ tag: assets, current: 700 }]);
  });
});

describe("buildStatementsFull", () => {
  it("손익과 포괄손익을 한 표로 낸 회사도 손익계산서가 나온다", () => {
    const st = build(data([{ code: "D431410", tags: ["a:Revenue", "a:Profit"] }], { "a:Revenue": 100, "a:Profit": 7 }));
    expect(st.statements.IS?.rows.map((r) => r.current)).toEqual([100, 7]);
    expect(renderMarkdown(st)).toContain("## 손익계산서 (IS)");
  });

  it("같은 합계가 두 표에 나와도 하위 항목을 겹쳐 더하지 않는다", () => {
    const calc: Array<[string, string]> = [["a:Total", "a:Profit"], ["a:Total", "a:Other"]];
    const st = build(
      data(
        [
          { code: "DX320000", tags: ["a:Total"], calc },
          { code: "DX520000", tags: ["a:Total"], calc },
        ],
        { "a:Total": 100, "a:Profit": 70, "a:Other": 30 },
      ),
    );
    expect(st).toMatchObject({ validations: [], validation_count: 2 });
    expect(renderMarkdown(st)).toContain("합계 2건 대조");
  });

  it("틀린 합계는 그대로 알린다", () => {
    const st = build(
      data([{ code: "D210000", tags: ["a:Total"], calc: [["a:Total", "a:Part"]] }], { "a:Total": 100, "a:Part": 90 }),
    );
    expect(st.validations).toMatchObject([{ parent: "a:Total", expected: 90, actual: 100 }]);
  });

  it("대조한 합계가 없으면 일치한다고 쓰지 않는다", () => {
    const md = renderMarkdown(build(data([], {})));
    expect(md).not.toContain("✅");
    expect(md).toContain("대조할 수 있는 합계가 없습니다");
  });
});

// 표시용 숫자로 바꾸기 전에 원문끼리 비교해야 하는 경계 사례다.
describe("XBRL의 원문 금액과 단위", () => {
  const parent = "ifrs-full:Revenue";
  const left = "ifrs-full:CostOfSales";
  const right = "ifrs-full:GrossProfit";
  const tags = [parent, left, right];
  const contextRef = "CFY2024dFY_ifrs-full_ConsolidatedAndSeparateFinancialStatementsAxis_ifrs-full_ConsolidatedMember";
  function amounts(values: string[], units?: string[]) {
    const d = data([{ code: "D310000", tags, calc: [[parent, left], [parent, right]] }], {});
    d.facts = tags.map((tag, i) => ({ tag, contextRef, value: values[i]!,
      ...(units ? { unit: units[i], unitRef: "u" + i } : {}) }));
    return d;
  }

  it("큰 수의 상쇄 뒤 5원 차이와 5원 미만을 구분한다", () => {
    const d = amounts(["0", "9007199254740997", "9007199254740992"], ["KRW", "KRW", "KRW"]);
    d.taxonomy!.calculations[0]!.relations[1]!.weight = -1;
    const result = build(d);
    expect(result.validation_count).toBe(1);
    expect(result.validations).toMatchObject([{ expected: 5, actual: 0, diff: -5, unit: "KRW", ratio: null }]);
    expect(renderMarkdown(result)).toContain("| 0 | 5 | -5 | — | KRW |");
    expect(JSON.stringify(result)).not.toContain("Infinity");
    d.facts[1]!.value = "9007199254740996.99999";
    expect(build(d)).toMatchObject({ validation_count: 1, validations: [] });
  });

  it("상대 차이 0.1%의 양쪽을 소수점 손실 없이 가른다", () => {
    const d = amounts(["10000", "9990", "0"]);
    expect(build(d).validations).toHaveLength(1);
    d.facts[2]!.value = "0.000000000000000001";
    expect(build(d).validations).toHaveLength(0);
    d.facts[2]!.value = "-0.000000000000000001";
    expect(build(d).validations).toHaveLength(1);
  });

  it("정수와 같은 지수 표기는 합치고 인접한 큰 소수는 충돌로 남긴다", () => {
    const d = amounts(["9007199254740993", "9007199254740992.1", "0"]);
    d.facts.push({ tag: parent, contextRef, value: "9.007199254740993e15" });
    d.facts.push({ tag: left, contextRef, value: "9007199254740992.2" });
    const result = build(d);
    expect(result.statements.IS?.rows.find(r => r.tag === parent)?.exact_values?.current).toBe("9007199254740993");
    expect(result.validation_count).toBe(0);
    expect(result.validation_skipped?.conflicting_value).toBeGreaterThan(0);
    expect(renderMarkdown(result)).toContain("검증 제외");
  });

  it("같은 수치에 다른 통화가 붙으면 중복이나 합계 일치로 처리하지 않는다", () => {
    const d = amounts(["100", "70", "30"], ["USD", "USD", "KRW"]);
    const result = build(d);
    expect(result.validation_count).toBe(0);
    expect(result.validation_skipped?.unit_mismatch).toBeGreaterThan(0);
    expect(result.statements.IS?.rows[0]?.units?.current).toBe("USD");
    const markdown = renderMarkdown(result);
    expect(markdown).toContain("USD");
    expect(markdown).not.toMatch(/단위\s*[:：]\s*원/);
    d.facts.push({ tag: parent, contextRef, unitRef: "u2", unit: "KRW", value: "100" });
    expect(build(d).statements.IS?.rows.find(row => row.tag === parent)?.current ?? null).toBeNull();
  });

  it("원문 단위 정의에서 통화와 주당 단위를 해석한다", () => {
    const xml = '<xbrli:xbrl xmlns:xbrli="http://www.xbrl.org/2003/instance" xmlns:iso4217="http://www.xbrl.org/2003/iso4217" xmlns:a="urn:sample">' +
      '<xbrli:unit id="통화"><xbrli:measure>iso4217:KRW</xbrli:measure></xbrli:unit>' +
      '<xbrli:unit id="주당"><xbrli:divide><xbrli:unitNumerator><xbrli:measure>iso4217:KRW</xbrli:measure></xbrli:unitNumerator>' +
      '<xbrli:unitDenominator><xbrli:measure>xbrli:shares</xbrli:measure></xbrli:unitDenominator></xbrli:divide></xbrli:unit>' +
      '<a:Total contextRef="test" unitRef="통화">500</a:Total><a:EPS contextRef="test" unitRef="주당">5</a:EPS></xbrli:xbrl>';
    expect(parseInstance(xml).facts).toMatchObject([{ unit: "KRW" }, { unit: "KRW/shares" }]);
  });

  it("알 수 없는 단위를 금액으로 가정하지 않는다", () => {
    const d = amounts(["100", "70", "30"]);
    d.facts[1]!.unitRef = "정의없음";
    expect(build(d)).toMatchObject({ validation_count: 0, validation_skipped: { unresolved_unit: 1 } });
  });

  it("해석하지 못한 자식 항목이 하나라도 있으면 합계 대조를 보류한다", () => {
    const d = amounts(["100", "70", "30"]);
    d.taxonomy!.calculations = parseCalculationLinkbase(
      '<link:linkbase xmlns:link="http://www.xbrl.org/2003/linkbase" xmlns:xlink="http://www.w3.org/1999/xlink">' +
      '<link:calculationLink xlink:role="' + role("D310000") + '">' +
      '<link:loc xlink:label="총액" xlink:href="#ifrs-full_Revenue"/>' +
      '<link:loc xlink:label="항목1" xlink:href="#ifrs-full_CostOfSales"/>' +
      ["항목1", "없는항목"].map(key => '<link:calculationArc xlink:arcrole="http://www.xbrl.org/2003/arcrole/summation-item" xlink:from="총액" xlink:to="' + key + '" weight="1"/>').join("") +
      '</link:calculationLink></link:linkbase>');
    expect(build(d)).toMatchObject({ validation_count: 0, validations: [], validation_skipped: { unresolved_child: 1 } });
  });

  it("과도한 지수나 가중치 때문에 무한대가 들어가거나 메모리를 과도하게 쓰지 않는다", () => {
    const d = amounts(["0", "1e1000000000", "0"]);
    const result = build(d);
    expect(result.validation_count).toBe(0);
    expect(JSON.stringify(result)).not.toContain("Infinity");
    d.facts[1]!.value = "1";
    d.taxonomy!.calculations[0]!.relations[0]!.weight = Number.NaN;
    expect(build(d)).toMatchObject({ validation_count: 0, validation_skipped: { invalid_weight: 1 } });
  });
});

describe("XBRL 계산 관계의 중복과 우선순위", () => {
  const total = "ifrs-full:Revenue";
  const cost = "ifrs-full:CostOfSales";
  const profit = "ifrs-full:GrossProfit";
  const tags = [total, cost, profit];
  const figures = (amount: number) => data(
    [{ code: "D310000", tags, calc: [[total, cost], [total, profit]] }],
    { [total]: amount, [cost]: 70, [profit]: 30 },
  );
  function arc(to: "cost" | "profit", attrs = "", weight = "1") {
    return `<link:calculationArc xlink:arcrole="http://www.xbrl.org/2003/arcrole/summation-item"
      xlink:from="total" xlink:to="${to}" weight="${weight}" ${attrs}/>`;
  }
  function link(arcs: string, code = "D310000") {
    return `<link:calculationLink xlink:role="${role(code)}">
      <link:loc xlink:label="total" xlink:href="#ifrs-full_Revenue"/>
      <link:loc xlink:label="cost" xlink:href="#ifrs-full_CostOfSales"/>
      <link:loc xlink:label="profit" xlink:href="#ifrs-full_GrossProfit"/>
      ${arcs}
    </link:calculationLink>`;
  }
  function calculate(amount: number, ...links: string[]) {
    const d = figures(amount);
    d.taxonomy!.calculations = parseCalculationLinkbase(
      `<link:linkbase xmlns:link="http://www.xbrl.org/2003/linkbase" xmlns:xlink="http://www.w3.org/1999/xlink">
        ${links.join("")}
      </link:linkbase>`,
    );
    return build(d);
  }

  it("같은 역할의 반복 관계는 한 번만 더하고 다른 역할의 동일 합계는 별도로 검증한다", () => {
    const both = arc("cost") + arc("profit");
    const result = calculate(100, link(both), link(arc("cost", "", "1.00")), link(both, "D520000"));
    expect(result).toMatchObject({ validation_count: 2, validations: [] });
  });

  it("중복 원가 70을 더하면 맞아 보이던 매출 170은 실제 합계 100과의 차이로 남긴다", () => {
    const result = calculate(170, link(arc("cost") + arc("profit")), link(arc("cost")));
    expect(result).toMatchObject({
      validation_count: 1,
      validations: [{ parent: total, actual: 170, expected: 100, diff: 70 }],
    });
  });

  it.each([
    { allowed: 1, prohibited: 2, amount: 70 },
    { allowed: 2, prohibited: 2, amount: 70 },
    { allowed: 3, prohibited: 2, amount: 100 },
  ])("허용 우선순위 $allowed, 금지 우선순위 $prohibited 에서 순서와 무관하게 합계 $amount 을 쓴다",
    ({ allowed, prohibited, amount }) => {
      const optional = link(arc("profit", `priority="${allowed}" use="optional"`));
      const banned = link(arc("profit", `priority="${prohibited}" use="prohibited"`));
      for (const pair of [[optional, banned], [banned, optional]]) {
        expect(calculate(amount, link(arc("cost")), ...pair)).toMatchObject({
          validation_count: 1, validations: [],
        });
      }
    });

  it.each(["-1", "1.000000000000000001"])("같은 자식의 가중치 1과 %s가 충돌하면 합계만 보류한다", (weight) => {
    const result = calculate(100, link(arc("cost") + arc("profit")), link(arc("cost", "", weight)));
    expect(result).toMatchObject({
      validation_count: 0, validations: [], validation_skipped: { ambiguous_relation: 1 },
    });
    expect(result.statements.IS?.rows.map((r) => r.current)).toEqual([100, 70, 30]);
  });

  it("비율이 표현 범위를 넘더라도 1e-310과 합계 10의 차이는 보존한다", () => {
    const d = figures(0);
    d.facts[0]!.value = "1e-310";
    d.facts[1]!.value = "7";
    d.facts[2]!.value = "3";
    const result = build(d);
    expect(result).toMatchObject({
      validation_count: 1,
      validations: [{
        actual: 1e-310, expected: 10, ratio: null,
        exact_values: { actual: "0." + "0".repeat(309) + "1", expected: "10", diff: "-9." + "9".repeat(310) },
      }],
    });
    expect(renderMarkdown(result)).not.toMatch(/Infinity|NaN|0\.00%/);
  });

  function instance(costOwner: string, profitOwner: string, withUnit = true) {
    const ref = (key: string) =>
      `CFY2024dFY_${key}_ifrs-full_ConsolidatedAndSeparateFinancialStatementsAxis_ifrs-full_ConsolidatedMember`;
    const context = (key: string, owner: string) => `
      <xbrli:context id="${ref(key)}">
        <xbrli:entity>${owner ? `<xbrli:identifier scheme="urn:sample">${owner}</xbrli:identifier>` : ""}</xbrli:entity>
        <xbrli:period><xbrli:startDate>2024-01-01</xbrli:startDate><xbrli:endDate>2024-12-31</xbrli:endDate></xbrli:period>
      </xbrli:context>`;
    const unit = withUnit ? 'unitRef="won"' : "";
    const parsed = parseInstance(`
      <xbrli:xbrl xmlns:xbrli="http://www.xbrl.org/2003/instance"
          xmlns:iso4217="http://www.xbrl.org/2003/iso4217" xmlns:ifrs-full="urn:sample:ifrs">
        ${context("total", "A")}${context("cost", costOwner)}${context("profit", profitOwner)}
        ${withUnit ? '<xbrli:unit id="won"><xbrli:measure>iso4217:KRW</xbrli:measure></xbrli:unit>' : ""}
        <ifrs-full:Revenue contextRef="${ref("total")}" ${unit}>100</ifrs-full:Revenue>
        <ifrs-full:CostOfSales contextRef="${ref("cost")}" ${unit}>70</ifrs-full:CostOfSales>
        <ifrs-full:GrossProfit contextRef="${ref("profit")}" ${unit}>30</ifrs-full:GrossProfit>
      </xbrli:xbrl>`);
    expect(parsed.entityId).toBe("A");
    return { ...figures(100), ...parsed };
  }

  it("XML에서 단위가 통째로 빠진 경우만 미확인으로 두고 직접 구성한 기존 자료는 대조한다", () => {
    const d = instance("A", "A", false);
    expect(d.facts.map((f) => f.unit)).toEqual([null, null, null]);
    expect(build(d)).toMatchObject({ validation_count: 0, validations: [], validation_skipped: { unresolved_unit: 1 } });
    expect(build(figures(100))).toMatchObject({ validation_count: 1, validations: [] });
  });

  it("같은 법인의 동기간 맥락은 서로 다른 ID여도 원화 합계를 대조한다", () => {
    const result = build(instance("A", "A"));
    expect(result).toMatchObject({ validation_count: 1, validations: [] });
    expect(result.statements.IS?.rows.map((r) => r.current)).toEqual([100, 70, 30]);
  });

  it.each([
    { costOwner: "B", profitOwner: "B" },
    { costOwner: "B", profitOwner: "" },
  ])("기준 법인 A에 원가 법인 '$costOwner'와 매출총이익 법인 '$profitOwner'의 값을 섞지 않는다",
    ({ costOwner, profitOwner }) => {
      const d = instance(costOwner, profitOwner);
      const full = build(d);
      const summary = buildStatements(d, { fs_div: "consolidated", sections: ["IS"] });
      for (const st of [full, summary]) {
        expect(st.statements.IS?.rows).toMatchObject([{ tag: total, current: 100 }]);
      }
      expect(full).toMatchObject({ validation_count: 0, validations: [], validation_skipped: { missing_value: 1 } });
    });
});

vi.mock("../utils/safe-zip.js", () => ({ safeUnzipToMemory: vi.fn() }));

describe("XBRL ZIP의 인스턴스와 계산 파일", () => {
  const ns = "http://www.xbrl.org/2003/instance";
  const axis = "ifrs-full_ConsolidatedAndSeparateFinancialStatementsAxis_ifrs-full_ConsolidatedMember";
  const flow = `CFY2024dFY_${axis}`;
  const balance = `CFY2024eFY_${axis}`;
  const options = { fs_div: "consolidated" as const, sections: ["BS", "IS"] as ("BS" | "IS")[] };
  type Entry = [name: string, xml: string];

  // 압축 해제만 대체하고 파일 필터부터 명세서·합계 생성까지 실제 경로를 쓴다.
  function archive(files: Entry[], loadTaxonomy = false) {
    vi.mocked(safeUnzipToMemory).mockImplementationOnce(async (_, opts) =>
      files.filter(([name]) => !opts?.filter || opts.filter(name))
        .map(([name, xml]) => ({ name, data: Buffer.from(xml) })),
    );
    return parseXbrlZip(Buffer.alloc(0), { loadTaxonomy });
  }

  function report(prefix = "xbrli", balanceOwner = "A") {
    const p = prefix ? prefix + ":" : "";
    const declaration = prefix ? "xmlns:" + prefix : "xmlns";
    const entity = (owner: string) => owner
      ? `<${p}identifier scheme="urn:example">${owner}</${p}identifier>` : "";
    return `<${p}xbrl ${declaration}="${ns}" xmlns:iso="http://www.xbrl.org/2003/iso4217"
        xmlns:m="${ns}" xmlns:ifrs-full="urn:sample:ifrs">
      <${p}context id="${flow}">
        <${p}entity>${entity("A")}</${p}entity>
        <${p}period><${p}startDate>2024-01-01</${p}startDate><${p}endDate>2024-12-31</${p}endDate></${p}period>
      </${p}context>
      <${p}context id="${balance}">
        <${p}entity>${entity(balanceOwner)}</${p}entity>
        <${p}period><${p}instant>2024-12-31</${p}instant></${p}period>
      </${p}context>
      <${p}unit id="won"><${p}measure>iso:KRW</${p}measure></${p}unit>
      <${p}unit id="eps"><${p}divide>
        <${p}unitNumerator><${p}measure>iso:KRW</${p}measure></${p}unitNumerator>
        <${p}unitDenominator><${p}measure>m:shares</${p}measure></${p}unitDenominator>
      </${p}divide></${p}unit>
      <ifrs-full:Assets contextRef="${balance}" unitRef="won">130</ifrs-full:Assets>
      <ifrs-full:Revenue contextRef="${flow}" unitRef="won">100</ifrs-full:Revenue>
      <ifrs-full:CostOfSales contextRef="${flow}" unitRef="won">70</ifrs-full:CostOfSales>
      <ifrs-full:GrossProfit contextRef="${flow}" unitRef="won">30</ifrs-full:GrossProfit>
      <ifrs-full:BasicEarningsLossPerShare contextRef="${flow}" unitRef="eps">1.25</ifrs-full:BasicEarningsLossPerShare>
    </${p}xbrl>`;
  }

  it.each([["FQ", "03-31"], ["HY", "06-30"], ["TQ", "09-30"]])(
    "중간보고서(%s)는 누적 기간과 전년 동기를 고르고 재무상태표는 전기말과 견준다", async (term, day) => {
      // 2025년 분기·반기 보고서의 실제 맥락 ID. A 는 누적, Q 는 석 달, 접미사가 없으면 전기말 또는 전기 한 해다
      const contexts: Array<[id: string, start: string, end: string]> = [
        ["CFY2025e" + term + "A", "", "2025-" + day], ["CFY2025d" + term + "A", "2025-01-01", "2025-" + day],
        ["CFY2025d" + term + "Q", "2025-02-01", "2025-" + day], ["PFY2024e" + term, "", "2024-12-31"],
        ["PFY2024d" + term, "2024-01-01", "2024-12-31"], ["PFY2024d" + term + "A", "2024-01-01", "2024-" + day],
        ["PFY2024e" + term + "A", "", "2024-" + day],
      ];
      const xml = `<xbrli:xbrl xmlns:xbrli="${ns}" xmlns:iso="http://www.xbrl.org/2003/iso4217" xmlns:ifrs-full="urn:sample:ifrs">` +
        '<xbrli:unit id="won"><xbrli:measure>iso:KRW</xbrli:measure></xbrli:unit>' +
        contexts.map(([id, start, end], i) => `<xbrli:context id="${id}_${axis}"><xbrli:entity><xbrli:identifier scheme="urn:example">A</xbrli:identifier></xbrli:entity><xbrli:period>` +
          (start ? `<xbrli:startDate>${start}</xbrli:startDate><xbrli:endDate>${end}</xbrli:endDate>` : `<xbrli:instant>${end}</xbrli:instant>`) +
          `</xbrli:period></xbrli:context><ifrs-full:${start ? "Revenue" : "Assets"} contextRef="${id}_${axis}" unitRef="won">${i + 1}</ifrs-full:${start ? "Revenue" : "Assets"}>`).join("") + "</xbrli:xbrl>";
      const d = await archive([["sample.xbrl", xml]]);
      expect(d.parseWarnings).toBeUndefined();
      const st = buildStatements(d, options);
      expect(st.statements.BS?.rows).toMatchObject([{ tag: "ifrs-full:Assets", current: 1, prior: 4 }]);
      expect(st.statements.IS?.rows).toMatchObject([{ tag: "ifrs-full:Revenue", current: 2, prior: 6 }]);
      expect(st.statements.IS?.periods).toMatchObject({ current: { end: "2025-" + day }, prior: { start: "2024-01-01", end: "2024-" + day } });
    });

  it("당기·전기를 알 수 없는 맥락뿐이면 빈 표와 함께 이유를 알린다", async () => {
    const d = await archive([["sample.xbrl", report().replaceAll("CFY2024", "X2024")]]);
    expect(d.parseWarnings?.join(" ")).toContain("당기·전기를 알 수 있는 맥락이 없어");
  });

  it("원화는 머리말에만 적고 다른 단위는 숫자 옆에 적는다", async () => {
    const md = renderMarkdown(buildStatements(await archive([["sample.xbrl", report()]]), options));
    expect(md).toContain("단위 표시가 없는 금액은 원(KRW)입니다");
    expect(md).toMatch(/\| 130 \| - \| - \|/);
    expect(md).toContain("| 1.25 KRW/shares |");
  });

  it.each(["xbrli", "i", ""])("인스턴스 접두사 '%s'에서 법인·시점·기간·원화·주당 단위를 유지한다", async (prefix) => {
    const d = await archive([["sample.xbrl", report(prefix)]]);
    expect(d.entityId).toBe("A");
    expect(d.parseWarnings ?? []).toEqual([]);
    const st = buildStatements(d, options);
    expect(st.statements.BS?.periods?.current).toEqual({ end: "2024-12-31" });
    expect(st.statements.IS?.periods?.current).toEqual({ start: "2024-01-01", end: "2024-12-31" });
    expect(st.statements.BS?.rows).toMatchObject([{ tag: "ifrs-full:Assets", current: 130, units: { current: "KRW" } }]);
    expect(st.statements.IS?.rows).toMatchObject([
      { tag: "ifrs-full:Revenue", current: 100, units: { current: "KRW" } },
      { tag: "ifrs-full:CostOfSales", current: 70 }, { tag: "ifrs-full:GrossProfit", current: 30 },
      { tag: "ifrs-full:BasicEarningsLossPerShare", current: 1.25, units: { current: "KRW/shares" } },
    ]);
  });

  it("이름만 xbrli인 다른 네임스페이스의 식별자와 기간은 본래 법인·날짜를 바꾸지 못한다", () => {
    const xml = report("i")
      .replace("<i:entity>", '<i:entity><xbrli:identifier xmlns:xbrli="urn:other" scheme="urn:example">B</xbrli:identifier>')
      .replace("<i:period>", '<i:period><xbrli:endDate xmlns:xbrli="urn:other">2099-01-01</xbrli:endDate>');
    const parsed = parseInstance(xml);
    expect(parsed.entityId).toBe("A");
    expect(parsed.contexts.get(flow)).toMatchObject({ matchesEntity: true, endDate: "2024-12-31" });
  });

  it("다른 네임스페이스로 다시 선언한 xbrli:measure는 원화 정의로 인정하지 않는다", () => {
    const parsed = parseInstance(report().replace("<xbrli:measure>", '<xbrli:measure xmlns:xbrli="urn:other">'));
    expect(parsed.facts.find((f) => f.tag === "ifrs-full:Revenue")?.unit).toBeNull();
    expect(parsed.facts.find((f) => f.tag === "ifrs-full:BasicEarningsLossPerShare")?.unit).toBe("KRW/shares");
  });

  it("대문자 .XBRL 확장자도 하위 폴더에서 찾는다", async () => {
    const d = await archive([["reports/sample.XBRL", report()]]);
    expect(buildStatements(d, options).statements.IS?.rows[0]).toMatchObject({ tag: "ifrs-full:Revenue", current: 100 });
  });

  function calculation(child: "CostOfSales" | "GrossProfit", attrs = "") {
    return `<link:linkbase xmlns:link="http://www.xbrl.org/2003/linkbase" xmlns:xlink="http://www.w3.org/1999/xlink">
      <link:calculationLink xlink:role="${role("D310000")}">
        <link:loc xlink:label="parent" xlink:href="#ifrs-full_Revenue"/>
        <link:loc xlink:label="part" xlink:href="#ifrs-full_${child}"/>
        <link:calculationArc xlink:arcrole="http://www.xbrl.org/2003/arcrole/summation-item"
          xlink:from="parent" xlink:to="part" weight="1" ${attrs}/>
      </link:calculationLink>
    </link:linkbase>`;
  }

  const income: Entry = ["report.xbrl", report()];
  const cost: Entry = ["one_cal.xml", calculation("CostOfSales")];
  const profit: Entry = ["two_cal.xml", calculation("GrossProfit")];

  it("같은 역할의 표시 파일만 연결하고 파일 순서와 무관하게 계층과 표시 순서를 보존한다", async () => {
    function section(name: string, from: string, to: string, order: number, code = "D310000"): Entry {
      return [name + "_pre.xml", `<link:linkbase xmlns:link="http://www.xbrl.org/2003/linkbase" xmlns:xlink="http://www.w3.org/1999/xlink">
        <link:presentationLink xlink:role="${role(code)}">
          <link:loc xlink:label="parent" xlink:href="#ifrs-full_${from}"/>
          <link:loc xlink:label="part" xlink:href="#ifrs-full_${to}"/>
          <link:presentationArc xlink:arcrole="http://www.xbrl.org/2003/arcrole/parent-child"
            xlink:from="parent" xlink:to="part" order="${order}"/>
        </link:presentationLink>
      </link:linkbase>`];
    }
    const first = section("first", "Revenue", "GrossProfit", 1);
    const second = section("second", "Revenue", "CostOfSales", 2);
    const top = section("top", "IncomeAbstract", "Revenue", 1);
    const duplicate = section("duplicate", "Revenue", "CostOfSales", 2);
    const other = section("other", "Revenue", "BasicEarningsLossPerShare", 3, "DX320000");
    for (const parts of [[top, first, second, duplicate], [duplicate, second, first, top]]) {
      const parsed = await archive([income, ...parts, other], true);
      const st = buildStatementsFull(parsed, options);
      expect(st.statements.IS?.rows.map((row) => [row.tag, row.depth])).toEqual([
        ["ifrs-full:Revenue", 1], ["ifrs-full:GrossProfit", 2], ["ifrs-full:CostOfSales", 2],
      ]);
    }
    // 다른 역할이 첫 번째이면 해당 표를 그대로 선택한다.
    const alternate = buildStatementsFull(await archive([income, other, first, second, top], true), options);
    expect(alternate.statements.IS?.rows.map((row) => row.tag)).toEqual([
      "ifrs-full:Revenue", "ifrs-full:BasicEarningsLossPerShare",
    ]);
  });

  it("여러 계산 파일의 합산 관계를 합치고 같은 관계는 한 번만 반영한다", async () => {
    const duplicate: Entry = ["more/three_cal.xml", calculation("CostOfSales")];
    for (const files of [[income, cost, profit, duplicate], [duplicate, profit, cost, income]]) {
      const st = buildStatementsFull(await archive(files, true), options);
      expect(st).toMatchObject({ validation_count: 1, validations: [] });
    }
  });

  it("다른 계산 파일의 상위 우선순위 금지 관계도 파일 순서와 무관하게 적용한다", async () => {
    const ban: Entry = ["ban_cal.xml", calculation("GrossProfit", 'use="prohibited" priority="2"')];
    for (const files of [[income, cost, profit, ban], [ban, profit, cost, income]]) {
      const st = buildStatementsFull(await archive(files, true), options);
      expect(st).toMatchObject({
        validation_count: 1, validations: [{ parent: "ifrs-full:Revenue", actual: 100, expected: 70, diff: 30 }],
      });
    }
  });

  it.each(["other.XBRL", "report.xbrl"])("두 번째 인스턴스가 %s이면 동명인 경우도 순서와 무관하게 거부한다", async (name) => {
    const other: Entry = [name, report("i").replace(/>A</g, ">B<")];
    for (const files of [[income, other], [other, income]]) {
      await expect(archive(files, true)).rejects.toThrow(/인스턴스|xbrl|중복|duplicate/i);
    }
  });

  it.each(["B", ""])("다른 법인 또는 식별자 누락('%s')으로 제외한 시점 잔액을 경고한다", async (owner) => {
    const d = await archive([["sample.xbrl", report("i", owner)]]);
    expect(d.parseWarnings?.join(" ")).toMatch(/법인|식별자|기업|entity/i);
    const st = buildStatements(d, options);
    expect(st.statements.BS?.rows).toEqual([]);
    expect(st.statements.IS?.rows[0]).toMatchObject({ tag: "ifrs-full:Revenue", current: 100 });
  });

  it("구문 오류가 없어도 빈 인스턴스는 자료 누락 경고를 반환한다", async () => {
    const d = await archive([["sample.xbrl", `<xbrli:xbrl xmlns:xbrli="${ns}"/>`]]);
    expect(d.facts).toEqual([]);
    expect(d.parseWarnings?.length).toBeGreaterThan(0);
  });
});
