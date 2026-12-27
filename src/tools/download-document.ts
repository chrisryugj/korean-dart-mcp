/**
 * download_document — 공시 원문 XML (document.xml) + 마크다운 변환
 *
 * ZIP 으로 반환되는 DART 원문(DART 전용 XML 마크업) 을 해제하여 반환.
 * format:
 *   - "markdown" (기본) → 자체 DART XML 파서로 깔끔한 마크다운 (heading/테이블 보존)
 *   - "raw"              → 원본 XML 문자열
 *   - "text"             → 태그 제거한 plain text (테이블 구조 사라짐)
 *
 * 파일이 크면 변환 후 `truncate_at` 으로 절단 (기본 100k chars).
 *
 * 참고: https://opendart.fss.or.kr/guide/detail.do?apiGrpCd=DS001&apiId=2019003
 */

import { z } from "zod";
import iconv from "iconv-lite";
import { defineTool } from "./_helpers.js";
import { dartXmlToMarkdown, normalizeMarkup } from "../lib/dart-xml.js";
import { safeUnzipToMemory } from "../utils/safe-zip.js";

const Input = z.object({
  rcept_no: z
    .string()
    .regex(/^\d{14}$/)
    .describe("접수번호 14자리 (search_disclosures 의 rcept_no)"),
  format: z
    .enum(["markdown", "raw", "text"])
    .default("markdown")
    .describe("출력 포맷. markdown=DART XML → 마크다운, raw=원본 XML, text=태그 제거"),
  truncate_at: z
    .number()
    .int()
    .min(1000)
    .default(100_000)
    .describe("텍스트 최대 길이 (초과분은 잘림)"),
});

export const downloadDocumentTool = defineTool({
  name: "download_document",
  description:
    "공시서류 원문을 마크다운/원본XML/plain text 로 반환합니다. 기본값 markdown — DART 전용 XML 을 자체 파서로 heading·테이블 보존해 변환. " +
    "기본 10만 자에서 잘립니다. files는 전체 XML 목록이고, file_coverage는 머리글과 구분자를 뺀 파일별 본문 길이(char_count), 반환 길이(returned_char_count), 포함 상태(status)를 표시합니다. " +
    "사업보고서·반기보고서·주요사항보고 등 모든 공시 원문에 사용.",
  input: Input,
  handler: async (_ctx, args) => {
    const buf = await _ctx.client.getZip("document.xml", {
      rcept_no: args.rcept_no,
    });
    const files = await extractZipEntries(buf);
    // DART 는 첨부문서를 **별도 XML 엔트리**로 넣는다(감사보고서 + 재무제표 등).
    // 첫 엔트리만 변환하면 나머지가 조용히 사라진다 — 사용자에겐 "원문에 있는 표가
    // 마크다운에서 누락"으로 보인다 (#3). 모든 XML 엔트리를 파일명 머리글과 함께 잇는다.
    const xmlFiles = files.filter((f) => /\.xml$/i.test(f.name));
    if (!xmlFiles.length) {
      throw new Error(
        `원문 XML 을 찾지 못했습니다. 반환된 파일: ${files.map((f) => f.name).join(", ")}`,
      );
    }
    const render = (xml: string): string => {
      if (args.format === "raw") return xml;
      if (args.format === "text") return xmlToText(xml);
      return dartXmlToMarkdown(xml);
    };

    // 머리글과 구분자도 응답 길이 한도에는 포함하되 파일별 본문에는 세지 않는다.
    const parts: string[] = [];
    let charCount = 0;
    const append = (part: string): number => {
      let returned = Math.min(part.length, Math.max(0, args.truncate_at - charCount));
      // 길이는 UTF-16 단위로 세되 서로게이트 쌍을 반으로 나누지 않는다. 다음 조각은 원래 위치를 쓴다.
      if (returned > 0 && returned < part.length && /[\uD800-\uDBFF]/.test(part[returned - 1])
          && /[\uDC00-\uDFFF]/.test(part[returned])) returned--;
      if (returned) parts.push(part.slice(0, returned));
      charCount += part.length;
      return returned;
    };
    const recovered: string[] = [];
    const privateUse: string[] = [];
    const undecoded: string[] = [];
    const empty: string[] = [];
    let rawCharCount = 0;
    const fileCoverage = xmlFiles.map(({ name, data }, index) => {
      if (index > 0) append("\n\n");
      if (xmlFiles.length > 1) append(`<!-- ${name} -->\n`);
      // 한 첨부의 인코딩이나 변환 오류가 뒤 파일의 본문과 절단 위치를 가리지 않게 한다.
      let xml: string | undefined;
      let text = "";
      try {
        xml = decodeXml(data, (mislabeled, hasPrivateUse) => {
          if (mislabeled) recovered.push(name);
          if (hasPrivateUse) privateUse.push(name);
        });
        rawCharCount += xml.length;
        text = render(xml);
      } catch {
        // 아래에서 해독 실패와 본문 변환 실패를 구분해 원문을 노출하지 않고 알린다.
      }
      if (!text.trim()) {
        (xml === undefined ? undecoded : empty).push(name);
        text = "";
      }
      const returned = append(text);
      const status = !text ? "conversion_failed"
        : !returned ? "omitted"
        : returned < text.length ? "partial"
        : "full";
      return { name, char_count: text.length, returned_char_count: returned, status };
    });

    const warnings: string[] = [];
    if (recovered.length) {
      warnings.push("UTF-8 선언과 달라 CP949로 복원한 파일: " + recovered.join(", ") +
        ". 한글 문서명과 원본 바이트 일치를 확인했습니다.");
    }
    if (privateUse.length) {
      warnings.push("Windows-949 사용자 정의 문자를 보존한 파일: " + privateUse.join(", ") +
        ". 원래 글자 모양은 문서 작성 환경에 따라 다를 수 있습니다.");
    }
    if (undecoded.length) {
      warnings.push("인코딩을 해석하지 못한 파일: " + undecoded.join(", ") +
        ". raw_char_count는 해독한 파일만 집계했습니다.");
    }
    if (empty.length) {
      warnings.push(`내용을 변환하지 못한 파일: ${empty.join(", ")}. format="text" 로 받아 보세요.`);
    }
    const omitted = fileCoverage.filter((f) => f.status === "omitted").length;
    const partial = fileCoverage.filter((f) => f.status === "partial").length;
    if (xmlFiles.length > 1 && (omitted || partial)) {
      warnings.push(`길이 제한으로 본문 미포함 ${omitted}개, 일부 포함 ${partial}개입니다. file_coverage를 확인하세요.`);
    }
    const content = parts.join("");
    return {
      rcept_no: args.rcept_no,
      file: xmlFiles[0].name,
      files: xmlFiles.map((f) => f.name),
      file_coverage: fileCoverage,
      format: args.format,
      size_bytes: xmlFiles.reduce((n, f) => n + f.data.length, 0),
      raw_char_count: rawCharCount,
      char_count: charCount,
      returned_char_count: content.length,
      truncated: charCount > args.truncate_at,
      ...(warnings.length ? { warning: warnings.join(" ") } : {}),
      content,
    };
  },
});

type ZipFile = { name: string; data: Buffer };

function extractZipEntries(buf: Buffer): Promise<ZipFile[]> {
  return safeUnzipToMemory(buf);
}

// 본문과 표의 인라인 서식만 이어 붙인다. 문단과 인접한 칸은 별개의 값으로 남긴다.
const INLINE_TAG = /^<\/?(?:A|SPAN|FONT|B|I|U|S|EM|STRONG|SMALL|BIG|SUB|SUP|STRIKE|INS|DEL|MARK|NOBR)(?=[\s/>])/i;

const XML_ENTITIES: Record<string, string> = {
  "&lt;": "<", "&gt;": ">", "&amp;": "&", "&quot;": '"', "&apos;": "'",
};

function xmlToText(xml: string): string {
  return normalizeMarkup(xml)
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>|<[^>]+>|&(?:lt|gt|amp|quot|apos|#(?:x[0-9a-fA-F]+|\d+));/g, (part, literal?: string) => {
      // CDATA 안의 태그 모양 문자열·부등호·엔티티는 해석하지 않는다.
      if (literal !== undefined) return literal;
      if (INLINE_TAG.test(part)) return "";
      // 일반 본문의 참조는 한 번만 푼다. 숫자 범위는 normalizeMarkup에서 확인했다.
      if (part.startsWith("&#")) {
        const digits = part.slice(2, -1);
        return String.fromCodePoint(Number(digits[0] === "x" ? "0" + digits : digits));
      }
      return XML_ENTITIES[part] ?? " ";
    })
    .replace(/\s+/g, " ")
    .trim();
}

// 일반 해독에 실패한 구형 공시의 복원 근거를 확인한다.
function hasKoreanDocumentName(xml: string): boolean {
  // 주석과 처리 지시문은 빼고 CDATA 안의 태그 예시는 글자로만 읽는다.
  const header = xml.slice(0, 8192).replace(
    /<!--[\s\S]*?(?:-->|$)|<\?[\s\S]*?(?:\?>|$)|<!\[CDATA\[([\s\S]*?)(?:\]\]>|$)/g,
    (_, text?: string) => text?.replace(/</g, "&lt;") ?? "",
  );
  // 첫 문서명만 검사한다. 본문 안의 동명 태그나 속성에 든 한글은 근거가 아니다.
  const tag = /<(DOCUMENT-NAME|BODY)(?=[\s/>])(?:[^"'<>]|"[^"]*"|'[^']*')*>/i.exec(header);
  if (!tag || tag[1].toUpperCase() === "BODY" || tag[0].endsWith("/>")) return false;
  const title = /^([^<]*)<\/DOCUMENT-NAME\s*>/i.exec(header.slice(tag.index + tag[0].length));
  return !!title && /[가-힣]{2}/.test(title[1]);
}

function declaredEncoding(head: string): string {
  // XML 선언이 우선이다. 거래소 HTML은 짧은 형식과 Content-Type 형식을 모두 쓴다.
  const declaration = /^\s*<\?xml\s[^<>]*?\bencoding\s*=\s*["']([^"']*)["']/i.exec(head);
  if (declaration) return declaration[1];
  const header = head
    .replace(/<!--[\s\S]*?(?:-->|$)|<!\[CDATA\[[\s\S]*?(?:\]\]>|$)|<(script|style)(?=[\s/>])[^<>]*?(?:\/\s*>|>[\s\S]*?(?:<\/\1\s*>|$))/gi, "")
    .split(/<body\b|<\/head\b/i, 1)[0];
  // XML 선언에 인코딩이 없더라도 공시의 메타데이터나 삽입된 HTML을 문서 전체에 적용하지 않는다.
  const root = /<([a-z][\w.:-]*)(?=[\s/>])/i.exec(header)?.[1];
  if (!root || !/^(?:html|head|meta)$/i.test(root)) return "utf-8";
  for (const [tag] of header.matchAll(/<meta\s[^<>]*>/gi)) {
    const attributes = new Map<string, string>();
    for (const [, key, double, single, bare] of tag.matchAll(/\s+([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g)) {
      attributes.set(key.toLowerCase(), double ?? single ?? bare);
    }
    const charset = attributes.get("charset");
    if (charset) return charset.replace(/\/$/, "");
    const content = attributes.get("content") ?? "";
    if (attributes.get("http-equiv")?.toLowerCase() === "content-type" || /^text\/html\b/i.test(content)) {
      const match = /(?:^|;)\s*charset\s*=\s*["']?([^"';\s]+)/i.exec(content);
      if (match) return match[1];
    }
  }
  return "utf-8";
}

// Windows-949의 사용자 정의 영역은 ICU windows-949-2000.ucm에서
// C9A1~C9FE, FEA1~FEFE 순으로 U+E000~U+E0BB에 대응한다.
function decodeKoreanReport(buf: Buffer): string | undefined {
  const parts: string[] = [];
  // 사용자 정의 문자가 연속돼도 임시 목록은 한 조각으로 제한한다.
  const size = 64 * 1024;
  for (let start = 0; start < buf.length;) {
    const codes: number[] = [];
    let masked: Buffer | undefined;
    let end = start;
    // 한글 두 글자 사이에도 같은 바이트열이 올 수 있다. 두 바이트 글자는 쪼개지 않는다.
    while (end < buf.length && end - start < size) {
      const lead = buf[end++];
      if (lead < 0x80 || end === buf.length) continue;
      const trail = buf[end++];
      if ((lead === 0xc9 || lead === 0xfe) && trail >= 0xa1 && trail <= 0xfe) {
        codes.push((lead === 0xc9 ? 0xe000 : 0xe05e) + trail - 0xa1);
        // decodeXml이 원본 NUL을 거부했으므로 빈 두 자리를 임시 표시로 쓸 수 있다.
        masked ??= Buffer.from(buf.subarray(start, start + size + 1));
        masked[end - start - 2] = masked[end - start - 1] = 0;
      }
    }
    const bytes = masked ? masked.subarray(0, end - start) : buf.subarray(start, end);
    const text = iconv.decode(bytes, "cp949");
    if (text.includes("\uFFFD") || !iconv.encode(text, "cp949").equals(bytes)) return;
    let next = 0;
    parts.push(masked ? text.replace(/\0\0/g, () => String.fromCharCode(codes[next++])) : text);
    start = end;
  }
  return parts.join("");
}

function decodeXml(buf: Buffer, recovered: (mislabeled: boolean, hasPrivateUse: boolean) => void): string {
  // UTF-16 선언 자체는 UTF-8로 읽을 수 없다. 바이트 순서 표시 또는 XML의 첫 태그로 먼저 판별한다.
  const head = buf.subarray(0, 8192);
  const bom = buf[0] === 0xff && buf[1] === 0xfe ? "utf16le"
    : buf[0] === 0xfe && buf[1] === 0xff ? "utf16be" : undefined;
  const bytes = head.toString("latin1");
  const utf16 = bom ?? (/^(?:[ \t\r\n]\0)*<\0[!?A-Za-z_]\0/.test(bytes) ? "utf16le"
    : /^(?:\0[ \t\r\n])*\0<\0[!?A-Za-z_]/.test(bytes) ? "utf16be" : undefined);
  if (utf16) {
    if (buf.length % 2) throw new Error("UTF-16 원문의 마지막 바이트가 없습니다.");
    const xml = iconv.decode(bom ? buf.subarray(2) : buf, utf16);
    if (/[\0\uD800-\uDFFF]/u.test(xml)) throw new Error("UTF-16 원문의 문자 구성이 잘못됐습니다.");
    return xml;
  }
  const enc = declaredEncoding(head.toString("utf8")).trim().toLowerCase();
  if (buf.includes(0) || /^(?:utf[-_]?16|ucs[-_]?2)/.test(enc)) {
    throw new Error("원문 바이트의 문자 인코딩을 확인할 수 없습니다.");
  }
  const utf8 = enc === "utf-8" || enc === "utf8";
  const xml = utf8 ? buf.toString("utf8") : iconv.decode(buf, enc);
  // 손상된 바이트를 대체 문자로 바꾼 결과는 완전한 본문이 아니다. 원래 있던 UTF-8 대체 문자는 보존한다.
  if (xml.includes("\uFFFD") && (!utf8 || !Buffer.from(xml).equals(buf))) {
    // 일부 구형 공시는 UTF-8로 명시한 XML을 실제로는 한국어 코드 페이지로 저장했다.
    // 일반적인 잘림이나 손상을 한글로 오인하지 않도록 DART 문서 구조와 역변환을 모두 확인한다.
    if ((utf8 || /^(?:cp949|windows-?949|euc-?kr)$/.test(enc)) &&
        /^\s*<\?xml\s[^<>]*?\bencoding\s*=\s*["'](?:utf-?8|cp949|windows-?949|euc-?kr)["'][^<>]*\?>\s*<DOCUMENT(?:\s|>)/i.test(bytes)) {
      const korean = decodeKoreanReport(buf);
      if (korean && hasKoreanDocumentName(korean)) {
        recovered(utf8, /[\uE000-\uE0BB]/.test(korean));
        return korean;
      }
    }
    throw new Error("원문에 해독할 수 없는 바이트가 있습니다.");
  }
  return xml;
}
