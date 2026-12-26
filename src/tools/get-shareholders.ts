/**
 * get_shareholders — 지배구조 4개 섹션을 병렬로 합성해 단일 뷰로 반환
 *
 * 정기보고서 내 지배구조 관련 4개 섹션을 한 번의 도구 호출로 수집.
 *  - 최대주주 현황 (hyslrSttus)
 *  - 최대주주 변동 (hyslrChgSttus)
 *  - 소액주주 현황 (mrhlSttus)
 *  - 주식의 총수 (stockTotqySttus)
 *
 * 같은 기간을 get_periodic_report 로 4번 호출하는 것 대비 1/4 왕복.
 * 섹션 단일 조회가 필요하면 get_periodic_report.
 */

import { z } from "zod";
import { defineTool, failureCause, resolveCorp } from "./_helpers.js";
import { periodicDifferences, periodicRows, type PeriodicResponse } from "./_periodic-rows.js";

const REPORT_CODE = {
  q1: "11013",
  half: "11012",
  q3: "11014",
  annual: "11011",
} as const;

const SECTIONS = {
  largest_shareholder: "hyslrSttus",
  largest_shareholder_changes: "hyslrChgSttus",
  minority_shareholders: "mrhlSttus",
  total_stocks: "stockTotqySttus",
} as const;

type SectionKey = keyof typeof SECTIONS;

const Input = z.object({
  corp: z.string().min(1).describe("회사명/종목코드/corp_code"),
  year: z.number().int().min(2015),
  report: z.enum(["q1", "half", "q3", "annual"]).default("annual"),
  sections: z
    .array(z.enum(Object.keys(SECTIONS) as [SectionKey, ...SectionKey[]])).min(1)
    .optional()
    .describe("조회할 섹션 (미지정 시 4개 모두)"),
});

export const getShareholdersTool = defineTool({
  name: "get_shareholders",
  description:
    "지배구조 스냅샷: 최대주주·변동·소액주주·주식총수 4개 섹션을 한 번에 합성 조회. " +
    "(특정 섹션만 필요하면 get_periodic_report 로 단일 조회 가능.)",
  input: Input,
  handler: async (ctx, args) => {
    const record = resolveCorp(ctx.resolver, args.corp);
    const reprt_code = REPORT_CODE[args.report];
    const bsns_year = String(args.year);
    const targets = [...new Set(args.sections ?? (Object.keys(SECTIONS) as SectionKey[]))];
    const scope = { corp_code: record.corp_code, bsns_year, reprt_code };
    const results = await Promise.all(
      targets.map(async (section) => {
        const endpoint = SECTIONS[section];
        try {
          const raw = await ctx.client.getJson<PeriodicResponse>(endpoint + ".json", scope);
          const result = periodicRows(raw, scope, true);
          return {
            section, endpoint, ...result,
            ...(result.status === "013" && !result.partial ? { message: "조회된 자료가 없습니다." } : {}),
          };
        } catch (e) {
          return { section, endpoint, status: null, count: 0, partial: true, items: [],
            error: "주주 현황을 조회하지 못했습니다." + failureCause(e) };
        }
      }),
    );
    const notes = periodicDifferences(results.flatMap((r) => r.items));
    if (results.some((r) => r.partial)) notes.push("일부 섹션은 완전한 결과를 확인하지 못했습니다.");
    return {
      resolved: record, year: args.year, report: args.report, sections: results,
      partial: notes.length > 0,
      ...(notes.length ? { warning: notes.join(" ") } : {}),
    };
  },
});
