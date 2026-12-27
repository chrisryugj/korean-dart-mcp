import { expect, it, vi } from "vitest";
import iconv from "iconv-lite";
import { safeUnzipToMemory } from "../utils/safe-zip.js";
import type { ToolCtx } from "./_helpers.js";
import { downloadDocumentTool } from "./download-document.js";

vi.mock("../utils/safe-zip.js", () => ({ safeUnzipToMemory: vi.fn() }));

// 압축 해제 결과만 합성하고, 인자 검사와 XML 변환은 실제 처리 경로를 거친다.
async function run(files: [string, string | Buffer][], args = {}) {
  vi.mocked(safeUnzipToMemory).mockResolvedValueOnce(
    files.map(([name, text]) => ({ name, data: typeof text === "string" ? Buffer.from(text) : text })),
  );
  const ctx = { client: { getZip: async () => Buffer.alloc(0) } } as unknown as ToolCtx;
  return downloadDocumentTool.handler({ rcept_no: "20240101000001", ...args }, ctx);
}

const xml = (text: string) => `<DOCUMENT><BODY><P>${text}</P></BODY></DOCUMENT>`;
const first = "가".repeat(1100);
const second = "첨부본문";
const header = "<!-- 공시.xml -->\n";
const prefix = `${header}${first}\n\n<!-- 첨부.XML -->\n`;
const files: [string, string][] = [
  ["공시.xml", xml(first)],
  ["그림.png", "제외"],
  ["첨부.XML", xml(second)],
];

it("긴 첫 본문 뒤의 첨부는 전체 목록에 남기고 미포함으로 표시한다", async () => {
  const result = await run(files, { truncate_at: 1000 });
  expect(result).toMatchObject({
    file: "공시.xml",
    files: ["공시.xml", "첨부.XML"],
    format: "markdown",
    size_bytes: Buffer.byteLength(xml(first) + xml(second)),
    raw_char_count: xml(first).length + xml(second).length,
    char_count: prefix.length + second.length,
    returned_char_count: 1000,
    content: (prefix + second).slice(0, 1000),
    truncated: true,
    warning: expect.stringContaining("미포함 1개"),
    file_coverage: [
      { name: "공시.xml", char_count: first.length, returned_char_count: 1000 - header.length, status: "partial" },
      { name: "첨부.XML", char_count: second.length, returned_char_count: 0, status: "omitted" },
    ],
  });
});

it.each([
  [header.length + first.length + 1, 0, "omitted"],
  [prefix.length - 3, 0, "omitted"],
  [prefix.length, 0, "omitted"],
  [prefix.length + 2, 2, "partial"],
  [prefix.length + second.length, second.length, "full"],
] as const)("구분자와 주석을 빼고 본문만 센다 (한도 %i자)", async (limit, count, status) => {
  const result = await run(files, { format: "text", truncate_at: limit });
  expect(result).toMatchObject({
    content: (prefix + second).slice(0, limit),
    returned_char_count: limit,
    truncated: status !== "full",
    file_coverage: [
      { name: "공시.xml", char_count: first.length, returned_char_count: first.length, status: "full" },
      { name: "첨부.XML", char_count: second.length, returned_char_count: count, status },
    ],
  });
  if (status === "full") expect(result).not.toHaveProperty("warning");
});

it("한도 밖의 변환 실패를 미포함 건수에 중복 산입하지 않고 두 경고를 보존한다", async () => {
  const result = await run([...files, ["오류.xml", "<DOCUMENT><P>가</DOCUMENT></P>"]], { truncate_at: 1000 });
  expect(result).toMatchObject({
    warning: expect.stringContaining('내용을 변환하지 못한 파일: 오류.xml. format="text" 로 받아 보세요.'),
    file_coverage: [
      { status: "partial" },
      { status: "omitted" },
      { name: "오류.xml", char_count: 0, returned_char_count: 0, status: "conversion_failed" },
    ],
  });
  expect(result).toMatchObject({ warning: expect.stringContaining("미포함 1개") });
});

it("raw 여러 파일은 원문 태그까지 본문으로 세고 기존 순서와 길이 제한을 지킨다", async () => {
  const raw = `${header}${xml(first)}\n\n<!-- 첨부.XML -->\n${xml(second)}`;
  const limit = raw.length - 1;
  expect(await run(files, { format: "raw", truncate_at: limit })).toMatchObject({
    content: raw.slice(0, limit),
    char_count: raw.length,
    truncated: true,
    file_coverage: [
      { status: "full", returned_char_count: xml(first).length },
      { status: "partial", returned_char_count: xml(second).length - 1 },
    ],
  });
});

it("단일 원문에는 주석이나 경고를 덧붙이지 않는다", async () => {
  const raw = xml("원문");
  const result = await run([["단일.xml", raw]], { format: "raw" });
  expect(result).toMatchObject({
    content: raw,
    char_count: raw.length,
    returned_char_count: raw.length,
    truncated: false,
    file_coverage: [{ name: "단일.xml", status: "full", char_count: raw.length, returned_char_count: raw.length }],
  });
  expect(result).not.toHaveProperty("warning");
});

it.each(["markdown", "text", "raw"])("인코딩 선언 오류는 해당 파일만 실패로 표시한다 (%s)", async (format) => {
  const broken = '<?xml version="1.0" encoding="UNKNOWN-DART-CHARSET"?>' + xml("미확인");
  const valid = xml("매출 1,200");
  const rendered = format === "raw" ? valid : "매출 1,200";
  const content = "<!-- 오류.xml -->\n\n\n<!-- 본문.xml -->\n" + rendered;
  const result = await run([["오류.xml", broken], ["본문.xml", valid]], { format });
  expect(result).toMatchObject({
    file: "오류.xml", files: ["오류.xml", "본문.xml"], content,
    size_bytes: Buffer.byteLength(broken + valid), raw_char_count: valid.length,
    char_count: content.length, returned_char_count: content.length, truncated: false,
    warning: expect.stringContaining("오류.xml"),
    file_coverage: [
      { name: "오류.xml", status: "conversion_failed", char_count: 0, returned_char_count: 0 },
      { name: "본문.xml", status: "full", char_count: rendered.length, returned_char_count: rendered.length },
    ],
  });
});

it("중간 파일 해독 실패 뒤에도 다음 파일의 절단 위치를 보존한다", async () => {
  const bad = '<?xml version="1.0" encoding="UNKNOWN-DART-CHARSET"?>' + xml("오류");
  const left = "앞".repeat(1000);
  const start = "<!-- 앞.xml -->\n" + left + "\n\n<!-- 실패.xml -->\n\n\n<!-- 뒤.xml -->\n";
  const result = await run([["앞.xml", xml(left)], ["실패.xml", bad], ["뒤.xml", xml("기말잔액")]],
    { truncate_at: start.length + 2 });
  expect(result).toMatchObject({
    content: start + "기말", truncated: true, char_count: start.length + 4,
    returned_char_count: start.length + 2,
    file_coverage: [
      { status: "full" }, { status: "conversion_failed" }, { status: "partial", returned_char_count: 2 },
    ],
    warning: expect.stringContaining("실패.xml"),
  });
  expect(result).toMatchObject({ warning: expect.stringContaining("일부 포함 1개") });
});

it.each([
  '<meta charset="EUC-KR">',
  "<META CHARSET=euc-kr />",
  "<meta http-equiv='Content-Type' content='text/html; charset=EUC-KR'>",
])("거래소 HTML의 한글을 메타 선언으로 읽는다 (%s)", async (meta) => {
  const head = "<html><head><!-- <meta charset=utf-8> -->" + " ".repeat(240) + meta + "</head><body><p>";
  const tail = " 1,200</p></body></html>";
  const data = Buffer.concat([Buffer.from(head), Buffer.from([0xb8, 0xc5, 0xc3, 0xe2]), Buffer.from(tail)]);
  for (const format of ["text", "markdown", "raw"]) {
    const result = await run([["거래소.xml", data]], { format });
    expect(result).toMatchObject({
      content: format === "raw" ? head + "매출" + tail : "매출 1,200",
      file_coverage: [{ status: "full" }],
    });
    expect(result).not.toHaveProperty("warning");
  }
});

it("본문의 인코딩 예시와 메타 태그는 XML 선언을 바꾸지 않는다", async () => {
  const source = '<?xml version="1.0" encoding="utf-8"?><html><head><meta charset="euc-kr"></head>' +
    '<body><p>매출</p></body></html>';
  expect(await run([["본문.xml", source]], { format: "text" })).toMatchObject({ content: "매출" });
  const example = xml('본문 encoding="unknown" 설명');
  expect(await run([["예시.xml", example]], { format: "raw" })).toMatchObject({ content: example });
});

it.each(["", '<?xml version="1.0"?>'])("인코딩 없는 XML 안의 HTML 선언은 건너뛴다 (%s)", async (declaration) => {
  const source = declaration + '<DOCUMENT><HTML><HEAD><META charset="euc-kr"/></HEAD></HTML>' +
    '<BODY><P>매출 1,200원</P></BODY></DOCUMENT>';
  const result = await run([["공시.xml", source]], { format: "raw" });
  expect(result).toMatchObject({ content: source, file_coverage: [{ status: "full" }] });
  expect(result).not.toHaveProperty("warning");
});

it("텍스트 변환에서 CDATA 매출과 비교 부호를 그대로 보존하고 주석은 제외한다", async () => {
  const source = xml("전기 <![CDATA[매출 3 < 5 > 2 &lt;매출&gt;]]><!-- 제외 > 숨김 -->" +
    "<![CDATA[당기 매출 <1,000]]> &gt; 500");
  const content = "전기 매출 3 < 5 > 2 &lt;매출&gt; 당기 매출 <1,000 > 500";
  expect(await run([["공시.xml", source]], { format: "text" })).toMatchObject({
    content, file_coverage: [{ status: "full", char_count: content.length }],
  });
});

it("해독 불가와 빈 변환은 모두 실패로 표시하고 원문 길이는 해독된 것만 센다", async () => {
  const empty = xml("   ");
  const result = await run([["잘못된바이트.xml", Buffer.from([0xff])], ["공백.xml", empty]], { format: "text" });
  expect(result).toMatchObject({
    raw_char_count: empty.length, truncated: false,
    file_coverage: [
      { status: "conversion_failed", char_count: 0 }, { status: "conversion_failed", char_count: 0 },
    ],
    warning: expect.stringContaining("잘못된바이트.xml"),
  });
  expect(result).toMatchObject({ warning: expect.stringContaining("공백.xml") });
});

it("텍스트의 인라인 부호와 금액은 잇고 이웃 칸과 문단은 띄운다", async () => {
  const source = "<DOCUMENT><TITLE>매출</TITLE><P>-<SPAN>12</SPAN>,<B>345</B>원</P>" +
    "<P>전기</P><TABLE><TR><TD><FONT>1</FONT>00</TD><TE>2<STRONG>00</STRONG></TE></TR>" +
    "<TR><TH>계</TH><TU>300</TU></TR></TABLE><P>금액<BR/>단위</P></DOCUMENT>";
  const content = "매출 -12,345원 전기 100 200 계 300 금액 단위";
  expect(await run([["본문.xml", source]], { format: "text" })).toMatchObject({
    content, file_coverage: [{ status: "full", char_count: content.length, returned_char_count: content.length }],
  });
});

it("주석 속 서식은 무시하고 CDATA 속 태그와 엔티티는 텍스트 그대로 돌려준다", async () => {
  const source = xml("<!-- <SCRIPT> -->앞<SCRIPT>숨김</SCRIPT><![CDATA[<style>500</style>&nbsp;]]>뒤");
  expect(await run([["본문.xml", source]], { format: "text" })).toMatchObject({
    content: "앞<style>500</style>&nbsp;뒤", file_coverage: [{ status: "full" }],
  });
});

it.each(["text", "markdown", "raw"])("UTF-16의 두 바이트 순서와 BOM 유무를 파일별로 판별한다 (%s)", async (format) => {
  const text = "매출 2,345원 𠮷";
  const source = '<?xml version="1.0" encoding="UTF-16"?>' + xml(text);
  const rendered = format === "raw" ? source : text;
  for (const big of [false, true]) {
    for (const bom of [false, true]) {
      const bytes = Buffer.from((bom ? "\uFEFF" : "") + source, "utf16le");
      if (big) bytes.swap16();
      const result = await run([["첨부.xml", bytes]], { format });
      expect(result).toMatchObject({
        content: rendered, raw_char_count: source.length, size_bytes: bytes.length,
        file_coverage: [{ status: "full", char_count: rendered.length, returned_char_count: rendered.length }],
      });
      expect(result).not.toHaveProperty("warning");
    }
  }
});

it.each(["text", "markdown", "raw"])("판별 불가 널과 잘린 UTF-16은 정상 첨부 사이에서만 실패한다 (%s)", async (format) => {
  const noBom = xml("12000");
  const utf8 = xml("보존");
  const left = format === "raw" ? noBom : "12000";
  const right = format === "raw" ? utf8 : "보존";
  const malformed = Buffer.from("\uFEFF" + xml("절단"), "utf16le").subarray(0, -1);
  const result = await run([
    ["첫.xml", Buffer.from(noBom, "utf16le")],
    ["널.xml", xml("금액\0오류")],
    ["잘림.xml", malformed],
    ["끝.xml", utf8],
  ], { format });
  expect(result).toMatchObject({
    raw_char_count: noBom.length + utf8.length,
    content: "<!-- 첫.xml -->\n" + left + "\n\n<!-- 널.xml -->\n\n\n<!-- 잘림.xml -->\n\n\n<!-- 끝.xml -->\n" + right,
    warning: expect.stringContaining("널.xml, 잘림.xml"),
    file_coverage: [
      { status: "full", char_count: left.length },
      { status: "conversion_failed", char_count: 0, returned_char_count: 0 },
      { status: "conversion_failed", char_count: 0, returned_char_count: 0 },
      { status: "full", char_count: right.length },
    ],
  });
});

const oldReport = '<?xml version="1.0" encoding="utf-8"?>\r\n<DOCUMENT>' +
  '<DOCUMENT-NAME ACODE="11011">사업보고서</DOCUMENT-NAME><BODY><P>매출 12,345원</P></BODY></DOCUMENT>';

it.each(["raw", "text", "markdown"])("UTF-8로 표시된 옛 한글 공시를 다른 첨부와 독립적으로 복원한다 (%s)", async (format) => {
  const source = iconv.encode(oldReport, "cp949");
  const result = await run([["구공시.xml", source], ["신공시.xml", oldReport]], { format });
  expect(result).toMatchObject({
    file_coverage: [{ status: "full" }, { status: "full" }],
    raw_char_count: oldReport.length * 2, size_bytes: source.length + Buffer.byteLength(oldReport),
    warning: expect.stringContaining("CP949로 복원한 파일: 구공시.xml"),
  });
  const body = result as { content: string; warning: string };
  expect(body.content.match(/매출 12,345원/g)).toHaveLength(2);
  expect(body.warning).not.toContain("신공시.xml");
  if (format === "raw") expect(body.content).toContain(oldReport);
});

// 일반 한글의 끝 바이트와 다음 글자 첫 바이트에도 C9 A1이 나타난다.
const overlapping = Buffer.from([0xb0, 0xc9, 0xa1, 0xa2]);
const privateCodes = Buffer.from([0xc9, 0xa1, 0xc9, 0xfe, 0xfe, 0xa1, 0xfe, 0xfe]);

function legacyXml(bytes: Buffer, encoding = "utf-8") {
  const [left, right] = oldReport.replace("utf-8", encoding).split("12,345");
  return Buffer.concat([iconv.encode(left, "cp949"), bytes, iconv.encode(right, "cp949")]);
}

it.each(["raw", "text", "markdown"])("구형 공시의 Windows-949 사용자 정의 코드를 문자 경계에서만 보존한다 (%s)", async (format) => {
  const bytes = legacyXml(Buffer.concat([overlapping, privateCodes, overlapping]));
  const original = Buffer.from(bytes);
  const result = await run([["구공시.xml", bytes]], { format });
  const side = iconv.decode(overlapping, "cp949");
  expect(result).toMatchObject({
    file_coverage: [{ status: "full" }],
    warning: expect.stringContaining("사용자 정의"),
  });
  const content = (result as { content: string }).content;
  const restored = side + "\uE000\uE05D\uE05E\uE0BB" + side;
  if (format === "raw") expect(content).toBe(oldReport.replace("12,345", restored));
  else expect(content).toContain(restored);
  expect(bytes).toEqual(original);
});

it("명시된 CP949와 UTF-8을 구별하고 손상된 첨부는 복원하지 않는다", async () => {
  const pair = privateCodes.subarray(0, 2);
  const valid = oldReport.replace("12,345", pair.toString("utf8"));
  const result = await run([
    ["한글.xml", legacyXml(pair, "cp949")],
    ["정상.xml", valid],
    ["잘림.xml", Buffer.concat([legacyXml(pair), Buffer.from([0x81])])],
    ["널.xml", legacyXml(Buffer.concat([pair, Buffer.from([0, 0])]))],
    ["범위밖.xml", legacyXml(Buffer.from([0xfe, 0xa0]))],
    ["손상.xml", legacyXml(Buffer.from([0xff, 0xc9, 0xa1]))],
  ], { format: "raw" });
  expect(result).toMatchObject({
    file_coverage: [{ status: "full" }, { status: "full" },
      { status: "conversion_failed" }, { status: "conversion_failed" },
      { status: "conversion_failed" }, { status: "conversion_failed" }],
    warning: expect.stringContaining("사용자 정의"),
  });
  const body = result as { content: string; warning: string };
  expect(body.content).toContain(oldReport.replace("utf-8", "cp949").replace("12,345", "\uE000"));
  expect(body.content).toContain(valid);
  expect(body.warning).not.toContain("정상.xml");
});

it("조각을 가로지르는 사용자 정의 문자와 두 영역의 모든 코드를 보존한다", async () => {
  const prefix = oldReport.split("12,345")[0];
  const pad = " ".repeat(65535 - iconv.encode(prefix, "cp949").length);
  const codes = Array.from({ length: 188 }, (_, i) => Buffer.from([i < 94 ? 0xc9 : 0xfe, 0xa1 + i % 94]));
  const input = legacyXml(Buffer.concat([Buffer.from(pad), ...codes]));
  const expected = codes.map((_, i) => String.fromCharCode(0xe000 + i)).join("");
  expect(await run([["원문.xml", input]], { format: "raw" })).toMatchObject({
    content: oldReport.replace("12,345", pad + expected),
    file_coverage: [{ status: "full" }],
  });
});

it.each(["raw", "text", "markdown"])("구형 공시의 문서명 속성 안에 부등호가 있어도 한글 제목을 확인한다 (%s)", async (format) => {
  const report = oldReport.replace('ACODE="11011"', 'ACODE="11011" ENG="A > B > C"');
  const [before, after] = report.split("12,345");
  const data = Buffer.concat([iconv.encode(before, "cp949"), privateCodes, iconv.encode(after, "cp949")]);
  const result = await run([["원문.xml", data]], { format });
  expect(result).toMatchObject({
    file_coverage: [{ status: "full" }],
    content: expect.stringContaining("사업보고서"),
    warning: expect.stringContaining("사용자 정의"),
  });
  if (format === "raw") expect((result as { content: string }).content).toContain('ENG="A > B > C"');
});

it("주석·CDATA·처리 지시문과 속성에 적힌 한글을 실제 문서명으로 세지 않는다", async () => {
  const title = "<DOCUMENT-NAME>사업보고서</DOCUMENT-NAME>";
  const doc = oldReport.replace("사업보고서", "Report");
  const files = [
    doc.replace("<DOCUMENT>", `<DOCUMENT><!--${title}-->`),
    doc.replace("<BODY>", `<BODY><![CDATA[${title}]]>`),
    doc.replace("<DOCUMENT>", `<DOCUMENT><?note ${title}?>`),
    doc.replace('ACODE="11011"', "ENG='A > 한글'"),
  ].map((text, i): [string, Buffer] => [i + ".xml", iconv.encode(text, "cp949")]);
  expect(await run(files, { format: "raw" })).toMatchObject({
    raw_char_count: 0,
    file_coverage: files.map(() => ({ status: "conversion_failed" })),
  });
});

it("문서명 안의 CDATA만 제목의 일부로 읽는다", async () => {
  const report = oldReport.replace("사업보고서", "<![CDATA[사업보고서]]>");
  expect(await run([["공시.xml", iconv.encode(report, "cp949")]], { format: "raw" })).toMatchObject({
    content: report,
    file_coverage: [{ status: "full" }],
  });
});

it("제목이 없거나 비어 있으면 본문의 동명 태그로 대체하지 않는다", async () => {
  const files = ["", "<DOCUMENT-NAME/>", "<DOCUMENT-NAME>Report</DOCUMENT-NAME>"].map(
    (header, i): [string, Buffer] => [
      i + ".xml",
      iconv.encode(oldReport.replace(/<DOCUMENT-NAME.*?<BODY>/, header + "<BODY><DOCUMENT-NAME>예시</DOCUMENT-NAME>"), "cp949"),
    ],
  );
  expect(await run(files, { format: "raw" })).toMatchObject({
    raw_char_count: 0,
    file_coverage: files.map(() => ({ status: "conversion_failed" })),
  });
});

it("한글 문서명 없는 비표준 파일과 손상된 본문을 CP949로 잘못 복원하지 않는다", async () => {
  const files: [string, Buffer][] = [
    ["비표준.xml", iconv.encode(oldReport.replace("사업보고서", "Report"), "cp949")],
    ["손상.xml", Buffer.concat([iconv.encode(oldReport, "cp949"), Buffer.from([0xff])])],
    ["미선언.xml", iconv.encode(oldReport.replace(' encoding="utf-8"', ""), "cp949")],
  ];
  const result = await run(files, { format: "raw" });
  expect(result).toMatchObject({
    raw_char_count: 0, file_coverage: files.map(() => ({ status: "conversion_failed" })),
  });
  expect((result as { warning: string }).warning).not.toContain("CP949");
});

it.each(["text", "markdown", "raw"])("일반 본문의 참조만 한 번 풀고 CDATA와 원문 표기를 보존한다 (%s)", async (format) => {
  const literal = "<SPAN>주당</SPAN>&cr;&nbsp;&amp;&#45;&#x20BB7;";
  const source = xml("신주&cr;발행&nbsp;금액&#13;확인 &lt;원&gt; &amp; &quot;금액&quot; &apos;주식&apos; " +
    "&#134071;&#x20BB7; &amp;cr; &#38;nbsp; &amp;#45; &amp;lt; <![CDATA[" + literal + "]]>");
  const rendered = '신주 발행 금액 확인 <원> & "금액" \'주식\' 𠮷𠮷 &cr; &nbsp; &#45; &lt; ' + literal;
  const content = format === "raw" ? source : rendered;
  expect(await run([["유상증자.xml", source]], { format })).toMatchObject({
    content, raw_char_count: source.length, char_count: content.length, returned_char_count: content.length,
    file_coverage: [{ status: "full", char_count: content.length, returned_char_count: content.length }],
  });
});

it.each(["text", "markdown"])("XML에서 유효하지 않은 숫자 참조를 삭제하거나 깨진 문자로 바꾸지 않는다 (%s)", async (format) => {
  const invalid = "&#0; &#xD800; &#57343; &#x110000; &#1114112;";
  const source = xml("10" + invalid + "20 &#x20BB7;");
  expect(await run([["본문.xml", source]], { format })).toMatchObject({
    content: "10" + invalid + "20 𠮷", file_coverage: [{ status: "full" }],
  });
});

it.each(["text", "markdown"])("공시 표에서 줄 구분과 인라인 금액의 부호·자릿수·이웃 열을 지킨다 (%s)", async (format) => {
  const source = '<DOCUMENT><BODY><TABLE><TBODY>' +
    '<TR><TH>항목</TH><TH>보통주&cr;(주)</TH><TH>발행가&nbsp;(원)</TH></TR>' +
    '<TR><TD>신주&cr;수</TD><TE ACODE="CST_CNT">&#45;<SPAN>12</SPAN>&#44;<B>345</B></TE>' +
    '<TU ACODE="CST_ISS_VAL">&#x2B;<FONT>951</FONT>,000</TU></TR>' +
    '<TR><TD>전기&cr;당기</TD><TE>500&cr;600</TE><TE>700</TE></TR>' +
    '</TBODY></TABLE></BODY></DOCUMENT>';
  const content = format === "text"
    ? "항목 보통주 (주) 발행가 (원) 신주 수 -12,345 +951,000 전기 당기 500 600 700"
    : "| 항목 | 보통주 (주) | 발행가 (원) |\n| --- | --- | --- |\n| 신주 수 | -12,345 | +951,000 |\n| 전기 당기 | 500 600 | 700 |";
  expect(await run([["표.xml", source]], { format })).toMatchObject({
    content, file_coverage: [{ char_count: content.length, returned_char_count: content.length, status: "full" }],
  });
});

it.each(["text", "markdown", "raw"])("첫 파일의 보조문자 중간에서 잘리면 한 칸을 남기고 뒤 파일을 끌어오지 않는다 (%s)", async (format) => {
  const opening = format === "raw" ? "<DOCUMENT><BODY><P>" : "";
  const lead = "가".repeat(999 - header.length - opening.length);
  const value = lead + "𠮷끝";
  const left = format === "raw" ? xml(value) : value;
  const right = format === "raw" ? xml(second) : second;
  const content = header + opening + lead;
  const joined = header + left + "\n\n<!-- 첨부.XML -->\n" + right;
  const result = await run([["공시.xml", xml(value)], ["첨부.XML", xml(second)]], { format, truncate_at: 1000 });
  expect(result).toMatchObject({
    content, char_count: joined.length, returned_char_count: 999, truncated: true,
    raw_char_count: xml(value).length + xml(second).length,
    file_coverage: [
      { name: "공시.xml", char_count: left.length, returned_char_count: 999 - header.length, status: "partial" },
      { name: "첨부.XML", char_count: right.length, returned_char_count: 0, status: "omitted" },
    ],
  });
});

it.each(["text", "markdown"])("뒤 파일의 숫자 참조가 보조문자로 바뀐 뒤의 길이로 절단한다 (%s)", async (format) => {
  const next = "\n\n<!-- 첨부.XML -->\n";
  const left = "앞".repeat(999 - header.length - next.length - "이월".length);
  const right = "이월𠮷끝";
  const source = xml("이월&#x20BB7;끝");
  const before = header + left + next + "이월";
  const inputs: [string, string][] = [["공시.xml", xml(left)], ["첨부.XML", source]];
  for (const [limit, suffix] of [[1000, ""], [1001, "𠮷"]] as const) {
    const content = before + suffix;
    expect(await run(inputs, { format, truncate_at: limit })).toMatchObject({
      content, char_count: before.length + "𠮷끝".length, returned_char_count: content.length,
      raw_char_count: xml(left).length + source.length, truncated: true,
      file_coverage: [
        { status: "full", char_count: left.length, returned_char_count: left.length },
        { status: "partial", char_count: right.length, returned_char_count: "이월".length + suffix.length },
      ],
    });
  }
});

it("첨부 파일명 주석에서 보조문자가 걸려도 본문으로 세지 않고 999자에서 멈춘다", async () => {
  const next = "\n\n<!-- 첨부";
  const left = "앞".repeat(999 - header.length - next.length);
  const content = header + left + next;
  const result = await run([["공시.xml", xml(left)], ["첨부𠮷.xml", xml(second)]], { format: "text", truncate_at: 1000 });
  expect(result).toMatchObject({
    content, returned_char_count: 999, char_count: content.length + "𠮷.xml -->\n".length + second.length,
    truncated: true, file_coverage: [
      { status: "full", returned_char_count: left.length },
      { status: "omitted", char_count: second.length, returned_char_count: 0 },
    ],
  });
});
