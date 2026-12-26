/**
 * XBRL 파서 — DART instance document 에서 주요 재무제표(BS/IS/CF) 추출.
 *
 * 설계:
 *   - v0.8: whitelist 기반 (핵심 50 태그 내외). presentation/calculation linkbase 무시.
 *   - v0.9: "full" 모드 추가 — presentation linkbase 기반 계층/순서, calculation
 *     linkbase 기반 합산 검증. 업종별 택소노미에 자동 대응 (taxonomy에서 직접 추출).
 *   - 라벨: 한국어(lab-ko.xml) primary role 만 사용, 없으면 tag 로 폴백.
 *   - 재무제표 본체 facts: segment 가 ConsolidatedMember/SeparateMember "만" 있는
 *     단순 context (추가 axis 를 가진 주석 facts 는 제외).
 *   - 기간: context id prefix 로 판별 (CFY=current, PFY=prior, BPFY=before-prior).
 *   - 단위: 원문 단위를 보존하며 decimals 로 금액을 확대하거나 축소하지 않는다.
 *
 * DART role 코드:
 *   D210=BS, D310=IS, D410=CI, D520=CF, D610=SE(자본변동).
 *   손익과 포괄손익을 한 표로 낸 회사는 D310 없이 D431·D432 만 있다.
 *   마지막 자리 0=연결, 5=별도. D8xxxxx 는 주석/공시.
 */

import { DOMParser } from "@xmldom/xmldom";
import { safeUnzipToMemory } from "../utils/safe-zip.js";

// 한국 상장사 XBRL 주요 태그 whitelist — 재무제표 본체만. 순서가 표 출력 순서.
// IFRS-Full 과 K-IFRS(dart) 태그를 둘 다 등록해 엔티티별 사용 차이 흡수.

export const BS_TAGS: string[] = [
  "ifrs-full:Assets",
  "ifrs-full:CurrentAssets",
  "ifrs-full:CashAndCashEquivalents",
  "ifrs-full:TradeAndOtherCurrentReceivables",
  "ifrs-full:Inventories",
  "ifrs-full:NoncurrentAssets",
  "ifrs-full:PropertyPlantAndEquipment",
  "ifrs-full:IntangibleAssetsOtherThanGoodwill",
  "ifrs-full:Goodwill",
  "ifrs-full:Liabilities",
  "ifrs-full:CurrentLiabilities",
  "ifrs-full:TradeAndOtherCurrentPayables",
  "ifrs-full:NoncurrentLiabilities",
  "ifrs-full:LongtermBorrowings",
  "ifrs-full:Equity",
  "ifrs-full:EquityAttributableToOwnersOfParent",
  "ifrs-full:IssuedCapital",
  "dart:IssuedCapitalOfCommonStock",
  "dart:IssuedCapitalOfPreferredStock",
  "ifrs-full:RetainedEarnings",
  "ifrs-full:NoncontrollingInterests",
];

export const IS_TAGS: string[] = [
  "ifrs-full:Revenue",
  "ifrs-full:CostOfSales",
  "ifrs-full:GrossProfit",
  "ifrs-full:DistributionCosts",
  "ifrs-full:AdministrativeExpense",
  "dart:OperatingIncomeLoss",
  "ifrs-full:ProfitLossFromOperatingActivities",
  "ifrs-full:FinanceIncome",
  "ifrs-full:FinanceCosts",
  "ifrs-full:ProfitLossBeforeTax",
  "ifrs-full:IncomeTaxExpenseContinuingOperations",
  "ifrs-full:ProfitLoss",
  "ifrs-full:ProfitLossAttributableToOwnersOfParent",
  "ifrs-full:ProfitLossAttributableToNoncontrollingInterests",
  "ifrs-full:BasicEarningsLossPerShare",
  "ifrs-full:DilutedEarningsLossPerShare",
];

export const CF_TAGS: string[] = [
  "ifrs-full:CashFlowsFromUsedInOperatingActivities",
  "ifrs-full:CashFlowsFromUsedInInvestingActivities",
  "ifrs-full:CashFlowsFromUsedInFinancingActivities",
  "ifrs-full:IncreaseDecreaseInCashAndCashEquivalents",
  "ifrs-full:CashAndCashEquivalents",
  "dart:CashAndCashEquivalentsAtBeginningOfPeriodCf",
  "dart:CashAndCashEquivalentsAtEndOfPeriodCf",
];

// K-IFRS 태그 한국어 대안 라벨 (instance 라벨이 영문이거나 없을 때 폴백)
const KO_FALLBACK: Record<string, string> = {
  "ifrs-full:Assets": "자산총계",
  "ifrs-full:CurrentAssets": "유동자산",
  "ifrs-full:NoncurrentAssets": "비유동자산",
  "ifrs-full:CashAndCashEquivalents": "현금및현금성자산",
  "ifrs-full:Inventories": "재고자산",
  "ifrs-full:PropertyPlantAndEquipment": "유형자산",
  "ifrs-full:Goodwill": "영업권",
  "ifrs-full:Liabilities": "부채총계",
  "ifrs-full:CurrentLiabilities": "유동부채",
  "ifrs-full:NoncurrentLiabilities": "비유동부채",
  "ifrs-full:LongtermBorrowings": "장기차입금",
  "ifrs-full:Equity": "자본총계",
  "ifrs-full:EquityAttributableToOwnersOfParent": "지배기업 소유주 지분",
  "ifrs-full:IssuedCapital": "자본금",
  "ifrs-full:RetainedEarnings": "이익잉여금",
  "ifrs-full:NoncontrollingInterests": "비지배지분",
  "ifrs-full:Revenue": "매출액",
  "ifrs-full:CostOfSales": "매출원가",
  "ifrs-full:GrossProfit": "매출총이익",
  "ifrs-full:ProfitLossFromOperatingActivities": "영업이익",
  "dart:OperatingIncomeLoss": "영업이익",
  "ifrs-full:ProfitLossBeforeTax": "법인세차감전이익",
  "ifrs-full:IncomeTaxExpenseContinuingOperations": "법인세비용",
  "ifrs-full:ProfitLoss": "당기순이익",
  "ifrs-full:ProfitLossAttributableToOwnersOfParent": "지배기업 소유주 귀속 순이익",
  "ifrs-full:BasicEarningsLossPerShare": "기본주당이익",
  "ifrs-full:CashFlowsFromUsedInOperatingActivities": "영업활동 현금흐름",
  "ifrs-full:CashFlowsFromUsedInInvestingActivities": "투자활동 현금흐름",
  "ifrs-full:CashFlowsFromUsedInFinancingActivities": "재무활동 현금흐름",
  "ifrs-full:IncreaseDecreaseInCashAndCashEquivalents": "현금 증감",
};

export interface XbrlFact {
  tag: string;
  contextRef: string;
  unitRef?: string;
  /** 단위 정의에서 읽은 표준 측정 단위. null은 정의를 해석할 수 없는 경우다. */
  unit?: string | null;
  decimals?: string;
  value: string;
}

export interface XbrlContext {
  id: string;
  /** 해당 문서의 기준 법인과 식별 체계까지 일치하는지 나타낸다. */
  matchesEntity?: boolean;
  consolidated: boolean | null;
  dimensionCount: number;
  periodType: "instant" | "duration";
  instant?: string;
  startDate?: string;
  endDate?: string;
  periodBucket: "current" | "prior" | "priorPrior" | null;
  pointType: "instant" | "duration";
}

export interface XbrlData {
  facts: XbrlFact[];
  contexts: Map<string, XbrlContext>;
  labels: Map<string, string>;
  entityId: string | null;
  taxonomy?: XbrlTaxonomy;
  /** DOM 파싱 중 누적된 경고·에러 메시지. 빈 결과와 파싱 실패를 구분하기 위함. */
  parseWarnings?: string[];
}

export interface RoleInfo {
  roleUri: string;
  statementType: "BS" | "IS" | "CI" | "SE" | "CF" | null;
  fs_div: "consolidated" | "separate" | null;
}

export interface PresentationNode {
  tag: string;
  depth: number;
  order: number;
  parent: string | null;
}

export interface RolePresentation {
  info: RoleInfo;
  nodes: PresentationNode[];
}

export interface CalcRelation {
  parent: string;
  child: string;
  weight: number;
  /** 계산 관계의 십진 가중치를 반올림하기 전 원문. */
  weight_text?: string;
  order: number;
  order_text?: string;
  priority?: number;
  use?: "optional" | "prohibited";
  /** 동등성에 영향을 주는 추가 속성. 접두사 대신 네임스페이스와 지역 이름을 사용한다. */
  attributes?: Record<string, string>;
}

export interface RoleCalculation {
  info: RoleInfo;
  relations: CalcRelation[];
}

export interface XbrlTaxonomy {
  presentations: RolePresentation[];
  calculations: RoleCalculation[];
}

export interface StatementRow {
  tag: string;
  label: string;
  depth?: number;
  current: number | null;
  prior: number | null;
  priorPrior: number | null;
  units?: Partial<Record<PeriodBucket, string>>;
  /** 숫자 필드를 유지하고 정밀도 손실이 가능한 큰 정수와 소수는 십진 문자열로도 제공한다. */
  exact_values?: Partial<Record<PeriodBucket, string>>;
}

export interface StatementTable {
  /** 중간보고서는 전기말 재무상태표와 전년 동기 손익계산서의 종료일이 다를 수 있다. */
  periods?: Statements["periods"];
  rows: StatementRow[];
}

export interface CalcViolation {
  parent: string;
  parent_label: string;
  expected: number;
  actual: number;
  diff: number;
  /** 기재액이 0이거나 백분율이 숫자 범위를 벗어나면 비율은 null이다. */
  ratio: number | null;
  unit?: string;
  exact_values?: { actual: string; expected: string; diff: string };
  period: "current" | "prior" | "priorPrior";
  /** 상위 periods와 날짜가 다를 수 있어 실제 합계의 기준일 또는 기간을 함께 둔다. */
  dates?: { start?: string; end?: string };
}

export interface Statements {
  periods: {
    current: { end?: string; start?: string } | null;
    prior: { end?: string; start?: string } | null;
    priorPrior: { end?: string; start?: string } | null;
  };
  fs_div: "consolidated" | "separate";
  mode: "whitelist" | "full";
  statements: {
    BS?: StatementTable;
    IS?: StatementTable;
    CF?: StatementTable;
  };
  validations?: CalcViolation[];
  /** 하위 항목이 모두 있어 실제로 대조한 합계 수. 0 이면 validations 가 비어도 "일치" 가 아니다. */
  validation_count?: number;
  /** 같은 합계와 기간에 여러 문제가 있으면 첫 번째 제외 사유만 집계한다. */
  validation_skipped?: Partial<Record<SkipReason, number>>;
}

// ── ZIP extraction ─────────────────────────────────────

export async function extractXbrlFilesFromZip(zipBuf: Buffer): Promise<Map<string, string>> {
  const entries = await safeUnzipToMemory(zipBuf, {
    filter: (name) => /\.(xbrl|xml|xsd)$/i.test(name),
  });
  const out = new Map<string, string>();
  for (const e of entries) {
    if (out.has(e.name)) throw new Error("XBRL ZIP에 같은 경로의 파일이 여러 개 있습니다.");
    out.set(e.name, e.data.toString("utf8"));
  }
  return out;
}

// ── Instance parsing ───────────────────────────────────

const INSTANCE_NS = "http://www.xbrl.org/2003/instance";
const LINKBASE_NS = "http://www.xbrl.org/2003/linkbase";
const XLINK_NS = "http://www.w3.org/1999/xlink";

const isInstanceNode = (node: any, name: string) =>
  node.namespaceURI === INSTANCE_NS && node.localName === name;

/**
 * 사업보고서는 CFY2024eFY·CFY2024dFY, 1분기·반기·3분기는 FQ·HY·TQ 에 A(누적)나 Q(석 달)를 단다.
 * 접미사 없는 PFY2024eHY 는 전기말 잔액이고, PFY2024dHY 는 전기 한 해 전체라 중간보고서의 비교 기간이 아니다.
 */
const CONTEXT_ID_PREFIX_RE = /^(BPFY|PFY|CFY)\d+([ed])(FY|(?:FQ|HY|TQ)[AQ]?)(?:_(.+))?$/;

/** context id 에서 period bucket + pointType 추정. */
function classifyContextId(id: string): {
  periodBucket: XbrlContext["periodBucket"];
  pointType: "instant" | "duration";
  axisTail: string | null;
} {
  const m = CONTEXT_ID_PREFIX_RE.exec(id);
  if (!m) return { periodBucket: null, pointType: "duration", axisTail: null };
  const [, prefix, type, term, tail] = m;
  const periodBucket = type === "d" && /^(?:FQ|HY|TQ)$/.test(term) ? null
    : prefix === "CFY" ? "current" : prefix === "PFY" ? "prior" : "priorPrior";
  return {
    periodBucket,
    pointType: type === "e" ? "instant" : "duration",
    axisTail: tail ?? null,
  };
}

/** axisTail 이 ConsolidatedMember/SeparateMember "만" 있으면 재무제표 본체 context. */
function classifyConsolidation(axisTail: string | null): {
  consolidated: boolean | null;
  dimensionCount: number;
} {
  if (!axisTail) return { consolidated: null, dimensionCount: 0 };
  const parts = axisTail.split("_");
  const joined = axisTail;
  const hasConsolidated = /ifrs-full_ConsolidatedMember/.test(joined);
  const hasSeparate = /ifrs-full_SeparateMember/.test(joined);
  const axisMatches = axisTail.match(/Axis/g) ?? [];
  const dimensionCount = axisMatches.length;
  if (hasConsolidated) return { consolidated: true, dimensionCount };
  if (hasSeparate) return { consolidated: false, dimensionCount };
  return { consolidated: null, dimensionCount };
}

/** 서로 다른 단위 ID가 동일한 측정 단위를 가리킬 수 있다. 통화와 주당 단위를 구분한다. */
function parseUnit(unit: any): string | null {
  const children = (node: any) => Array.from<any>(node.childNodes).filter((n) => n.nodeType === 1);
  const product = (nodes: any[]): string | null => {
    if (!nodes.length) return null;
    const parts: string[] = [];
    for (const node of nodes) {
      if (!isInstanceNode(node, "measure")) return null;
      const name = (node.textContent ?? "").trim();
      const match = /^(?:([^:\s]+):)?([A-Z]{3}|shares|pure)$/.exec(name);
      if (!match) return null;
      const ns = node.lookupNamespaceURI(match[1] ?? null);
      const currency = /^[A-Z]{3}$/.test(match[2]);
      if (ns !== (currency ? "http://www.xbrl.org/2003/iso4217" : "http://www.xbrl.org/2003/instance")) {
        return null;
      }
      parts.push(match[2]);
    }
    return parts.sort().join("·");
  };
  const parts = children(unit);
  if (parts.length !== 1 || !isInstanceNode(parts[0], "divide")) return product(parts);
  const sides = children(parts[0]);
  if (sides.length !== 2 || !isInstanceNode(sides[0], "unitNumerator")
      || !isInstanceNode(sides[1], "unitDenominator")) return null;
  const numerator = product(children(sides[0]));
  const denominator = product(children(sides[1]));
  return numerator && denominator ? numerator + "/" + denominator : null;
}

export function parseInstance(xml: string): {
  facts: XbrlFact[];
  contexts: Map<string, XbrlContext>;
  entityId: string | null;
  errors: string[];
} {
  const errors: string[] = [];
  const doc = new DOMParser({
    onError: (_level: string, msg: string) => errors.push(msg),
  }).parseFromString(xml, "text/xml");

  const contexts = new Map<string, XbrlContext>();
  let entityId: string | null = null;
  let entityScheme: string | null = null;
  const identifiers = new Map<string, { value: string; scheme: string } | null>();

  // context 추출
  const ctxEls = doc.getElementsByTagNameNS(INSTANCE_NS, "context");
  for (let i = 0; i < ctxEls.length; i++) {
    const el = ctxEls[i] as any;
    const id = el.getAttribute("id");
    if (!id) continue;

    const ids = el.getElementsByTagNameNS(INSTANCE_NS, "identifier");
    const identifier = ids.length === 1 ? ids[0] : null;
    const value = identifier?.textContent?.trim();
    const scheme = identifier?.getAttribute("scheme")?.trim();
    // 같은 context ID가 여러 번 선언되면 어느 법인의 값인지 확정할 수 없다.
    identifiers.set(id, value && scheme && !identifiers.has(id) ? { value, scheme } : null);

    const periodEl = el.getElementsByTagNameNS(INSTANCE_NS, "period")[0] as any;
    if (!periodEl) continue;

    const instantEl = periodEl.getElementsByTagNameNS(INSTANCE_NS, "instant")[0] as any;
    const startEl = periodEl.getElementsByTagNameNS(INSTANCE_NS, "startDate")[0] as any;
    const endEl = periodEl.getElementsByTagNameNS(INSTANCE_NS, "endDate")[0] as any;

    const periodType = instantEl ? "instant" : "duration";
    const classified = classifyContextId(id);
    const cons = classifyConsolidation(classified.axisTail);

    contexts.set(id, {
      id,
      consolidated: cons.consolidated,
      dimensionCount: cons.dimensionCount,
      periodType,
      instant: instantEl?.textContent?.trim(),
      startDate: startEl?.textContent?.trim(),
      endDate: endEl?.textContent?.trim(),
      periodBucket: classified.periodBucket,
      pointType: classified.pointType,
    });
  }

  const units = new Map<string, string | null>();
  const unitEls = doc.getElementsByTagNameNS(INSTANCE_NS, "unit");
  for (let i = 0; i < unitEls.length; i++) {
    const el = unitEls[i];
    const id = el.getAttribute("id");
    if (id) units.set(id, units.has(id) ? null : parseUnit(el));
  }

  // 첫 유효 식별자를 기준으로 정한다. 순서가 앞선 식별자 누락 행도 함께 거른다.
  for (const [id, ctx] of contexts) {
    const identifier = identifiers.get(id);
    if (!identifier) {
      ctx.matchesEntity = false;
      continue;
    }
    if (!entityId) {
      entityId = identifier.value;
      entityScheme = identifier.scheme;
    }
    ctx.matchesEntity = entityId === identifier.value && entityScheme === identifier.scheme;
  }

  // fact 추출 — xbrli:xbrl 루트 직접 자식 중 context/unit 이 아닌 것들
  const facts: XbrlFact[] = [];
  const root = doc.documentElement as any;
  const children = root?.childNodes;
  if (children) {
    for (let i = 0; i < children.length; i++) {
      const node = children[i];
      if (!node || node.nodeType !== 1) continue; // ELEMENT_NODE
      const el = node as any;
      const name: string = el.nodeName ?? el.tagName ?? "";
      if (!name || el.namespaceURI === INSTANCE_NS || el.namespaceURI === LINKBASE_NS) {
        continue;
      }
      const contextRef = el.getAttribute("contextRef");
      if (!contextRef) continue;
      const value = (el.textContent ?? "").trim();
      const unitRef = el.getAttribute("unitRef")?.trim() || undefined;
      facts.push({
        tag: name,
        contextRef,
        unitRef,
        unit: unitRef ? units.get(unitRef) ?? null : null,
        decimals: el.getAttribute("decimals") ?? undefined,
        value,
      });
    }
  }

  return { facts, contexts, entityId, errors };
}

// ── Label parsing ──────────────────────────────────────

const LABEL_ID_RE = /^Label_label_(.+?)(?:_ko|_en)?(?:_\d+)?$/;

export function parseLabels(xml: string): Map<string, string> {
  const errors: string[] = [];
  const doc = new DOMParser({
    onError: (_level: string, msg: string) => errors.push(msg),
  }).parseFromString(xml, "text/xml");
  const labels = new Map<string, string>();
  const labelEls = doc.getElementsByTagNameNS(LINKBASE_NS, "label");
  for (let i = 0; i < labelEls.length; i++) {
    const el = labelEls[i] as any;
    const role = el.getAttributeNS(XLINK_NS, "role");
    if (role && role !== "http://www.xbrl.org/2003/role/label") continue;
    const id = el.getAttribute("id") ?? el.getAttributeNS(XLINK_NS, "label");
    if (!id) continue;
    const m = LABEL_ID_RE.exec(id);
    if (!m) continue;
    // m[1] 예: "ifrs-full_Assets" → "ifrs-full:Assets"
    const rawTag = m[1];
    const idx = rawTag.indexOf("_");
    if (idx < 0) continue;
    const tag = `${rawTag.substring(0, idx)}:${rawTag.substring(idx + 1)}`;
    const text = (el.textContent ?? "").trim();
    if (!text) continue;
    if (!labels.has(tag)) labels.set(tag, text); // 첫 primary 만 채택
  }
  return labels;
}

// ── Linkbase (presentation / calculation) ──────────────

// DART role URI 패턴: role-D{업종}{major}{4digits}{연결여부}
//   일반: role-D210000   금융지주·카드: role-DX220000   은행: role-DB220000
//   증권: role-DS220000  보험: role-DI220000            단일 포괄손익: role-D431410
// major: 2=BS, 3=IS, 4=CI, 5=CF, 6=SE. 마지막 자리: 0=consolidated, 5=separate.
const ROLE_RE = /role-D[A-Z]*(\d)\d{4}([05])(?!\d)/;

/** role URI → {statementType, fs_div}. 주석(D8xx)은 statementType 이 null 이다. */
export function classifyRole(roleUri: string): RoleInfo {
  const m = ROLE_RE.exec(roleUri);
  if (!m) return { roleUri, statementType: null, fs_div: null };
  const [, major, last] = m;
  const statementType: RoleInfo["statementType"] =
    major === "2" ? "BS" :
    major === "3" ? "IS" :
    major === "4" ? "CI" :
    major === "5" ? "CF" :
    major === "6" ? "SE" : null;
  const fs_div: RoleInfo["fs_div"] = last === "0" ? "consolidated" : "separate";
  return { roleUri, statementType, fs_div };
}

/** link:loc 엘리먼트들에서 xlink:label → tag 매핑. href="...#ifrs-full_Assets" → "ifrs-full:Assets". */
function parseLocsFromLink(linkEl: any): Map<string, string> {
  const out = new Map<string, string>();
  const locs = linkEl.getElementsByTagNameNS(LINKBASE_NS, "loc");
  for (let i = 0; i < locs.length; i++) {
    const loc = locs[i] as any;
    const label = loc.getAttributeNS(XLINK_NS, "label");
    const href = loc.getAttributeNS(XLINK_NS, "href") ?? "";
    if (!label) continue;
    const hashIdx = href.lastIndexOf("#");
    if (hashIdx < 0) continue;
    const frag = href.substring(hashIdx + 1);
    const us = frag.indexOf("_");
    if (us < 0) continue;
    const tag = `${frag.substring(0, us)}:${frag.substring(us + 1)}`;
    out.set(label, tag);
  }
  return out;
}

const MAX_PRESENTATION_DEPTH = 100; // 비정상 분류 체계에 따른 재귀 제한

export function parsePresentationLinkbase(xml: string): RolePresentation[] {
  const errors: string[] = [];
  const doc = new DOMParser({
    onError: (_l: string, m: string) => errors.push(m),
  }).parseFromString(xml, "text/xml");
  const out: RolePresentation[] = [];
  const links = doc.getElementsByTagNameNS(LINKBASE_NS, "presentationLink");
  for (let i = 0; i < links.length; i++) {
    const link = links[i] as any;
    const role = link.getAttributeNS(XLINK_NS, "role");
    if (!role) continue;
    const info = classifyRole(role);
    if (!info.statementType || !info.fs_div) continue;

    const locs = parseLocsFromLink(link);
    const arcs = link.getElementsByTagNameNS(LINKBASE_NS, "presentationArc");

    const children = new Map<string, { label: string; order: number }[]>();
    const isChild = new Set<string>();
    for (let j = 0; j < arcs.length; j++) {
      const arc = arcs[j] as any;
      const arcrole = arc.getAttributeNS(XLINK_NS, "arcrole") ?? "";
      if (!/parent-child$/.test(arcrole)) continue;
      const from = arc.getAttributeNS(XLINK_NS, "from");
      const to = arc.getAttributeNS(XLINK_NS, "to");
      const order = parseFloat(arc.getAttribute("order") ?? "1");
      if (!from || !to) continue;
      let list = children.get(from);
      if (!list) { list = []; children.set(from, list); }
      list.push({ label: to, order });
      isChild.add(to);
    }

    const allFroms = new Set(children.keys());
    const roots = [...allFroms].filter((f) => !isChild.has(f));

    const nodes: PresentationNode[] = [];
    const visited = new Set<string>();
    const visit = (label: string, parentTag: string | null, depth: number, order: number) => {
      if (visited.has(label) || depth > MAX_PRESENTATION_DEPTH) return;
      visited.add(label);
      const tag = locs.get(label);
      if (tag) nodes.push({ tag, depth, order, parent: parentTag });
      const ch = children.get(label);
      if (!ch) return;
      ch.sort((a, b) => a.order - b.order);
      for (const c of ch) visit(c.label, tag ?? parentTag, depth + (tag ? 1 : 0), c.order);
    };
    for (const r of roots) visit(r, null, 0, 0);

    out.push({ info, nodes });
  }
  return out;
}

export function parseCalculationLinkbase(xml: string): RoleCalculation[] {
  const errors: string[] = [];
  const doc = new DOMParser({
    onError: (_l: string, m: string) => errors.push(m),
  }).parseFromString(xml, "text/xml");
  const out: RoleCalculation[] = [];
  const links = doc.getElementsByTagNameNS(LINKBASE_NS, "calculationLink");
  for (let i = 0; i < links.length; i++) {
    const link = links[i] as any;
    const role = link.getAttributeNS(XLINK_NS, "role");
    if (!role) continue;
    const info = classifyRole(role);
    if (!info.statementType || !info.fs_div) continue;

    const locs = parseLocsFromLink(link);
    const arcs = link.getElementsByTagNameNS(LINKBASE_NS, "calculationArc");
    const relations: CalcRelation[] = [];
    for (let j = 0; j < arcs.length; j++) {
      const arc = arcs[j] as any;
      const arcrole = arc.getAttributeNS(XLINK_NS, "arcrole") ?? "";
      if (!/summation-item$/.test(arcrole)) continue;
      const from = arc.getAttributeNS(XLINK_NS, "from");
      const to = arc.getAttributeNS(XLINK_NS, "to");
      const weight_text = (arc.getAttribute("weight") ?? "").trim();
      const weight = Number(weight_text);
      const order_text = arc.hasAttribute("order") ? arc.getAttribute("order").trim() : "1";
      const order = Number(order_text);
      const rank = arc.hasAttribute("priority") ? arc.getAttribute("priority").trim() : "0";
      const priority = /^[+-]?\d+$/.test(rank) ? Number(rank) : NaN;
      const use = arc.hasAttribute("use") ? arc.getAttribute("use").trim() : "optional";
      const attributes: Record<string, string> = {};
      for (let k = 0; k < arc.attributes.length; k++) {
        const attr = arc.attributes[k];
        const ns = attr.namespaceURI ?? "";
        if (ns === XLINK_NS || ns === "http://www.w3.org/2000/xmlns/") continue;
        if (!ns && ["use", "priority", "order", "weight"].includes(attr.name)) continue;
        attributes[JSON.stringify([ns, attr.localName ?? attr.name])] = attr.value;
      }
      const parent = locs.get(from);
      const child = locs.get(to);
      if (!parent) continue;
      // 관계를 버리면 남은 자식만으로 합계가 완전하다고 오판한다.
      relations.push({ parent, child: child ?? "", weight, weight_text, order, order_text, priority, use, attributes });
    }
    if (relations.length > 0) out.push({ info, relations });
  }
  return out;
}

// ── Orchestration ──────────────────────────────────────

export async function parseXbrlZip(
  zipBuf: Buffer,
  opts: { loadTaxonomy?: boolean } = {},
): Promise<XbrlData> {
  const files = await extractXbrlFilesFromZip(zipBuf);

  // 인스턴스가 여럿이면 어느 법인의 계정과 계산 관계를 조합할지 결정할 수 없다.
  const instances = [...files].filter(([name]) => /\.xbrl$/i.test(name));
  if (instances.length !== 1) {
    throw new Error('XBRL 인스턴스가 ' + instances.length + '개입니다. 하나만 있는 ZIP이 필요합니다.');
  }
  const { facts, contexts, entityId, errors } = parseInstance(instances[0][1]);
  const labels = new Map<string, string>();
  const taxonomy: XbrlTaxonomy | undefined = opts.loadTaxonomy
    ? { presentations: [], calculations: [] } : undefined;
  for (const [name, content] of files) {
    if (/_lab-ko\.xml$/i.test(name)) {
      for (const [tag, label] of parseLabels(content)) {
        if (!labels.has(tag)) labels.set(tag, label);
      }
    } else if (taxonomy && /_pre\.xml$/i.test(name)) {
      for (const role of parsePresentationLinkbase(content)) taxonomy.presentations.push(role);
    } else if (taxonomy && /_cal\.xml$/i.test(name)) {
      // 여러 파일에 흩어진 같은 역할의 합산 관계와 금지 관계를 모두 모은 뒤 판정한다.
      for (const role of parseCalculationLinkbase(content)) taxonomy.calculations.push(role);
    }
  }

  const warnings: string[] = [];
  if (errors.length) warnings.push('XBRL 구문 오류 ' + errors.length + '건이 있어 해석한 항목을 확인해야 합니다.');
  if (!facts.length) warnings.push("XBRL 인스턴스에서 공시 항목을 읽지 못했습니다.");
  if (facts.length && ![...contexts.values()].some((ctx) => ctx.periodBucket)) {
    warnings.push("당기·전기를 알 수 있는 맥락이 없어 표를 만들지 못했습니다. format=raw 로 원본을 확인하세요.");
  }
  const excluded = [...contexts.values()].filter((ctx) => ctx.matchesEntity === false).length;
  if (excluded) warnings.push('식별자가 없거나 중복되거나 기준 법인과 다른 맥락 ' + excluded + '건을 제외했습니다.');
  const missing = facts.filter((fact) => !contexts.has(fact.contextRef)).length;
  if (missing) warnings.push('기간·법인 정보를 찾지 못한 항목 ' + missing + '건을 제외했습니다.');
  return { facts, contexts, labels, entityId, taxonomy, parseWarnings: warnings.length ? warnings : undefined };
}

// ── Statement building ─────────────────────────────────

function resolveLabel(tag: string, labels: Map<string, string>): string {
  const fromFile = labels.get(tag);
  if (fromFile) return fromFile;
  const fallback = KO_FALLBACK[tag];
  if (fallback) return fallback;
  return tag;
}

type PeriodBucket = keyof Statements["periods"];
const BUCKETS: PeriodBucket[] = ["current", "prior", "priorPrior"];
// 원문·지수·소수 자릿수를 제한한 뒤에만 BigInt와 10의 거듭제곱을 만든다.
// 두 수를 곱한 뒤에도 소수 자릿수는 최대 648자리다.
const MAX_SCALE = 324;
type Decimal = { coefficient: bigint; scale: number; value: number };
const power10 = (places: number) => 10n ** BigInt(places);
const magnitude = (n: bigint) => n < 0n ? -n : n;

function parseDecimal(text: string): Decimal | null {
  if (text.length > 512) return null;
  const match = /^([+-]?)(?:(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d*))?|\.(\d+))(?:[eE]([+-]?\d+))?$/.exec(text);
  if (!match) return null;
  const exponent = Number(match[5] ?? 0);
  if (Math.abs(exponent) > MAX_SCALE) return null;
  const fraction = match[3] ?? match[4] ?? "";
  const digits = (match[2] ?? "").replace(/,/g, "") + fraction;
  let scale = fraction.length - exponent;
  let end = digits.length;
  while (scale > 0 && end && digits[end - 1] === "0") { end--; scale--; }
  if (!end) return { coefficient: 0n, scale: 0, value: 0 };
  const value = Number(text.replace(/,/g, ""));
  if (scale > MAX_SCALE || !Number.isFinite(value)) return null;
  let coefficient = BigInt(digits.slice(0, end));
  if (value === 0) return coefficient ? null : { coefficient: 0n, scale: 0, value: 0 };
  if (scale < 0) coefficient *= power10(-scale);
  return { coefficient: match[1] === "-" ? -coefficient : coefficient, scale: Math.max(0, scale), value };
}

function decimalText(coefficient: bigint, scale: number): string {
  if (!scale) return coefficient.toString();
  const digits = magnitude(coefficient).toString().padStart(scale + 1, "0");
  const fraction = digits.slice(-scale).replace(/0+$/, "");
  return (coefficient < 0n ? "-" : "") + digits.slice(0, -scale) + (fraction ? "." + fraction : "");
}

const SKIP_LABELS = {
  missing_value: "금액 또는 기준일 누락",
  conflicting_value: "중복 금액 충돌",
  unit_mismatch: "단위 불일치",
  unresolved_unit: "단위 미확인",
  unresolved_child: "하위 계정 연결 누락",
  invalid_weight: "가중치 오류",
  ambiguous_relation: "합산 관계 불명확",
  numeric_range: "수치 처리 범위 초과",
};
type SkipReason = keyof typeof SKIP_LABELS;
type Amount = Decimal & { instant: boolean; unit?: string | null; unitRef?: string };
type Cell = Amount | SkipReason;
type CoreIndex = Map<string, Partial<Record<PeriodBucket, Cell>>>;
type TableIndex = { idx: CoreIndex; periods: Statements["periods"] };
type CoreFacts = { BS: TableIndex; flow: TableIndex; periods: Statements["periods"] };

function emptyPeriods(): Statements["periods"] {
  return { current: null, prior: null, priorPrior: null };
}

function addAmount(idx: CoreIndex, tag: string, bucket: PeriodBucket, amount: Cell) {
  let row = idx.get(tag);
  if (!row) {
    row = {};
    idx.set(tag, row);
  }
  const prev = row[bucket];
  // 충돌이 확인된 칸은 뒤에 어느 금액이 다시 들어와도 풀지 않는다.
  if (typeof prev === "string") return;
  if (!prev || typeof amount === "string") row[bucket] = amount;
  else if (prev.unit !== amount.unit || (prev.unit === null && prev.unitRef !== amount.unitRef)) {
    row[bucket] = "unit_mismatch";
  } else if (prev.coefficient !== amount.coefficient || prev.scale !== amount.scale || prev.instant !== amount.instant) {
    row[bucket] = "conflicting_value";
  }
}

/** 시점과 기간의 날짜를 독립적으로 정하고, 각 표와 계산 검증이 같은 금액을 참조한다. */
function indexCoreFacts(
  data: XbrlData,
  opts: { fs_div: "consolidated" | "separate"; sections: ("BS" | "IS" | "CF")[] },
): CoreFacts {
  const want = opts.fs_div === "consolidated";
  const BS: TableIndex = { idx: new Map(), periods: emptyPeriods() };
  const flow: TableIndex = { idx: new Map(), periods: emptyPeriods() };
  const candidates: {
    tag: string;
    bucket: PeriodBucket;
    end: string;
    start?: string;
    instant: boolean;
    amount: Cell;
  }[] = [];
  for (const fact of data.facts) {
    const ctx = data.contexts.get(fact.contextRef);
    if (!ctx?.periodBucket || ctx.matchesEntity === false || ctx.dimensionCount > 1 || ctx.consolidated !== want) continue;
    const bucket = ctx.periodBucket;
    const instant = ctx.periodType === "instant";
    const end = instant ? ctx.instant : ctx.endDate;
    const start = instant ? undefined : ctx.startDate || undefined;
    const text = fact.value.trim();
    if (!end || !text) continue;
    const decimal = parseDecimal(text);
    // 문자열 주석은 기간 선택에 참여하지 않는다. 수치 범위를 벗어난 금액은 결측으로 둔다.
    if (!decimal && !/^[+-]?(?:\d[\d,]*(?:\.\d*)?|\.\d+)(?:[Ee][+-]?\d+)?$/.test(text)) continue;
    const unit = fact.unit ?? (fact.unitRef || fact.unit === null ? null : undefined);
    const amount: Cell = decimal ? { ...decimal, instant, unit, unitRef: fact.unitRef } : "numeric_range";
    candidates.push({ tag: fact.tag, bucket, end, start, instant, amount });

    // 최신 종료일이 같으면 분기보다 시작일이 이른 누적을 쓴다.
    const dates = instant ? BS.periods : flow.periods;
    const prev = dates[bucket];
    if (!prev?.end || end > prev.end || (end === prev.end && start && (!prev.start || start < prev.start))) {
      dates[bucket] = instant ? { end } : { end, start };
    }
  }

  for (const { tag, bucket, end, start, instant, amount } of candidates) {
    const balance = BS.periods[bucket];
    if (instant && end === balance?.end) addAmount(BS.idx, tag, bucket, amount);
    // 현금흐름표의 기말 현금은 전기말 재무상태표가 아니라 현금흐름 기간의 종료일에 맞춘다.
    // 한 열에 시점과 기간 중 하나만 있으면 종전처럼 그 자료를 두 표에서 사용할 수 있다.
    const period = flow.periods[bucket] ?? balance;
    if (period?.end === end && (instant || period.start === start)) {
      addAmount(flow.idx, tag, bucket, amount);
      if (!balance) addAmount(BS.idx, tag, bucket, amount);
    }
  }

  // 상위 periods는 단일 표의 날짜를 따르고, 두 종류가 함께 있으면 기존 최신 종료일을 유지한다.
  const periods = emptyPeriods();
  const wantBS = opts.sections.includes("BS");
  const wantFlow = opts.sections.some((s) => s !== "BS");
  for (const bucket of BUCKETS) {
    const balance = BS.periods[bucket] ?? flow.periods[bucket];
    const duration = flow.periods[bucket] ?? balance;
    BS.periods[bucket] = balance;
    flow.periods[bucket] = duration;
    periods[bucket] = wantBS && (!wantFlow || (balance?.end ?? "") > (duration?.end ?? "")) ? balance : duration;
  }
  return { BS, flow, periods };
}

function makeTable(
  index: TableIndex,
  nodes: { tag: string; depth?: number }[],
  labels: Map<string, string>,
): StatementTable {
  const rows: StatementRow[] = [];
  for (const { tag, depth } of nodes) {
    const values = index.idx.get(tag);
    if (!values || !BUCKETS.some((bucket) => typeof values[bucket] === "object")) continue;
    const row: StatementRow = {
      tag,
      label: resolveLabel(tag, labels),
      ...(depth === undefined ? {} : { depth }),
      current: null, prior: null, priorPrior: null,
    };
    for (const bucket of BUCKETS) {
      const cell = values[bucket];
      if (typeof cell !== "object") continue;
      row[bucket] = cell.value;
      if (cell.scale || !Number.isSafeInteger(cell.value)) {
        (row.exact_values ??= {})[bucket] = decimalText(cell.coefficient, cell.scale);
      }
      if (cell.unit !== undefined) (row.units ??= {})[bucket] = cell.unit ?? "단위 미확인";
    }
    rows.push(row);
  }
  return { periods: index.periods, rows };
}

export function buildStatements(
  data: XbrlData,
  opts: { fs_div: "consolidated" | "separate"; sections: ("BS" | "IS" | "CF")[] },
): Statements {
  const core = indexCoreFacts(data, opts);
  const tags = { BS: BS_TAGS, IS: IS_TAGS, CF: CF_TAGS };
  const statements: Statements["statements"] = {};
  for (const sec of opts.sections) {
    const index = sec === "BS" ? core.BS : core.flow;
    statements[sec] = makeTable(index, tags[sec].map((tag) => ({ tag })), data.labels);
  }
  return { periods: core.periods, fs_div: opts.fs_div, mode: "whitelist", statements };
}

// ── Full (taxonomy-driven) statement builder ───────────

const SECTION_ROLE: Record<"BS" | "IS" | "CF", RoleInfo["statementType"][]> = {
  BS: ["BS"],
  IS: ["IS", "CI"], // IS 없으면 CI(포괄손익) 로 폴백
  CF: ["CF"],
};

/** 같은 역할의 표시 파일에서 나뉜 하위 트리를 계정 태그로 다시 잇는다. */
function joinPresentation(parts: RolePresentation[]): PresentationNode[] {
  if (parts.length === 1) return parts[0].nodes;
  const children = new Map<string | null, Map<string, PresentationNode>>();
  const nested = new Set<string>();
  for (const { nodes } of parts) {
    for (const node of nodes) {
      if (node.parent !== null) nested.add(node.tag);
      let siblings = children.get(node.parent);
      if (!siblings) {
        siblings = new Map();
        children.set(node.parent, siblings);
      }
      const prev = siblings.get(node.tag);
      if (!prev || node.order < prev.order) siblings.set(node.tag, node);
    }
  }

  // 다른 파일에서 부모가 확인된 계정은 최상단에 한 번 더 표시하지 않는다.
  for (const tag of nested) children.get(null)?.delete(tag);
  const result: PresentationNode[] = [];
  const visit = (parent: string | null, depth: number) => {
    const siblings = children.get(parent);
    if (!siblings || depth > MAX_PRESENTATION_DEPTH) return;
    children.delete(parent); // 여러 경로로 만난 하위 트리는 한 번만 펼친다.
    const ordered = [...siblings.values()].sort((a, b) =>
      a.order - b.order || (a.tag < b.tag ? -1 : a.tag > b.tag ? 1 : 0));
    for (const node of ordered) {
      result.push({ ...node, depth });
      visit(node.tag, depth + 1);
    }
  };
  visit(null, 0);
  return result;
}

/** presentation linkbase 트리를 기반으로 full 재무제표 구성. 원본 항목 순서/계층 보존. */
export function buildStatementsFull(
  data: XbrlData,
  opts: { fs_div: "consolidated" | "separate"; sections: ("BS" | "IS" | "CF")[] },
): Statements {
  if (!data.taxonomy) {
    throw new Error("buildStatementsFull requires taxonomy — parse with loadTaxonomy:true");
  }
  const core = indexCoreFacts(data, opts);

  function pickPresentation(sec: "BS" | "IS" | "CF"): RolePresentation | null {
    const wantTypes = SECTION_ROLE[sec];
    // 표 종류와 연결 구분이 같아도 첫 번째 역할과 URI가 다른 표는 섞지 않는다.
    for (const t of wantTypes) {
      const hit = data.taxonomy!.presentations.find(
        (p) => p.info.statementType === t && p.info.fs_div === opts.fs_div,
      );
      if (hit) {
        const parts = data.taxonomy!.presentations.filter((p) => p.info.roleUri === hit.info.roleUri);
        return { info: hit.info, nodes: joinPresentation(parts) };
      }
    }
    return null;
  }

  const statements: Statements["statements"] = {};
  for (const sec of opts.sections) {
    const pres = pickPresentation(sec);
    if (pres) statements[sec] = makeTable(sec === "BS" ? core.BS : core.flow, pres.nodes, data.labels);
  }

  // 공시 단위로 차이가 5 이상이며 기재액 대비 0.1% 이상인 합계를 보고한다.
  const { violations, checked, skipped } = validateCalculations(data, core, opts.fs_div);

  return {
    periods: core.periods,
    fs_div: opts.fs_div,
    mode: "full",
    statements,
    validations: violations,
    validation_count: checked,
    validation_skipped: skipped,
  };
}

/** 동일한 역할·상위 계정 안에서 XBRL 2.1 §3.5.3.9.7의 동등 관계만 우선순위로 정리한다. */
function effectiveRelations(relations: CalcRelation[]): CalcRelation[] | SkipReason {
  const winners = new Map<string, CalcRelation>();
  for (const rel of relations) {
    if (!rel.child) return "unresolved_child";
    const weight = parseDecimal(rel.weight_text ?? String(rel.weight));
    if (!weight?.coefficient) return "invalid_weight";
    const order = parseDecimal(rel.order_text ?? String(rel.order ?? 1));
    const priority = rel.priority ?? 0;
    if (!order || !Number.isSafeInteger(priority)
        || (rel.use !== undefined && rel.use !== "optional" && rel.use !== "prohibited")) {
      return "ambiguous_relation";
    }
    const attrs = Object.entries(rel.attributes ?? {}).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
    const key = JSON.stringify([rel.child, decimalText(weight.coefficient, weight.scale),
      decimalText(order.coefficient, order.scale), attrs]);
    const prev = winners.get(key);
    if (!prev || priority > (prev.priority ?? 0)
        || (priority === (prev.priority ?? 0) && rel.use === "prohibited")) {
      winners.set(key, rel);
    }
  }
  const active = new Map<string, CalcRelation>();
  for (const rel of winners.values()) {
    if (rel.use === "prohibited") continue;
    // 서로 다른 동등 그룹의 우선순위는 비교하지 않는다. 같은 자식을 임의로 두 번 더하지 않는다.
    if (active.has(rel.child)) return "ambiguous_relation";
    active.set(rel.child, rel);
  }
  return [...active.values()];
}

function validateCalculations(
  data: XbrlData,
  core: CoreFacts,
  fs_div: "consolidated" | "separate",
) {
  const skipped: Partial<Record<SkipReason, number>> = {};
  const skip = (reason: SkipReason) => { skipped[reason] = (skipped[reason] ?? 0) + 1; };
  const out: CalcViolation[] = [];
  let checked = 0;
  // 같은 합계가 여러 표에 나온다(당기순이익은 손익·자본변동·현금흐름표). 표마다 따로 더해야
  // 하위 항목이 겹쳐 더해지지 않는다.
  const byParent = new Map<string, { table: TableIndex; parent: string; rels: CalcRelation[] }>();
  for (const rc of data.taxonomy?.calculations ?? []) {
    if (rc.info.fs_div !== fs_div) continue;
    const table = rc.info.statementType === "BS" ? core.BS : core.flow;
    for (const rel of rc.relations) {
      const key = `${rc.info.roleUri} ${rel.parent}`;
      let group = byParent.get(key);
      if (!group) { group = { table, parent: rel.parent, rels: [] }; byParent.set(key, group); }
      group.rels.push(rel);
    }
  }
  for (const { table, parent, rels: raw } of byParent.values()) {
    const { idx } = table;
    const rels = effectiveRelations(raw);
    if (!rels.length) continue; // 모두 금지된 관계라면 합산할 자식도 없다.
    for (const period of BUCKETS) {
      const total = idx.get(parent)?.[period];
      if (typeof rels === "string") {
        if (total) skip(rels);
        continue;
      }
      if (!total) {
        if (rels.some((r) => idx.get(r.child)?.[period] !== undefined)) skip("missing_value");
        continue;
      }
      if (typeof total === "string") { skip(total); continue; }
      if (total.unit === null) { skip("unresolved_unit"); continue; }

      let scale = total.scale;
      let sum = 0n;
      let reason: SkipReason | undefined;
      for (const r of rels) {
        const child = idx.get(r.child)?.[period];
        if (typeof child === "string") { reason = child; break; }
        if (!child || child.instant !== total.instant) { reason = "missing_value"; break; }
        if (child.unit === null) { reason = "unresolved_unit"; break; }
        if (child.unit !== total.unit) { reason = "unit_mismatch"; break; }
        const weight = parseDecimal(r.weight_text ?? String(r.weight));
        if (!weight?.coefficient) { reason = "invalid_weight"; break; }
        const places = child.scale + weight.scale;
        if (places > scale) {
          sum *= power10(places - scale);
          scale = places;
        }
        sum += child.coefficient * weight.coefficient * power10(scale - places);
      }
      if (reason) { skip(reason); continue; }

      const actual = total.coefficient * power10(scale - total.scale);
      const diff = actual - sum;
      const expected = Number(decimalText(sum, scale));
      const difference = Number(decimalText(diff, scale));
      if (!Number.isFinite(expected) || !Number.isFinite(difference)
          || (sum !== 0n && expected === 0) || (diff !== 0n && difference === 0)) {
        skip("numeric_range");
        continue;
      }
      // 임계값 판정도 같은 자릿수의 정수끼리 한다. 기재액이 0이면 절대 차이만 비교한다.
      if (magnitude(diff) < 5n * power10(scale) || magnitude(diff) * 1000n < magnitude(actual)) {
        checked++;
        continue;
      }
      const ratio = actual === 0n ? null : difference / Math.abs(total.value);
      checked++;
      out.push({
        parent,
        parent_label: resolveLabel(parent, data.labels),
        expected,
        actual: total.value,
        diff: difference,
        ratio: ratio !== null && Number.isFinite(ratio * 100) ? ratio : null,
        unit: total.unit,
        exact_values: {
          actual: decimalText(actual, scale),
          expected: decimalText(sum, scale),
          diff: decimalText(diff, scale),
        },
        period,
        dates: total.instant ? { end: table.periods[period]?.end } : table.periods[period] ?? undefined,
      });
    }
  }
  return { violations: out, checked, skipped };
}

// ── Markdown rendering ─────────────────────────────────

function fmt(n: number | null, exact?: string): string {
  if (n == null) return "-";
  if (exact === undefined) return n.toLocaleString("ko-KR");
  const [integer, fraction] = exact.split(".");
  const sign = integer.startsWith("-") ? "-" : "";
  return sign + BigInt(integer.slice(sign.length)).toLocaleString("ko-KR") + (fraction ? "." + fraction : "");
}

function formatPeriod(dates: { start?: string; end?: string } | null | undefined, fallback: string): string {
  if (!dates?.end) return fallback;
  return dates.start ? `${dates.start} ~ ${dates.end}` : dates.end;
}

/** 원화는 머리말에 한 번만 적는다. 칸마다 적으면 전체 계정 표가 10% 넘게 길어진다. */
const WON = "KRW";

function renderTable(title: string, table: StatementTable, fallback: Statements["periods"]): string {
  const periods = table.periods ?? fallback;
  const headers = BUCKETS.map((bucket, i) => formatPeriod(periods[bucket], ["당기", "전기", "전전기"][i]));
  const lines: string[] = [
    `## ${title}`,
    "",
    `| 계정과목 | ${headers.join(" | ")} |`,
    "| --- | ---: | ---: | ---: |",
  ];
  for (const r of table.rows) {
    const indent = r.depth && r.depth > 0 ? "&nbsp;".repeat(r.depth * 2) + " " : "";
    const amounts = BUCKETS.map((bucket) => {
      const number = fmt(r[bucket], r.exact_values?.[bucket]);
      const unit = r.units?.[bucket];
      return r[bucket] == null || unit === WON ? number : number + " " + (unit ?? "단위 미확인");
    });
    lines.push(`| ${indent}${r.label} | ${amounts.join(" | ")} |`);
  }
  return lines.join("\n");
}

function renderValidations(vs: CalcViolation[], checked: number, skipped: Statements["validation_skipped"]): string {
  const lines = ["## 계산 검증", ""];
  const reasons = (Object.keys(skipped ?? {}) as SkipReason[])
    .map((key) => `${SKIP_LABELS[key]} ${skipped![key]}건`);
  if (!checked) lines.push("대조할 수 있는 합계가 없습니다 (calculation linkbase 기준).");
  else if (!vs.length) {
    lines.push(`${reasons.length ? "" : "✅ "}합계 ${checked}건 대조, 기준을 충족하는 차이 없음.`);
  } else {
    lines.push(`⚠️ 합계 ${checked}건 대조, ${vs.length}건 불일치.`);
  }
  if (checked) lines.push("불일치 기준은 공시 단위로 절대 차이 5 이상이며 기재액 대비 0.1% 이상입니다. 기재액이 0이면 절대 차이만 봅니다.");
  if (reasons.length) lines.push("검증 제외 · " + reasons.join(", "));
  if (!vs.length) return lines.join("\n");
  lines.push("", "| 계정 | 기간 | 기재값 | 합산기대값 | 차이 | 비율 | 단위 |");
  lines.push("| --- | --- | ---: | ---: | ---: | ---: | --- |");
  for (const v of vs.slice(0, 20)) {
    const exact = v.exact_values;
    const ratio = v.actual === 0 || v.ratio === null ? "—" : (v.ratio * 100).toFixed(2) + "%";
    lines.push(
      `| ${v.parent_label} | ${formatPeriod(v.dates, v.period)} | ${fmt(v.actual, exact?.actual)} | ${fmt(v.expected, exact?.expected)} | ${fmt(v.diff, exact?.diff)} | ${ratio} | ${v.unit ?? "미확인"} |`,
    );
  }
  if (vs.length > 20) lines.push(`| ...(+${vs.length - 20}건) | | | | | | |`);
  return lines.join("\n");
}

export function renderMarkdown(st: Statements): string {
  const parts: string[] = [];
  const modeLabel = st.mode === "full" ? "full" : "whitelist";
  parts.push(
    `# 재무제표 (${st.fs_div === "consolidated" ? "연결" : "별도"}, ${modeLabel})`,
    "",
    "※ 단위 표시가 없는 금액은 원(KRW)입니다. 다른 단위와 확인하지 못한 단위는 숫자 옆에 표시합니다. 모든 기간의 값을 확인할 수 없는 계정은 생략합니다.",
    "",
  );
  if (st.statements.BS) parts.push(renderTable("재무상태표 (BS)", st.statements.BS, st.periods), "");
  if (st.statements.IS)
    parts.push(renderTable("손익계산서 (IS)", st.statements.IS, st.periods), "");
  if (st.statements.CF)
    parts.push(renderTable("현금흐름표 (CF)", st.statements.CF, st.periods), "");
  if (st.validations) parts.push(renderValidations(st.validations, st.validation_count ?? 0, st.validation_skipped), "");
  return parts.join("\n");
}
