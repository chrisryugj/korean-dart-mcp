import { expect, it } from "vitest";
import type { ToolCtx } from "../tools/_helpers.js";
import { downloadDocumentTool } from "../tools/download-document.js";
import { dartXmlToMarkdown } from "./dart-xml.js";

/** XML 한 건을 담은, 압축하지 않은 ZIP */
function zipOf(text: string) {
  const xml = Buffer.from(text);
  const head = (sig: number, extra: number[]) => {
    const b = Buffer.alloc(26);
    b.writeUInt16LE(20, 0);
    b.writeUInt32LE(xml.length, 14);
    b.writeUInt32LE(xml.length, 18);
    b.writeUInt16LE(5, 22);
    const s = Buffer.alloc(4);
    s.writeUInt32LE(sig);
    return Buffer.concat([s, Buffer.from(extra), b]);
  };
  const local = Buffer.concat([head(0x04034b50, []), Buffer.from("a.xml"), xml]);
  const central = Buffer.concat([head(0x02014b50, [20, 0]), Buffer.alloc(14), Buffer.from("a.xml")]);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(local.length, 16);
  return Buffer.concat([local, central, end]);
}
const doc = (body: string) => `<?xml version="1.0"?>\n<DOCUMENT><BODY>${body}</BODY></DOCUMENT>`;

// 2024 사업보고서에서 옮긴 모양이다. 하나만 있어도 문서 전체가 빈 글이 됐다.
it.each([
  ["대표 게임 <BGMI>의 매출", "게임 이름 (크래프톤)"],
  ["<TOP100> 순위", "차트 이름"],
  ["준중형(<60k €)부문", "부등호 (현대차)"],
  ["<이사ㆍ감사> 전체", "한글"],
  ["< 시장점유율 추이 >", "공백으로 시작"],
])("글자로 쓴 꺾쇠를 살린다: %s", (text) => {
  const md = dartXmlToMarkdown(doc(`<P>앞</P><TABLE><TR><TD>${text}</TD><TD>1</TD></TR></TABLE><P>뒤</P>`));
  expect(md).toContain(`| ${text} | 1 |`);
  expect(md).toMatch(/^앞[\s\S]*뒤$/);
});

it.each([
  'ENG="Other receivables and others""', // 현대차
  'ENG=""\\Unlisted Equity Securities and Others" VALIGN="MIDDLE"', // 카카오
  'ENG="Less than 1 year (<1) > 0"',
])("영문 라벨의 따옴표가 어긋나도 읽고 병합 칸을 지킨다: %s", (attr) => {
  const md = dartXmlToMarkdown(
    doc(`<TABLE><TR><TH ${attr} COLSPAN="2">미수금</TH></TR><TR><TD>1</TD><TD>2</TD></TR></TABLE>`),
  );
  expect(md).toBe("| 미수금 |  |\n| --- | --- |\n| 1 | 2 |");
});

it.each([
  `ENG='A > B'`,
  `ENG="A<B"`,
  `ENG="A>B<C"`,
  `ENG="A> B < 3"`,
  `ENG='A<B > C'`,
  `ENG = "A > B"`,
  `ENG=  'A ">" B > C COLSPAN="7"'`,
  `ENG\t=\n"A '>' B > C ROWSPAN='9'"`,
])("속성값 안의 부등호와 병합 문구를 본문과 표에 넣지 않는다: %s", (attr) => {
  const body = `<P ${attr}>기준 3 > 2</P><TABLE><TR>` +
    `<TH ROWSPAN='2' ${attr}>구분</TH><TH ${attr} COLSPAN = "2">금액</TH></TR>` +
    `<TR><TD ${attr}>10</TD><TD>20</TD></TR></TABLE>`;
  expect(dartXmlToMarkdown(doc(body))).toBe("기준 3 > 2\n\n| 구분 | 금액 |  |\n| --- | --- | --- |\n|  | 10 | 20 |");
});

it.each(["'", '"'])("닫히지 않은 %s 뒤의 문단과 다음 태그를 보존한다", (quote) => {
  const body = `<P ENG=${quote}미완>첫 문단</P><P ENG=${quote} 다음 > 값${quote}>둘째 문단</P>`;
  expect(dartXmlToMarkdown(doc(body))).toBe("첫 문단\n\n둘째 문단");
});

it("주석 안의 속성은 무시하고 CDATA 안의 속성은 그대로 둔다", () => {
  const literal = `<TD ENG='A > B' COLSPAN="2">원문</TD>`;
  const body = `<!-- <P ENG = "A > B">주석</P> --><P ENG='A > B'><![CDATA[${literal}]]></P>`;
  expect(dartXmlToMarkdown(doc(body))).toBe(literal);
});

it("거래소 공시(HTML)의 닫지 않는 태그와 작은따옴표 병합 칸을 읽는다", () => {
  const html =
    '<!DOCTYPE HTML PUBLIC "-//W3C//DTD HTML 4.01 Transitional//EN" "http://www.w3.org/TR/html4/loose.dtd">\n<html><head><meta content="gdi" http-equiv="X-UA"><STYLE>.xforms { font-size: 10px }</STYLE><title>제목</title><SCRIPT>f()</SCRIPT></head>' +
    "<body><P>주식분할 결정</P><table><tr><td colspan='2'>가<br>나</td></tr><tr><td>1</td><td>2</td></tr></table></body></html>";
  expect(dartXmlToMarkdown(html)).toBe("## 제목\n\n주식분할 결정\n\n| 가 나 |  |\n| --- | --- |\n| 1 | 2 |");
});

it("스스로 닫는 태그와 주석, CDATA 는 그대로 읽는다", () => {
  expect(dartXmlToMarkdown(doc("<!-- <X> --><P>가<BR/>나 <![CDATA[<다>]]></P>"))).toBe("가 나 <다>");
});

it("해석하지 못한 파일을 download_document 가 warning 으로 알린다", async () => {
  const zip = zipOf("<DOCUMENT><P>가</DOCUMENT></P>"); // 태그가 엇갈렸다
  const ctx = { client: { getZip: async () => zip } } as unknown as ToolCtx;
  const r = (await downloadDocumentTool.handler({ rcept_no: "20240101000001" }, ctx)) as any;
  expect(r).toMatchObject({ char_count: 0, warning: expect.stringContaining("a.xml") });
});

it("태그처럼 보이는 글이 길게 이어져도 바로 끝난다", () => {
  const started = Date.now();
  dartXmlToMarkdown(doc(`<P>${'< a b="2" '.repeat(20_000)}<X ${'b="2" '.repeat(20_000)}</P>`));
  expect(Date.now() - started).toBeLessThan(1000);
});

it("format=text 도 글자로 쓴 꺾쇠를 양쪽 다 살린다", async () => {
  const zip = zipOf("<DOCUMENT><STYLE>.a { }</STYLE><P>&lt;당기&gt; <BGMI></P></DOCUMENT>");
  const ctx = { client: { getZip: async () => zip } } as unknown as ToolCtx;
  const r = (await downloadDocumentTool.handler({ rcept_no: "20240101000001", format: "text" }, ctx)) as any;
  expect(r.content).toBe("<당기> <BGMI>");
});

it("CDATA의 제목과 금액은 태그와 엔티티까지 그대로 두고 바깥 서식만 제거한다", () => {
  const title = "<style>총액 500원</style> &nbsp; &lt;주석&gt;";
  const body = "<TITLE><![CDATA[" + title + "]]></TITLE>" +
    "<STYLE>숨긴 서식</STYLE><P>순액&nbsp;<![CDATA[<script>-12,345</script>]]>원</P>";
  expect(dartXmlToMarkdown(doc(body))).toBe("## " + title + "\n\n순액 <script>-12,345</script>원");
});

it.each(["STYLE", "SCRIPT"])("주석과 자체 닫힘 %s 뒤의 제목을 다음 서식까지 지우지 않는다", (tag) => {
  const body = "<!-- <" + tag + "> --><TITLE>첫 제목</TITLE><" + tag + " />" +
    "<P>기말 700원</P><" + tag + ">숨김</" + tag + "><P>마지막</P>";
  expect(dartXmlToMarkdown(doc(body))).toBe("## 첫 제목\n\n기말 700원\n\n마지막");
});

it("주석과 CDATA에만 있는 닫는 태그는 본문의 꺾쇠 글자를 태그로 바꾸지 않는다", () => {
  const body = "<!-- </BGMI> --><P><BGMI> 매출</P><P><![CDATA[</BGMI>]]></P>";
  expect(dartXmlToMarkdown(doc(body))).toBe("<BGMI> 매출\n\n</BGMI>");
});
