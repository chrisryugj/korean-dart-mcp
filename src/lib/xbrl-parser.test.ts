import { describe, expect, it } from "vitest";
import {
  buildStatementsFull,
  classifyRole,
  renderMarkdown,
  type CalcRelation,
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
