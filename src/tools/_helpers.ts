/**
 * 툴 공용 유틸
 *  - defineTool: zod 스키마를 JSON Schema 로 자동 변환하며 핸들러에 파싱된 입력을 전달
 *  - resolveCorp: 회사명·종목코드·corp_code 중 무엇이 와도 단일 CorpRecord 로 해석
 *  - normalizeDate: YYYY-MM-DD / YYYYMMDD / YYYY.MM.DD → YYYYMMDD
 */

import { z } from "zod";
import type { CorpCodeResolver, CorpRecord } from "../lib/corp-code.js";
import type { DartClient } from "../lib/dart-client.js";

export interface ToolCtx {
  client: DartClient;
  resolver: CorpCodeResolver;
}

export interface ToolDef {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  handler: (args: unknown, ctx: ToolCtx) => Promise<unknown>;
}

export function defineTool<S extends z.ZodType>(spec: {
  name: string;
  description: string;
  input: S;
  handler: (ctx: ToolCtx, args: z.infer<S>) => Promise<unknown>;
}): ToolDef {
  return {
    name: spec.name,
    description: spec.description,
    // io:"input" → default() 가 있는 필드는 required 에서 제외되어 LLM 가 빈 인자로도 호출 가능
    inputSchema: z.toJSONSchema(spec.input, { io: "input" }) as Record<string, unknown>,
    handler: async (args, ctx) => {
      const parsed = spec.input.parse(args ?? {});
      return spec.handler(ctx, parsed);
    },
  };
}

export function resolveCorp(resolver: CorpCodeResolver, input: string): CorpRecord {
  const record = resolver.resolve(input);
  if (!record) {
    throw new Error(
      `회사를 찾을 수 없습니다: "${input}". ` +
        `resolve_corp_code 로 먼저 정확한 이름을 확인하세요.`,
    );
  }
  return record;
}

/** 상태와 함께 반환되거나 하위 행에 섞인 오류 표시를 판별한다. 원격 오류 본문은 돌려주지 않는다. */
export function hasDartError(data: Record<string, unknown>, expected = "000"): boolean {
  if (data.success === false || (data.status !== undefined && data.status !== expected)) return true;
  return ["error", "error_code", "err_code", "errorCode", "error_message", "error_msg", "err_msg", "errorMessage"]
    .some((key) => {
      const value = data[key];
      if (value == null || value === false || value === 0) return false;
      return typeof value !== "string" || !["", "-", "0", "000"].includes(value.trim());
    });
}

/** OpenDART 는 YYYYMMDD 포맷만 허용. */
export function normalizeDate(input: string): string {
  const digits = input.replace(/\D/g, "");
  if (!/^\d{8}$/.test(digits)) {
    throw new Error(`날짜 형식 오류: "${input}" (YYYY-MM-DD 또는 YYYYMMDD)`);
  }
  return digits;
}

/** 응답에 섞여 오는 세 가지 구분자만 허용하고 날짜의 자동 이월을 거부한다. */
export function calendarDay(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const parts = /^([0-9]{4})([-./]?)([0-9]{2})\2([0-9]{2})$/.exec(input.trim());
  if (!parts || parts[1] === "0000") return null;
  const iso = [parts[1], parts[3], parts[4]].join("-");
  const d = new Date(iso + "T00:00:00Z");
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === iso
    ? parts[1] + parts[3] + parts[4] : null;
}

/** 종료일만 지정해도 해당 일자에서 거슬러 계산한다. 윤일의 대응일은 2월 말일이다. */
export function reportRange(args: { start?: string; end?: string }) {
  const today = new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10);
  const end_de = writtenDay(args.end === undefined ? today : args.end);
  if (!end_de) throw new Error("유효한 달력 날짜를 종료일로 입력하세요.");
  const y = Number(end_de.slice(0, 4)) - 3;
  const md = end_de.slice(4);
  const fallback = String(y).padStart(4, "0") + (md === "0229" ? "0228" : md);
  const bgn_de = writtenDay(args.start === undefined ? fallback : args.start);
  if (!bgn_de) throw new Error("유효한 달력 날짜를 시작일로 입력하세요.");
  if (bgn_de > end_de) throw new Error("시작일이 종료일보다 늦습니다.");
  return { bgn_de, end_de };
}

/** calendarDay 에 "2024년 1월 5일", "2024. 1. 5.", "2024-1-5" 를 더한 것. 주요사항보고서의 결정일과 사용자가 적는 기간이 이렇게 온다. */
export function writtenDay(input: unknown): string | null {
  const text = typeof input === "string" ? input.trim() : "";
  const m = /^(\d{4})\s*년\s*(\d{1,2})\s*월\s*(\d{1,2})\s*일$/.exec(text)
    ?? /^(\d{4}) ?(?<sep>[-./ ]) ?(\d{1,2}) ?\k<sep> ?(\d{1,2})\.?$/.exec(text)?.filter((_, i) => i !== 2);
  return calendarDay(m ? m[1] + m[2].padStart(2, "0") + m[3].padStart(2, "0") : input);
}

/** OpenDART 상태 코드의 뜻. 서버가 보낸 문구 대신 이 글로 원인을 알린다. */
const STATUS_TEXT: Record<string, string> = {
  "010": "등록되지 않은 인증키",
  "011": "사용할 수 없는 인증키",
  "012": "접근할 수 없는 IP",
  "013": "조회된 자료 없음",
  "014": "파일 없음",
  "020": "요청 제한 초과",
  "021": "조회 가능한 회사 수 초과",
  "100": "부적절한 요청 값",
  "101": "부적절한 접근",
  "800": "DART 시스템 점검 중",
  "900": "DART 의 정의되지 않은 오류",
  "901": "인증키 계정의 개인정보 보유기간 만료",
};

/** 예: "[020] 요청 제한 초과". 숫자 세 자리가 아닌 상태는 싣지 않는다. */
export function statusCause(status: unknown): string {
  if (typeof status !== "string" || !/^\d{3}$/.test(status)) return "";
  return `[${status}]` + (STATUS_TEXT[status] ? " " + STATUS_TEXT[status] : "");
}

/** DartClient 가 만든 시간 초과와 HTTP 상태만 원인으로 덧붙인다. 그 밖의 예외 문구는 싣지 않는다. */
export function failureCause(e: unknown): string {
  const text = e instanceof Error ? e.message : "";
  return /^DART (?:응답 시간 초과 \([\d.]+초\)|[\w.]+ → HTTP \d{3})$/.test(text) ? ` (${text})` : "";
}
