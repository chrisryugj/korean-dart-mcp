/**
 * DART 원문 XML → 마크다운 변환기
 *
 * DART 전용 마크업(`dart4.xsd`) 은 공개 표준이 아니지만 구조가 단순해서
 * 주요 태그만 대응해도 LLM 이 읽을 수 있는 수준의 마크다운을 만들 수 있다.
 *
 * 지원 태그:
 *   DOCUMENT / BODY                       → 루트
 *   COVER-TITLE / DOCUMENT-NAME           → # 제목
 *   SECTION-1/2/3                         → 하위 TITLE 의 heading level 제어
 *   TITLE                                 → ##/###/#### (상위 SECTION 깊이에 따라)
 *   TABLE, THEAD, TBODY, TR, TH, TD, TU  → 마크다운 테이블
 *   TE                                    → 표 셀 (재무제표 본문, 계정코드 ACODE 를 단 TD)
 *   P                                     → 단락
 *   PGBRK                                 → 수평선
 *   A                                     → 인라인 텍스트 (href 없음)
 *   IMAGE/IMG                             → 제거
 *   LIBRARY                               → 컨테이너 (감사보고서·재무제표 본문을 감싼다, 자식 그대로 변환)
 *   SUMMARY/EXTRACTION                    → 메타 제거
 *   COLGROUP/COL                          → 제거 (스타일 전용)
 *   나머지 (SPAN, COMPANY-NAME 등)         → 텍스트만 유지
 *
 * 병합 셀(COLSPAN/ROWSPAN) 은 마크다운이 지원하지 않으므로 격자로 펼친다 — 글은 첫 칸, 덮인 칸은 빈칸.
 *
 * 타입 주석: 본 프로젝트 tsconfig 에 DOM lib 이 없어 xmldom 의 Node/Element 전역이 없다.
 *            duck-typing 으로 any 처리.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

import { DOMParser } from "@xmldom/xmldom";

const SKIP_TAGS = new Set([
  "SUMMARY",
  "EXTRACTION",
  "COLGROUP",
  "COL",
  "IMAGE",
  "IMG",
  "IMG-CAPTION",
  // LIBRARY 는 넣지 말 것 — 감사보고서·재무제표 4종 같은 본문을 감싸는 컨테이너다 (#3).
  "FORMULA-VERSION",
]);

// 거래소 공시는 HTML 이라 <br>, <meta …> 를 닫지 않는다.
const VOID_TAGS = new Set(["HR", "IMG", "INPUT", "LINK", "META"]);

const SECTION_DEPTH: Record<string, number> = {
  "SECTION-1": 2,
  "SECTION-2": 3,
  "SECTION-3": 4,
  "SECTION-4": 5,
};

export function dartXmlToMarkdown(xml: string): string {
  const sanitized = normalizeMarkup(xml);
  let doc: any;
  try {
    doc = new DOMParser({ onError: () => {} }).parseFromString(sanitized, "text/xml");
  } catch {
    return ""; // 부르는 쪽이 원문 길이와 견줘 알린다 (download_document 의 warning)
  }
  const root = doc?.documentElement;
  if (!root) return "";
  return convertNode(root, 1).replace(/\n{3,}/g, "\n\n").trim();
}

/**
 * XML 이 기본 선언하지 않는 HTML 명명 엔티티를 미리 푼다.
 *
 * DART 마크업은 HTML 계열이라 `&nbsp;` 로 칸을 맞춘다(공시 1건에서 332회 관측).
 * XML 파서는 이걸 **정의되지 않은 엔티티**로 보고 그대로 두기 때문에, 손대지 않으면
 * 마크다운 표 셀에 `과&nbsp;&nbsp;목` 같은 원문이 그대로 실려 나간다.
 */
function decodeHtmlEntities(xml: string): string {
  // 과거 유상증자 결정 문서의 &cr;도 칸을 나눈다. CDATA는 호출 전에 이미 가렸다.
  // XML 1.0에 없는 문자 번호는 DOM 파서가 제어 문자나 깨진 글자로 만들기 전에 표기 그대로 둔다.
  return xml.replace(/&(?:nbsp|cr);|&#(x[0-9a-fA-F]+|\d+);/g, (ref, digits?: string) => {
    if (!digits) return " ";
    const n = Number(digits[0] === "x" ? "0" + digits : digits);
    if (n === 9 || n === 10 || n === 13 || (n >= 0x20 && n <= 0xd7ff)
        || (n >= 0xe000 && n <= 0xfffd) || (n >= 0x10000 && n <= 0x10ffff)) return ref;
    return "&amp;" + ref.slice(1);
  });
}

// 첫 > 전에는 A<B 같은 라벨도 온다. > 뒤에는 다음 태그를 넘어가며
// 닫는 따옴표를 찾지 않는다. 병합 속성을 찾을 때는 문자열 끝도 경계다.
function quotedValue(quote: string): string {
  const nextTag = /[!?/]|[A-Za-z][\w-]*(?:\s|\/?>)/.source;
  return `${quote}[^${quote}>]*(?:>(?:[^${quote}<]|<(?!${nextTag}))*)?${quote}`;
}
const QUOTED_VALUE = String.raw`\s*(?:${quotedValue('"')}|${quotedValue("'")})(?=[\s/>]|$)`;
// 온전한 인용부가 없을 때만 등호 하나를 소비해 같은 구간을 여러 방식으로 나누지 않는다.
const ATTRS = `(?:[^<>=]|=${QUOTED_VALUE}|=(?!${QUOTED_VALUE}))*`;
const MARKUP = new RegExp(
  String.raw`<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<(?![!?])(?:(\/?)([A-Za-z][\w-]*)(${ATTRS})>)?`, "g",
);
// 라벨 안에 적힌 COLSPAN·ROWSPAN은 실제 병합 속성이 아니다.
const SPAN_OR_VALUE = new RegExp(String.raw`\s((?:COL|ROW)SPAN)\s*=\s*["']?(\d+)|=${QUOTED_VALUE}`, "gi");

/**
 * XML 해석기가 문서 전체를 포기하게 만드는 DART 원문의 두 가지 모양을 정리한다.
 *
 * 1. 글자로 쓰인 `<`: 게임 이름 `<BGMI>`, `<60k €)부문`, `<이사ㆍ감사>`. DART 는 `<COL></COL>` 처럼 빈 태그도
 *    따로 닫으므로, 문서 안에 닫는 태그가 있는 이름만 태그로 보고 나머지는 글로 바꾼다.
 * 2. 짝이 어긋난 따옴표: 영문 라벨이 `ENG="Other receivables and others""` 처럼 온다.
 *    변환에 쓰는 속성은 병합 칸뿐이라 COLSPAN·ROWSPAN 만 남긴다.
 */
export function normalizeMarkup(source: string): string {
  // CDATA와 주석에 적힌 태그는 거래소 HTML의 스타일·스크립트나 닫는 태그가 아니다.
  // CDATA를 먼저 가려야 본문에 쓰인 &nbsp;와 달리 그 안의 엔티티는 글자 그대로 남는다.
  const literals: string[] = [];
  const markup = source.replace(/<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>/g, (whole) =>
    whole.startsWith("<!--") ? "<!---->" : "<![CDATA[" + (literals.push(whole) - 1) + "]]>",
  );
  // 스스로 닫은 태그 또는 다음 같은 이름의 시작 태그를 넘어 본문까지 지우지 않는다.
  const xml = decodeHtmlEntities(markup).replace(
    /<(style|script)(?=[\s/>])[^<>]*?(?:\/\s*>|>(?:(?!<\1(?=[\s/>]))[\s\S])*?<\/\1\s*>)/gi, "",
  );
  const names = new Set(Array.from(xml.matchAll(/<\/([A-Za-z][\w-]*)\s*>/g), (m) => m[1].toUpperCase()));
  return xml.replace(
    MARKUP,
    (whole, slash = "", rawName = "", attrs = "") => {
      if (whole.startsWith("<![CDATA[")) return literals[Number(whole.slice(9, -3))];
      if (whole.startsWith("<!--")) return whole;
      const name = rawName.toUpperCase();
      if (name === "BR") return " ";
      const selfClosing = attrs.endsWith("/") || (VOID_TAGS.has(name) && !names.has(name)) ? "/" : "";
      if (!names.has(name) && !selfClosing) return "&lt;" + whole.slice(1);
      let spans = "";
      for (const [, key, value] of attrs.matchAll(SPAN_OR_VALUE)) {
        if (key) spans += ` ${key.toUpperCase()}="${value}"`;
      }
      return `<${slash}${name}${spans}${selfClosing}>`;
    },
  );
}

function convertNode(node: any, titleDepth: number): string {
  if (!node) return "";
  if (node.nodeType === 3 || node.nodeType === 4) {
    // 일반 텍스트와 CDATA
    return ((node.nodeValue ?? "") as string).replace(/[ \t]+/g, " ").replace(/\n+/g, " ");
  }
  if (node.nodeType !== 1) return ""; // Element 아니면 스킵 (comment 등)
  const tag = String(node.nodeName ?? "").toUpperCase();

  if (SKIP_TAGS.has(tag)) return "";

  if (tag === "COVER-TITLE" || tag === "DOCUMENT-NAME") {
    const t = inlineText(node);
    return t ? `\n# ${t}\n\n` : "";
  }
  if (tag === "TITLE") {
    const level = Math.min(6, Math.max(2, titleDepth));
    const t = inlineText(node);
    return t ? `\n${"#".repeat(level)} ${t}\n\n` : "";
  }
  if (SECTION_DEPTH[tag] !== undefined) {
    return renderChildren(node, SECTION_DEPTH[tag]);
  }
  if (tag === "P") {
    const t = inlineText(node);
    return t ? `${t}\n\n` : "";
  }
  if (tag === "PGBRK") {
    return "\n---\n\n";
  }
  if (tag === "TABLE") {
    return renderTable(node) + "\n";
  }
  if (tag === "TABLE-GROUP") {
    return renderChildren(node, titleDepth);
  }
  return renderChildren(node, titleDepth);
}

function renderChildren(el: any, titleDepth: number): string {
  let out = "";
  const children = el.childNodes;
  if (!children) return "";
  for (let i = 0; i < children.length; i++) {
    out += convertNode(children[i], titleDepth);
  }
  return out;
}

function inlineText(el: any, nested?: string[]): string {
  // 문단이나 표가 이어질 때만 나눈다. 인라인 태그로 나뉜 숫자·부호는 그대로 잇는다.
  let text = "";
  const visit = (node: any) => {
    if (node.nodeType === 3 || node.nodeType === 4) {
      text += node.nodeValue ?? "";
      return;
    }
    if (node.nodeType !== 1) return;
    const name = String(node.nodeName).toUpperCase();
    if (nested && name === "TABLE") {
      const table = renderTable(node);
      if (table) {
        const number = nested.length + 1;
        text += ` 〔하위 표 ${number}〕 `;
        nested.push(`〔하위 표 ${number}〕\n${table}`);
      }
      return;
    }
    const block = /^(P|DIV|LI|TR|TD|TH|TU|TE|CAPTION)$/.test(name);
    if (block) text += " ";
    for (let i = 0; i < node.childNodes.length; i++) visit(node.childNodes[i]);
    if (block) text += " ";
  };
  visit(el);
  return text.replace(/\s+/g, " ").trim();
}

function renderTable(table: any): string {
  const trs = collectByTag(table, "TR");
  const caption = collectByTag(table, "CAPTION").map((c) => inlineText(c)).filter(Boolean).join(" ");
  if (!trs.length) return caption;
  const nested: string[] = [];
  // 병합 칸(COLSPAN·ROWSPAN)은 격자로 펼친다 — 글은 첫 칸에, 덮인 칸은 빈칸. 안 펼치면 재무제표 머리 행
  // (과목 | 제10(당)기 COLSPAN=2 | 제9(전)기 COLSPAN=2 → 3칸)이 본문 행(5칸)보다 좁아, 뷰어가 넘치는 칸을
  // 버리고 당기 금액이 전기 머리 밑에 선다 (#3).
  // 한 칸의 병합 폭만큼 나머지 행도 늘어나므로 열 수와 빈칸을 포함한 전체 격자를 함께 제한한다.
  const maxColumns = Math.min(4096, Math.floor(1_000_000 / trs.length));
  const rows: string[][] = [];
  let covered: number[] = []; // 열마다 위 행의 ROWSPAN 이 이 행부터 더 덮는 행 수
  for (const tr of trs) {
    const kids = tr.childNodes;
    if (!kids) continue;
    const cells: any[] = [];
    for (let i = 0; i < kids.length; i++) {
      const c = kids[i];
      // TE: 재무제표 본문 셀(계정코드 ACODE 를 단 TD). 빠지면 TE 만으로 된 행이 통째로 사라진다 (#3).
      if (c.nodeType === 1 && /^(TD|TH|TU|TE)$/i.test(String(c.nodeName))) cells.push(c);
    }
    if (!cells.length) {
      // 통째로 병합에 가려진 빈 행도 ROWSPAN의 한 행을 소비한다.
      covered = covered.map((n) => Math.max(0, n - 1));
      continue;
    }
    const row: string[] = [];
    const next: number[] = [];
    const skipCovered = () => {
      while ((covered[row.length] ?? 0) > 0) {
        next[row.length] = covered[row.length] - 1;
        row.push("");
      }
    };
    for (const c of cells) {
      skipCovered();
      const colSpan = spanOf(c, "COLSPAN");
      if (row.length + colSpan > maxColumns) {
        // 폭을 잘라 뒤의 금액을 다른 열에 배치하지 않고 표 전체를 원문 순서대로 남긴다.
        return "[표가 커서 텍스트로 표시합니다.]\n" + inlineText(table);
      }
      const rowSpan = spanOf(c, "ROWSPAN");
      for (let k = 0; k < colSpan; k++) {
        next[row.length] = rowSpan - 1;
        row.push(k === 0 ? escapeCell(inlineText(c, nested)) : "");
      }
    }
    skipCovered();
    // 행 끝 너머에 떨어져 남은 덮인 칸도 이 행 몫을 줄인다(빈칸은 아래에서 너비를 맞추며 채운다).
    for (let col = row.length; col < covered.length; col++) {
      if ((covered[col] ?? 0) > 0) next[col] = covered[col] - 1;
    }
    covered = next;
    rows.push(row);
  }
  if (!rows.length) return caption;
  const width = rows.reduce((max, row) => Math.max(max, row.length), 0);
  const line = (r: string[]) => `| ${[...r, ...Array(width - r.length).fill("")].join(" | ")} |`;
  return [
    ...(caption ? [caption, ""] : []),
    `\n${line(rows[0])}`,
    `| ${Array(width).fill("---").join(" | ")} |`,
    ...rows.slice(1).map(line),
    ...nested.map((part) => "\n" + part),
  ].join("\n");
}

function spanOf(cell: any, attr: string): number {
  const n = parseInt(cell.getAttribute?.(attr) || cell.getAttribute?.(attr.toLowerCase()) || "1", 10);
  return n > 1 ? n : 1;
}

function collectByTag(parent: any, tag: string): any[] {
  const out: any[] = [];
  const walker = (el: any) => {
    const kids = el.childNodes;
    if (!kids) return;
    for (let i = 0; i < kids.length; i++) {
      const c = kids[i];
      if (c.nodeType === 1) {
        // 안쪽 표에는 별도의 행·열과 머리글이 있다. 바깥 표에 다시 넣지 않는다.
        const name = String(c.nodeName).toUpperCase();
        if (name === "TABLE") continue;
        if (name === tag) out.push(c);
        walker(c);
      }
    }
  };
  walker(parent);
  return out;
}

function escapeCell(s: string): string {
  return s.replace(/\|/g, "\\|").replace(/\n/g, " ");
}
