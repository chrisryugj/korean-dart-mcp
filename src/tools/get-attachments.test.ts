import { afterEach, expect, it, vi } from "vitest";
import type { ToolCtx } from "./_helpers.js";
import { getAttachmentsTool } from "./get-attachments.js";

let parsedBody: { markdown?: string; warnings?: string[] } = { markdown: "첨부 본문" };

vi.mock("kordoc", () => ({
  parse: async () => ({ success: true, fileType: "pdf", ...parsedBody }),
}));

vi.mock("../utils/safe-zip.js", () => ({
  safeUnzipToMemory: async () => [
    { name: "읽어주세요.txt", data: Buffer.from("txt") },
    { name: "참고/부록.zip", data: Buffer.from("zip") },
    { name: "참고/재무.pdf", data: Buffer.from("pdf") },
  ],
}));

const origin = "https://dart.fss.or.kr";
const rcept_no = "20241231000001";
const viewer = `${origin}/dsaf001/main.do?rcpNo=${rcept_no}`;
const download = `${origin}/pdf/download/main.do?rcp_no=${rcept_no}&dcm_no=22`;

afterEach(() => {
  parsedBody = { markdown: "첨부 본문" };
  vi.unstubAllGlobals();
});

function setup(viewerHtml: string, table = "") {
  // 모든 응답을 메모리에서 돌려주고 요청 순서와 실제 주소도 대조한다.
  const urls: string[] = [];
  vi.stubGlobal("fetch", async (url: string) => {
    urls.push(url);
    return new Response(url === viewer ? viewerHtml : url === download ? table : "모의 PDF");
  });
  const run = (args = {}) => getAttachmentsTool.handler({ rcept_no, ...args }, {} as ToolCtx);
  return { run, urls };
}

it("다른 공시의 viewDoc 이 앞에 있어도 요청한 접수번호의 문서만 조회한다", async () => {
  const { run, urls } = setup(
    `viewDoc('20240101000001', '11'); viewDoc('${rcept_no}', '22', '1');`,
    '<td class="tL">재무.pdf</td><td><a class="btnFile" href="/a.pdf">받기</a></td>',
  );
  expect(await run()).toMatchObject({ dcm_no: "22", count: 1, supported: true });
  expect(urls).toEqual([viewer, download]);
});

it("서로 다른 노드의 번호를 잇거나 다른 공시의 문서번호로 대체하지 않는다", async () => {
  const { run, urls } = setup(
    `node1['rcpNo'] = "${rcept_no}"; node2['dcmNo'] = "11"; viewDoc('20240101000001', '33');`,
  );
  expect(await run()).toMatchObject({ dcm_no: null, count: 0, supported: false });
  expect(urls).toEqual([viewer]);
});

const node = `<script><!--\nnode1['rcpNo'] = "${rcept_no}"; node1['dcmNo'] = "22";\n//--></script>`;
const table = `<table>
  <!-- <tr><td class="tL">과거.pdf</td><td><a class="btnFile" href="/old">받기</a></td></tr> -->
  <tr><td title="첨부" class="file tL"><span>A&amp;B&#32;보고서.pdf</span></td>
      <td class="action"><a href='/pdf/download/pdf.do?x=1&amp;y=2&#38;z=3' title='받기' class='btnFile link'>받기</a></td></tr>
  <tr><td class="tL">다음.hwp</td><td><a class="btnFile" href="${origin}/b?x=1&y=2">받기</a></td></tr>
</table>`;
const file = `${origin}/pdf/download/pdf.do?x=1&y=2&z=3`;

it("속성 순서와 따옴표에 관계없이 파일명과 주소의 HTML 참조를 풀어 목록을 만든다", async () => {
  const { run, urls } = setup(node, table);
  expect(await run()).toMatchObject({
    count: 2,
    attachments: [
      { index: 0, filename: "A&B 보고서.pdf", format: "pdf", download_url: file },
      { index: 1, filename: "다음.hwp", format: "hwp", download_url: `${origin}/b?x=1&y=2` },
    ],
  });
  expect(urls).toEqual([viewer, download]);
});

it("목록에 표시한 파일명으로 추출할 때 복원한 주소를 사용한다", async () => {
  const { run, urls } = setup(node, table);
  expect(await run({ mode: "extract", filename: "A&B 보고서.pdf" })).toMatchObject({
    download_url: file,
    markdown: "첨부 본문",
  });
  expect(urls).toEqual([viewer, download, file]);
});

it("엔티티 복원 뒤에도 DART 밖의 링크와 비슷한 클래스는 첨부에서 제외한다", async () => {
  const { run, urls } = setup(node, `
    <tr><td class="tL">외부.pdf</td><td><a class="btnFile" href="&#47;&#47;example.invalid/a">받기</a></td></tr>
    <tr><td class="tL">다른.pdf</td><td><a class="btnFileAlt" href="/b">받기</a></td></tr>
    <tr><td class="tL">내부.pdf</td><td><a class="btnFile" href="/c">받기</a></td></tr>`);
  expect(await run()).toMatchObject({ count: 1, attachments: [{ index: 0, filename: "내부.pdf" }] });
  expect(urls).toEqual([viewer, download]);
});

const zipTable = `<table>
  <tr><td class="tL">첨부.zip</td><td><a class="btnFile" href="/files.zip">받기</a></td></tr>
  <tr><td class="tL">반기_XBRL.zip</td><td><a class="btnFile" href="/xbrl.zip">받기</a></td></tr>
</table>`;

it("ZIP의 추출 대상 목록을 유지하고 전체 목록은 미지원 파일까지 원래 번호로 표시한다", async () => {
  const { run, urls } = setup(node, zipTable);
  const pdf = { index: 2, name: "참고/재무.pdf", size_bytes: 3, format: "pdf" };
  const result = await run({ mode: "extract", index: 0 });
  expect(result).toMatchObject({
    zip_mode: "list",
    total_entries: 3,
    parsable_count: 1,
    entries: [pdf],
    all_entries: [
      { index: 0, name: "읽어주세요.txt", size_bytes: 3, format: "unknown", parsable: false },
      { index: 1, name: "참고/부록.zip", size_bytes: 3, format: "zip", parsable: false },
      { ...pdf, parsable: true },
    ],
  });
  expect(urls).toEqual([viewer, download, `${origin}/files.zip`]);
});

it("ZIP의 원래 번호로 추출하고 미지원 파일은 건너뛰지 않고 해당 파일명으로 알린다", async () => {
  const { run } = setup(node, zipTable);
  const args = { mode: "extract", index: 0 };
  expect(await run({ ...args, zip_index: 0 })).toMatchObject({
    zip_inner_filename: "읽어주세요.txt", supported: false,
  });
  expect(await run({ ...args, zip_index: 1 })).toMatchObject({
    zip_inner_filename: "참고/부록.zip", supported: false,
  });
  expect(await run({ ...args, zip_index: 2 })).toMatchObject({
    zip_inner_filename: "참고/재무.pdf", markdown: "첨부 본문",
  });
});

it("XBRL은 다운로드 없이 보고서 종류와 원본 저장·재무제표 조회 방법을 구분해 안내한다", async () => {
  const { run, urls } = setup(node, zipTable);
  const result = await run({ mode: "extract", index: 1 });
  expect(result).toMatchObject({
    supported: false,
    note: expect.stringMatching(/get_xbrl.*rcept_no.*report.*q1.*half.*q3.*annual.*format.*raw.*저장.*markdown.*markdown_full/),
  });
  expect(urls).toEqual([viewer, download]);
});

function attachment(filename: string, href: string) {
  return `<tr><td class="tL">${filename}</td><td><a class="btnFile" href="${href}">받기</a></td></tr>`;
}

it("주소에 명시된 접수번호가 하나라도 다르면 중복 키와 다른 표기까지 걸러낸다", async () => {
  const old = "20240101000001";
  const { run, urls } = setup(node, [
    attachment("과거.pdf", `/old?rcp_no=${old}`),
    attachment("중복.pdf", `/bad?rcp_no=${rcept_no}&amp;rcp_no=${old}`),
    attachment("혼합.pdf", `/mixed?rcept_no=${rcept_no}&amp;%72cpNo=${old}`),
    attachment("빈번호.pdf", "/empty?rcept_no="),
    attachment("정상.pdf", `/ok?rcp_no=${rcept_no}&amp;rcp_no=${rcept_no}&amp;dcm_no=44`),
    attachment("별도.pdf", "/another?dcm_no=55"),
  ].join(""));
  expect(await run()).toMatchObject({
    count: 2,
    attachments: [
      { index: 0, filename: "정상.pdf" },
      { index: 1, filename: "별도.pdf" },
    ],
  });
  await expect(run({ mode: "extract", filename: "중복.pdf" })).rejects.toThrow(/파일명 일치 없음/);
  expect(urls).toEqual([viewer, download, viewer, download]);
});

it("주소가 다른 동명 첨부는 해당 파일의 목록 번호를 지정해야 추출한다", async () => {
  const { run, urls } = setup(node, [
    attachment("동명.zip", "/first.zip"),
    attachment("다른.pdf", "/other.pdf"),
    attachment("동명.zip", "/second.zip"),
  ].join(""));
  const args = { mode: "extract", filename: "동명.zip", zip_index: 2 };
  await expect(run(args)).rejects.toThrow(/index.*0, 2/);
  await expect(run({ ...args, index: 1 })).rejects.toThrow(/index.*0, 2/);
  expect(urls).toEqual([viewer, download, viewer, download]);
  expect(await run({ ...args, index: 2 })).toMatchObject({
    zip_inner_filename: "참고/재무.pdf", markdown: "첨부 본문",
  });
  expect(urls.at(-1)).toBe(`${origin}/second.zip`);
  expect(await run({ mode: "extract", index: 0, zip_index: 2 })).toMatchObject({
    zip_inner_filename: "참고/재무.pdf", markdown: "첨부 본문",
  });
  expect(urls.at(-1)).toBe(`${origin}/first.zip`);
});

it("동일 주소가 반복돼도 파일명으로 추출하고 단일 파일명 우선순위를 지킨다", async () => {
  const { run, urls } = setup(node, [
    attachment("같음.pdf", "/one"),
    attachment("같음.pdf", `${origin}/one`),
    attachment("별도.pdf", "/two"),
  ].join(""));
  expect(await run({ mode: "extract", filename: "같음.pdf" })).toMatchObject({ markdown: "첨부 본문" });
  expect(await run({ mode: "extract", filename: "별도.pdf", index: 0 })).toMatchObject({
    download_url: `${origin}/two`,
  });
  expect(urls).toEqual([viewer, download, `${origin}/one`, viewer, download, `${origin}/two`]);
});

it("일반 첨부에 zip_index가 0이어도 다운로드 전에 거부한다", async () => {
  const { run, urls } = setup(node, table);
  await expect(run({ mode: "extract", index: 0, zip_index: 0 })).rejects.toThrow(/zip_index/);
  expect(urls).toEqual([viewer, download]);
});

it.each([
  { kind: "일반", html: table, args: {}, body: { markdown: "" }, name: { filename: "A&B 보고서.pdf" } },
  { kind: "ZIP 내부", html: zipTable, args: { zip_index: 2 }, body: { markdown: " \n\t " }, name: { zip_inner_filename: "참고/재무.pdf" } },
  { kind: "본문 누락", html: table, args: {}, body: {}, name: { filename: "A&B 보고서.pdf" } },
])("$kind 첨부의 빈 추출 결과는 파일 식별자와 경고를 보존해 실패로 알린다", async ({ html, args, body, name }) => {
  const { run } = setup(node, html);
  parsedBody = { ...body, warnings: ["모의 경고"] };
  const result = await run({ mode: "extract", index: 0, ...args });
  expect(result).toMatchObject({
    ...name, supported: false, error_code: "EMPTY_MARKDOWN", warnings: ["모의 경고"],
  });
  expect(result).not.toHaveProperty("markdown");
});

it("본문이 있으면 앞뒤 공백을 보존한 원래 길이와 잘린 내용을 돌려준다", async () => {
  const { run } = setup(node, table);
  const markdown = "  본문 ".repeat(300);
  parsedBody = { markdown };
  expect(await run({ mode: "extract", index: 0, truncate_at: 1000 })).toMatchObject({
    char_count: markdown.length, truncated: true, markdown: markdown.slice(0, 1000),
  });
});

it.each([
  { kind: "일반", html: table, args: {} },
  { kind: "ZIP 내부", html: zipTable, args: { zip_index: 2 } },
])("$kind 첨부에서 보조문자는 한도 안에 온전히 들어갈 때만 남긴다", async ({ html, args }) => {
  const { run } = setup(node, html);
  const prefix = "가".repeat(999);
  const markdown = prefix + "𠮷끝";
  parsedBody = { markdown };
  const input = { mode: "extract", index: 0, ...args };
  expect(await run({ ...input, truncate_at: 1000 })).toMatchObject({
    char_count: markdown.length, truncated: true, markdown: prefix,
  });
  expect(await run({ ...input, truncate_at: 1001 })).toMatchObject({
    char_count: markdown.length, truncated: true, markdown: prefix + "𠮷",
  });
});

// 실제 통신 없이, 잘못된 이동 주소에 요청을 보내기 전에 멈췄는지 확인한다.
function setupResponses(...responses: Response[]) {
  const urls: string[] = [];
  vi.stubGlobal("fetch", async (url: string, options?: RequestInit) => {
    urls.push(url);
    expect(options?.redirect).toBe("manual");
    const response = responses[urls.length - 1];
    if (!response) throw new Error("예상하지 않은 추가 요청");
    return response;
  });
  const run = (args = {}) => getAttachmentsTool.handler({ rcept_no, ...args }, {} as ToolCtx);
  return { run, urls };
}

function redirect(location: string, status = 302) {
  return new Response("읽지 않을 이동 안내", { status, headers: { Location: location } });
}

it("첨부 파일은 내려받기 화면 주소를 Referer 로 보내 받고, 이동한 주소에도 그대로 보낸다", async () => {
  // DART 는 이 헤더가 없으면 HTTP 200 에 0바이트를 준다 (#48)
  const sent: Array<string | null> = [];
  const responses = [new Response(node), new Response(attachment("자료.pdf", "/pdf/download/pdf.do")), redirect("/pdf/final"), new Response("모의 PDF")];
  vi.stubGlobal("fetch", async (_url: string, options?: RequestInit) => {
    sent.push(new Headers(options?.headers).get("referer"));
    return responses[sent.length - 1];
  });
  const r = await getAttachmentsTool.handler({ rcept_no, mode: "extract", index: 0 }, {} as ToolCtx);
  expect(r).toMatchObject({ markdown: "첨부 본문" });
  expect(sent).toEqual([null, null, download, download]);
});

it("뷰어·목록·파일의 정상 이동을 따르고 마지막 목록 주소에서 상대 경로를 푼다", async () => {
  const first = redirect(`next.do?rcpNo=${rcept_no}`, 301);
  const cancel = vi.spyOn(first.body!, "cancel");
  const { run, urls } = setupResponses(
    first, new Response(node),
    redirect("../v2/list.do"), new Response(attachment("자료.pdf", "file.do")),
    redirect("tmp/step", 303), redirect("../final", 307),
    redirect(`?rcept_no=${rcept_no}`, 308), new Response("모의 PDF"),
  );
  expect(await run({ mode: "extract", index: 0 })).toMatchObject({
    download_url: `${origin}/pdf/v2/file.do`, markdown: "첨부 본문",
  });
  expect(urls).toEqual([
    viewer, `${origin}/dsaf001/next.do?rcpNo=${rcept_no}`,
    download, `${origin}/pdf/v2/list.do`, `${origin}/pdf/v2/file.do`,
    `${origin}/pdf/v2/tmp/step`, `${origin}/pdf/v2/final`, `${origin}/pdf/v2/final?rcept_no=${rcept_no}`,
  ]);
  expect(cancel).toHaveBeenCalledOnce();
});

it.each([
  { stage: "뷰어", location: "//example.invalid/view", before: [] },
  { stage: "목록", location: "?rcp_no=20240101000001", before: [viewer] },
  { stage: "일반 첨부", location: "http://dart.fss.or.kr/file", before: [viewer, download] },
  { stage: "ZIP 첨부", location: "https://user@dart.fss.or.kr/file", before: [viewer, download] },
])("$stage 이동 시 출처·접수번호가 맞지 않으면 전송 전에 응답 본문을 취소한다", async ({ stage, location, before }) => {
  const denied = redirect(location);
  const cancel = vi.spyOn(denied.body!, "cancel");
  const zip = stage === "ZIP 첨부";
  const prior = [new Response(node), new Response(zip ? zipTable : table)].slice(0, before.length);
  const { run, urls } = setupResponses(...prior, denied);
  await expect(run({ mode: "extract", index: 0 })).rejects.toThrow(/출처 또는 접수번호/);
  const target = before.length === 0 ? viewer : before.length === 1 ? download : zip ? `${origin}/files.zip` : file;
  expect(urls).toEqual([...before, target]);
  expect(cancel).toHaveBeenCalledOnce();
});

it("첨부의 두 번째 이동에서 중복 접수번호가 다르면 다음 주소에 요청하지 않는다", async () => {
  const { run, urls } = setupResponses(
    new Response(node), new Response(table), redirect("/step"),
    redirect(`/wrong?rcp_no=${rcept_no}&rcp_no=20240101000001`),
  );
  await expect(run({ mode: "extract", index: 0 })).rejects.toThrow(/접수번호/);
  expect(urls).toEqual([viewer, download, file, `${origin}/step`]);
});

it("주소가 없거나 여러 개인 이동과 HTTP 오류의 본문을 취소한다", async () => {
  const ambiguous = redirect("/first");
  ambiguous.headers.append("Location", "/second");
  for (const response of [ambiguous, new Response("주소 없음", { status: 302 }), new Response("실패", { status: 503 })]) {
    const cancel = vi.spyOn(response.body!, "cancel");
    const { run, urls } = setupResponses(response);
    await expect(run()).rejects.toThrow(response.status === 503 ? /HTTP 503/ : /모호/);
    expect(urls).toEqual([viewer]);
    expect(cancel).toHaveBeenCalledOnce();
  }
});

it("조각 식별자만 바꾼 순환 이동은 같은 요청을 반복하지 않는다", async () => {
  const { run, urls } = setupResponses(redirect("/next"), redirect(viewer + "#repeat"));
  await expect(run()).rejects.toThrow(/순환/);
  expect(urls).toEqual([viewer, `${origin}/next`]);
});

it("서로 다른 주소도 다섯 번까지만 이동하고 한도 초과 응답을 취소한다", async () => {
  const redirects = Array.from({ length: 6 }, (_, i) => redirect(`/step${i + 1}`));
  const cancel = vi.spyOn(redirects[5]!.body!, "cancel");
  const { run, urls } = setupResponses(...redirects);
  await expect(run()).rejects.toThrow(/횟수 한도/);
  expect(urls).toEqual([viewer, ...[1, 2, 3, 4, 5].map((n) => `${origin}/step${n}`)]);
  expect(cancel).toHaveBeenCalledOnce();
});

it("OpenDART 주소로 오는 원문 XBRL ZIP 도 목록에 남기고 주소의 &lang 을 기호로 바꾸지 않는다", async () => {
  const href = `https://opendart.fss.or.kr/cmm/downloadIfrs.do?rcp_no=${rcept_no}&dcm_no=22&lang=ko`;
  const { run } = setup(node, `<tr><td class="tL">사업보고서_IFRS(원문XBRL).zip</td><td><a class="btnFile" href="${href}"></a></td></tr>`);
  expect(await run()).toMatchObject({ count: 1, attachments: [{ index: 0, format: "zip", download_url: href }] });
});
