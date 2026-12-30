/**
 * get_attachments — 공시 첨부파일 목록 조회 + HWP/PDF → 마크다운 추출
 *
 * OpenDART API 는 첨부파일 직접 엔드포인트가 없다. DART 뷰어 HTML 을 스크래핑해야 한다.
 * OpenDartReader 도 동일 패턴. 사실상 업계 표준.
 *
 *   1. 뷰어 HTML  `/dsaf001/main.do?rcpNo=...`  →  JS 변수 `node1['dcmNo']` 추출
 *   2. 다운로드 페이지  `/pdf/download/main.do?rcp_no=&dcm_no=`  →  `<td class="tL">` 파싱
 *   3. 각 첨부 URL (`/pdf/download/pdf.do?...` 등) fetch → Buffer
 *   4. kordoc.parse() 로 HWP/HWPX/PDF/DOCX/XLSX → 마크다운
 *
 * mode="list" — 첨부 목록만 반환 (가볍고 빠름, 파일명·download_url·format 힌트)
 * mode="extract" — 지정한 파일을 다운로드·파싱해 마크다운 반환
 */

import { z } from "zod";
import { DOMParser } from "@xmldom/xmldom";
import { parse as kordocParse } from "kordoc";
import { defineTool } from "./_helpers.js";
import { safeUnzipToMemory } from "../utils/safe-zip.js";
import { VERSION } from "../version.js";

// 브라우저를 사칭하지 않고 도구를 그대로 식별한다. 운영자가 로그에서 트래픽 주체를
// 확인하고 필요하면 차단할 수 있어야 한다.
const USER_AGENT = `korean-dart-mcp/${VERSION} (+https://github.com/chrisryugj/korean-dart-mcp)`;
const DART_ORIGIN = "https://dart.fss.or.kr";
// 원문 XBRL ZIP 의 링크만 OpenDART 주소(cmm/downloadIfrs.do)로 온다.
const DART_ORIGINS = new Set([DART_ORIGIN, "https://opendart.fss.or.kr"]);
const MAX_REDIRECTS = 5;

// 주의: 아래 뷰어/다운로드 경로는 dart.fss.or.kr/robots.txt 가 크롤러에 대해
// Disallow 로 지정한 경로다(/dsaf001/main.do, /pdf/download/). 이 도구는 사용자가
// 지정한 단일 공시(rcept_no)의 첨부목록을 조회할 때만 호출하며, 목록 순회나 대량
// 수집에 사용해서는 안 된다. 공시 원문·재무 데이터는 공식 OpenDART API를 쓴다.

const Input = z
  .object({
    rcept_no: z
      .string()
      .regex(/^\d{14}$/)
      .describe("접수번호 14자리"),
    mode: z
      .enum(["list", "extract"])
      .default("list")
      .describe("list: 첨부 목록만. extract: 파일 하나 다운·파싱해 마크다운"),
    filename: z
      .string()
      .optional()
      .describe("extract 모드에서 정확한 파일명 (주소가 다른 동명 파일은 index도 지정)"),
    index: z
      .number()
      .int()
      .min(0)
      .optional()
      .describe("extract 모드에서 0-based index (filename 우선)"),
    truncate_at: z
      .number()
      .int()
      .min(1000)
      .default(100_000)
      .describe("extract 마크다운 최대 길이"),
    outline_max_items: z
      .number()
      .int()
      .min(0)
      .max(500)
      .default(50)
      .describe(
        "outline(목차) 최대 항목 수. 사업보고서 outline 은 수천 개 → 디폴트 50. 0=outline 생략.",
      ),
    zip_index: z
      .number()
      .int()
      .min(0)
      .optional()
      .describe(
        "ZIP 첨부 안에서 추출할 파일의 index(0부터 시작). 생략하면 전체 목록(all_entries)과 추출 대상(entries)을 반환합니다.",
      ),
  })
  .refine(
    (v) => v.mode !== "extract" || v.filename !== undefined || v.index !== undefined,
    { message: "extract 모드엔 filename 또는 index 중 하나 필수" },
  );

interface Attachment {
  index: number;
  filename: string;
  download_url: string;
  format: string;
}

const EXT_FORMAT: Array<[RegExp, string]> = [
  [/\.hwpx$/i, "hwpx"],
  [/\.hwp$/i, "hwp"],
  [/\.pdf$/i, "pdf"],
  [/\.docx$/i, "docx"],
  [/\.doc$/i, "doc"],
  [/\.xlsx$/i, "xlsx"],
  [/\.xls$/i, "xls"],
  [/\.zip$/i, "zip"],
  [/\.html?$/i, "html"],
];

function detectFormat(filename: string): string {
  for (const [re, fmt] of EXT_FORMAT) {
    if (re.test(filename)) return fmt;
  }
  return "unknown";
}

function canParseZipEntry(format: string): boolean {
  return format !== "unknown" && format !== "zip";
}

/** 같은 노드의 접수번호와 문서번호만 짝짓는다. 단일 페이지도 요청한 접수번호로 한정한다. */
function extractDcmNo(html: string, rcptNo: string): string | null {
  const nodeRe = new RegExp(
    String.raw`\b(node[12])\[['"]rcpNo['"]\]\s*=\s*['"]${rcptNo}['"];\s*\1\[['"]dcmNo['"]\]\s*=\s*['"](\d+)['"]`,
  );
  const nodeMatch = nodeRe.exec(html);
  if (nodeMatch) return nodeMatch[2];

  const singleRe = new RegExp(String.raw`\bviewDoc\s*\(\s*['"]${rcptNo}['"]\s*,\s*['"](\d+)['"]`);
  return singleRe.exec(html)?.[1] ?? null;
}

/** 첨부 링크와 매 이동 주소에 같은 출처·접수번호 기준을 적용한다. */
function dartUrl(href: string, rceptNo: string, base?: string): URL | null {
  let url: URL;
  try {
    url = new URL(href, base);
  } catch {
    return null;
  }
  if (!DART_ORIGINS.has(url.origin) || url.username || url.password) return null;
  // 접수번호가 없는 주소는 허용하되, 중복 키라도 명시한 번호가 모두 일치해야 한다.
  for (const [key, value] of url.searchParams) {
    if (/^(?:rcp|rcpt|rcept)_?no$/i.test(key) && value !== rceptNo) return null;
  }
  return url;
}

/** 파일명 칸과 바로 옆 다운로드 링크만 읽는다. 페이지의 다른 영역은 HTML 파싱에서 제외한다. */
function parseAttachmentTable(html: string, pageUrl: string, rceptNo: string): Attachment[] {
  const cleaned = html.replace(/<!--[\s\S]*?-->/g, "");
  const rowRe =
    /<td\b[^>]*>(?:(?!<\/?td\b)[\s\S])*?<\/td\s*>\s*<td\b[^>]*>\s*<a\b(?:[^"'>]|"[^"]*"|'[^']*')*>/gi;
  const parser = new DOMParser({ onError: () => {} });
  const rows: Attachment[] = [];
  for (const [pair] of cleaned.matchAll(rowRe)) {
    // HTML 파서가 속성 순서·따옴표 차이를 처리하고 파일명과 주소의 문자 참조를 한 번만 푼다.
    // 주소의 "&lang=ko" 는 문자 참조가 아니다. 브라우저도 뒤에 "=" 가 오면 풀지 않는다.
    const source = pair.replace(/&(?=\w+=)/g, "&amp;");
    const doc = parser.parseFromString(`<tr>${source}</a></td></tr>`, "text/html");
    const cells = doc.getElementsByTagName("td");
    const link = cells[1]?.getElementsByTagName("a")[0];
    if (!cells[0]?.getAttribute("class")?.split(/\s+/).includes("tL")) continue;
    if (!link?.getAttribute("class")?.split(/\s+/).includes("btnFile")) continue;
    const filename = cells[0].textContent?.trim();
    const href = link.getAttribute("href")?.trim();
    if (!filename || !href) continue;
    const url = dartUrl(href, rceptNo, pageUrl);
    if (!url) continue;
    rows.push({ index: rows.length, filename, download_url: url.href, format: detectFormat(filename) });
  }
  return rows;
}

async function fetchDart(url: string, rceptNo: string, referer?: string) {
  let current = dartUrl(url, rceptNo);
  const seen = new Set<string>();
  while (current) {
    // 조각 식별자는 서버로 보내지 않으므로 같은 주소의 순환으로 본다.
    current.hash = "";
    const address = current.href;
    if (seen.has(address)) throw new Error("DART 이동 주소가 순환합니다.");
    if (seen.size > MAX_REDIRECTS) throw new Error("DART 이동 횟수 한도를 넘었습니다.");
    seen.add(address);
    const headers = { "User-Agent": USER_AGENT, ...(referer ? { Referer: referer } : {}) };
    const res = await fetch(address, { headers, redirect: "manual" });
    if (res.ok) return { res, finalUrl: address };

    await res.body?.cancel();
    if (![301, 302, 303, 307, 308].includes(res.status)) {
      throw new Error(`DART 요청 실패: HTTP ${res.status}`);
    }
    // 여러 Location 헤더가 하나로 합쳐지면 이동할 주소를 임의로 고르지 않는다.
    const location = res.headers.get("location")?.trim();
    if (!location || /,\s/.test(location)) throw new Error("DART 이동 주소가 없거나 모호합니다.");
    current = dartUrl(location, rceptNo, address);
  }
  throw new Error("DART 요청 주소의 출처 또는 접수번호를 확인할 수 없습니다.");
}

/** 링크를 읽은 내려받기 화면 주소를 Referer 로 보낸다. 없으면 DART 가 HTTP 200 에 0바이트를 준다 (#48) */
async function fetchBinary(url: string, rceptNo: string, pageUrl: string | null): Promise<Buffer> {
  const { res } = await fetchDart(url, rceptNo, pageUrl ?? undefined);
  return Buffer.from(await res.arrayBuffer());
}

type ZipEntry = { name: string; data: Buffer };

function extractZipEntries(buf: Buffer): Promise<ZipEntry[]> {
  return safeUnzipToMemory(buf);
}

interface ListResult {
  dcm_no: string | null;
  viewer_url: string;
  download_page_url: string | null;
  attachments: Attachment[];
  supported: boolean;
  unsupported_reason?: string;
}

async function listAttachments(rcept_no: string): Promise<ListResult> {
  const viewerUrl = `${DART_ORIGIN}/dsaf001/main.do?rcpNo=${rcept_no}`;
  const viewer = await fetchDart(viewerUrl, rcept_no);
  const dcm_no = extractDcmNo(await viewer.res.text(), rcept_no);
  if (!dcm_no) {
    // 거래소공시(pblntf_ty=I) 등 일부는 DART 뷰어에 dcm_no 가 내재되지 않아
    // 첨부파일 다운로드 링크 자체가 존재하지 않는다. DART 표준 API·스크래핑 모두
    // 접근 불가. 본문 텍스트가 필요하면 download_document 로 원문 XML 조회.
    return {
      dcm_no: null,
      viewer_url: viewerUrl,
      download_page_url: null,
      attachments: [],
      supported: false,
      unsupported_reason:
        "DART 뷰어에 dcm_no 가 내재되지 않음 (거래소공시 등). 첨부 직접 접근 불가. 대안: download_document(rcept_no) 로 원문 XML 조회.",
    };
  }
  const dlPageUrl = `${DART_ORIGIN}/pdf/download/main.do?rcp_no=${rcept_no}&dcm_no=${dcm_no}`;
  const page = await fetchDart(dlPageUrl, rcept_no);
  const attachments = parseAttachmentTable(await page.res.text(), page.finalUrl, rcept_no);
  return {
    dcm_no,
    viewer_url: viewerUrl,
    download_page_url: dlPageUrl,
    attachments,
    supported: true,
  };
}

export const getAttachmentsTool = defineTool({
  name: "get_attachments",
  description:
    "공시 첨부파일(HWP/PDF/DOCX/XLSX)을 목록 조회(mode=list) 하거나 다운받아 마크다운으로 추출(mode=extract). " +
    "DART 뷰어 HTML 스크래핑 기반 — OpenDART 표준 API 에 첨부 엔드포인트가 없어 공식 뷰어를 통해 접근. " +
    "extract 모드는 kordoc 엔진으로 HWP/HWPX/PDF/DOCX/XLSX → 마크다운 변환. " +
    "주의: 이 경로는 DART robots.txt 가 크롤러에 Disallow 로 지정한 뷰어 경로다. " +
    "사용자가 지정한 개별 공시 1건에만 사용하고, 공시 목록 순회나 대량 수집에는 쓰지 말 것. " +
    "재무·공시 데이터는 공식 OpenDART API 도구(get_financials 등)를 우선 사용한다.",
  input: Input,
  handler: async (_ctx, args) => {
    const info = await listAttachments(args.rcept_no);
    // outline 잘라내기 헬퍼 — 사업보고서 PDF 는 수천 항목 outline 이라 응답 폭발
    const truncOutline = (
      o: unknown,
    ): { items: unknown; total: number; truncated: boolean } | null => {
      if (!o) return null;
      if (!Array.isArray(o)) return { items: o, total: 1, truncated: false };
      const total = o.length;
      if (args.outline_max_items === 0) {
        return { items: [], total, truncated: total > 0 };
      }
      const items = o.slice(0, args.outline_max_items);
      return { items, total, truncated: total > args.outline_max_items };
    };

    const bodyResult = (markdown: string | null | undefined) => {
      if (!markdown?.trim()) {
        return {
          supported: false,
          error_code: "EMPTY_MARKDOWN",
          error: "첨부 파일에서 본문을 추출하지 못했습니다.",
        };
      }
      const truncated = markdown.length > args.truncate_at;
      let end = args.truncate_at;
      // 길이 단위는 UTF-16을 유지하면서 보조문자를 반으로 자르지 않는다.
      if (truncated && /[\uD800-\uDBFF]/.test(markdown[end - 1]) && /[\uDC00-\uDFFF]/.test(markdown[end])) end--;
      return {
        char_count: markdown.length,
        truncated,
        markdown: truncated ? markdown.slice(0, end) : markdown,
      };
    };

    if (args.mode === "list") {
      return {
        rcept_no: args.rcept_no,
        supported: info.supported,
        dcm_no: info.dcm_no,
        viewer_url: info.viewer_url,
        download_page_url: info.download_page_url,
        count: info.attachments.length,
        attachments: info.attachments,
        unsupported_reason: info.unsupported_reason ?? null,
      };
    }

    if (!info.supported) {
      return {
        rcept_no: args.rcept_no,
        supported: false,
        viewer_url: info.viewer_url,
        unsupported_reason: info.unsupported_reason,
        suggestion: {
          tool: "download_document",
          args: { rcept_no: args.rcept_no, format: "markdown" },
        },
      };
    }

    // extract 모드
    let target: Attachment | undefined;
    if (args.filename) {
      const matches = info.attachments.filter((a) => a.filename === args.filename);
      target = matches[0];
      // 동일 링크가 반복된 경우에는 파일명만으로도 대상이 정해진다.
      if (new Set(matches.map((a) => a.download_url)).size > 1) {
        target = matches.find((a) => a.index === args.index);
        if (!target) {
          throw new Error(
            `동명 첨부 "${args.filename}"의 index를 지정하세요. 선택 가능 번호: ${matches.map((a) => a.index).join(", ")}`,
          );
        }
      }
      if (!target) {
        throw new Error(
          `파일명 일치 없음: "${args.filename}". 사용 가능: ${info.attachments
            .map((a) => a.filename)
            .join(" / ")}`,
        );
      }
    } else if (args.index !== undefined) {
      target = info.attachments[args.index];
      if (!target) {
        throw new Error(
          `index 범위 초과: ${args.index} (총 ${info.attachments.length}개)`,
        );
      }
    }
    if (!target) {
      throw new Error("extract 모드엔 filename 또는 index 필수");
    }

    if (args.zip_index !== undefined && target.format !== "zip") {
      throw new Error("zip_index는 ZIP 첨부에만 지정할 수 있습니다.");
    }

    if (target.format === "unknown") {
      return {
        rcept_no: args.rcept_no,
        filename: target.filename,
        format: target.format,
        download_url: target.download_url,
        supported: false,
        note: "확장자로 포맷 판별 실패. download_url 로 직접 받아 확인.",
      };
    }

    if (target.format === "zip") {
      // XBRL ZIP 은 전용 get_xbrl 로 처리하는 게 적절
      if (/XBRL/i.test(target.filename)) {
        return {
          rcept_no: args.rcept_no,
          filename: target.filename,
          format: "zip",
          download_url: target.download_url,
          supported: false,
          note:
            "get_xbrl에 같은 rcept_no를 넣고 report를 공시 종류에 맞게 지정하세요. " +
            "1분기는 q1, 반기는 half, 3분기는 q3, 사업보고서는 annual(기본값)입니다. " +
            "format은 raw(기본값)로 원본 파일을 저장하고 경로를 받거나, " +
            "markdown으로 주요 계정을, markdown_full로 전체 계정과 계산 검증 결과를 조회할 수 있습니다.",
        };
      }
      const zipBuf = await fetchBinary(target.download_url, args.rcept_no, info.download_page_url);
      const innerFiles = await extractZipEntries(zipBuf);
      if (args.zip_index === undefined) {
        // 기존 entries는 그대로 순회해 추출할 수 있게 두고 전체 목록에도 같은 원본 번호를 쓴다.
        const allEntries = innerFiles.map((f, index) => {
          const format = detectFormat(f.name);
          return { index, name: f.name, size_bytes: f.data.length, format, parsable: canParseZipEntry(format) };
        });
        const entries = allEntries.filter((f) => f.parsable).map(({ parsable, ...entry }) => entry);
        return {
          rcept_no: args.rcept_no,
          filename: target.filename,
          format: "zip",
          download_url: target.download_url,
          size_bytes: zipBuf.length,
          zip_mode: "list",
          total_entries: innerFiles.length,
          parsable_count: entries.length,
          entries,
          all_entries: allEntries,
          note:
            "all_entries는 전체 파일 목록입니다. parsable은 확장자 기준 추출 가능 여부입니다. " +
            "entries에 있는 파일의 index를 zip_index로 지정하면 추출을 시도합니다.",
        };
      }

      const inner = innerFiles[args.zip_index];
      if (!inner) {
        throw new Error(
          `zip_index 범위 초과: ${args.zip_index} (ZIP 내부 ${innerFiles.length}개)`,
        );
      }
      const innerFmt = detectFormat(inner.name);
      if (!canParseZipEntry(innerFmt)) {
        return {
          rcept_no: args.rcept_no,
          filename: target.filename,
          zip_inner_filename: inner.name,
          zip_inner_format: innerFmt,
          size_bytes: inner.data.length,
          supported: false,
          note: "내부 파일이 ZIP 또는 알 수 없는 포맷. 재귀 파싱 미지원.",
        };
      }
      const innerSize = inner.data.length;
      const innerParsed = await kordocParse(inner.data);
      if (!innerParsed.success) {
        return {
          rcept_no: args.rcept_no,
          filename: target.filename,
          zip_inner_filename: inner.name,
          zip_inner_format: innerFmt,
          size_bytes: innerSize,
          supported: false,
          error: innerParsed.error,
          error_code: innerParsed.code,
        };
      }
      return {
        rcept_no: args.rcept_no,
        filename: target.filename,
        zip_inner_filename: inner.name,
        zip_inner_format: innerFmt,
        file_type_detected: innerParsed.fileType,
        size_bytes: innerSize,
        ...bodyResult(innerParsed.markdown),
        warnings: innerParsed.warnings ?? [],
        outline: truncOutline(innerParsed.outline),
        metadata: innerParsed.metadata ?? null,
      };
    }

    const buf = await fetchBinary(target.download_url, args.rcept_no, info.download_page_url);
    // kordoc 내부에서 ArrayBuffer 를 detach 할 수 있어 파싱 전에 크기 캡처
    const sizeBytes = buf.length;
    const parsed = await kordocParse(buf);
    if (!parsed.success) {
      return {
        rcept_no: args.rcept_no,
        filename: target.filename,
        format: target.format,
        download_url: target.download_url,
        size_bytes: sizeBytes,
        supported: false,
        error: parsed.error,
        error_code: parsed.code,
      };
    }

    return {
      rcept_no: args.rcept_no,
      filename: target.filename,
      format: target.format,
      file_type_detected: parsed.fileType,
      download_url: target.download_url,
      size_bytes: sizeBytes,
      ...bodyResult(parsed.markdown),
      warnings: parsed.warnings ?? [],
      outline: truncOutline(parsed.outline),
      metadata: parsed.metadata ?? null,
    };
  },
});
