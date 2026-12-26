/**
 * disclosure_anomaly — 공시·회계 이상 징후 탐지 (킬러 포인트)
 *
 * 공시 이력과 감사인·감사의견 이력을 교차해 회계·거버넌스 위험 신호를 점수화.
 *
 * 시그널:
 *   1. 정정공시 비율 — report_nm 에 "[기재정정]"/"[첨부정정]" 포함 비율
 *   2. 감사인 교체 — 지정 연도 범위의 감사인 이름이 바뀌면 +
 *   3. 감사의견 비적정 — "적정" 이외 의견(한정/부적정/의견거절)
 *   4. 자본 스트레스 — 유상증자·CB·자사주 처분 공시 빈도
 *
 * 점수 0-100. 해석은 LLM 에게 위임하되, 핵심 flag 와 evidence 를 구조화해서 제공.
 */

import { z } from "zod";
import { defineTool, normalizeDate, resolveCorp } from "./_helpers.js";

const Input = z.object({
  corp: z.string().min(1).describe("회사명/종목코드/corp_code"),
  start: z.string().optional().describe("기간 시작 (기본: 3년 전)"),
  end: z.string().optional().describe("기간 종료 (기본: 오늘)"),
  audit_years: z
    .array(z.number().int().min(2015))
    .optional()
    .describe("감사인·의견 비교할 연도 (미지정 시 기간의 최근 3년)"),
});

interface ListItem {
  rcept_no: string;
  corp_name: string;
  report_nm: string;
  rcept_dt: string;
  rm?: string;
  [k: string]: string | undefined;
}

interface DartListResp {
  status: string;
  message: string;
  page_no?: number;
  page_count?: number;
  total_count?: number;
  total_page?: number;
  list?: ListItem[];
}

interface AuditItem {
  bsns_year?: string; // "제55기 (당기)" 또는 "제55기". 당기가 맨 앞에 오고, 연결과 별도로 두 번 온다.
  adtor?: string; // 감사인
  adt_opinion?: string; // 감사의견
  emphs_matter?: string; // 강조사항
  [k: string]: string | undefined;
}

function ymd(d: Date): string {
  return d.toISOString().slice(0, 10).replace(/-/g, "");
}

function defaultRange(args: { start?: string; end?: string }): { bgn_de: string; end_de: string } {
  const end = args.end ? normalizeDate(args.end) : ymd(new Date());
  let bgn: string;
  if (args.start) {
    bgn = normalizeDate(args.start);
  } else {
    const d = new Date();
    d.setFullYear(d.getFullYear() - 3);
    bgn = ymd(d);
  }
  return { bgn_de: bgn, end_de: end };
}

/** 값이 없으면 "-" 나 "해당사항 없음" 이 온다. */
function auditText(s: string | undefined): string | null {
  const text = s?.replace(/\s+/g, " ").trim() ?? "";
  return /^(-|(해당사항)?없음)?$/.test(compact(text)) ? null : text;
}

/** "삼일\n회계법인", "적 정" 처럼 낱말 안에도 공백이 섞여 온다. */
function compact(s: string | null | undefined): string {
  return (s ?? "").replace(/\s+/g, "");
}

/** 감사인 교체가 회사의 선택이 아닐 수 있다는 안내. 이 응답만으로는 지정 교체인지 알 수 없다. */
const AUDITOR_ROTATION_NOTE =
  "주권상장법인은 6개 사업연도 연속으로 감사인을 자유선임하면 증권선물위원회가 지정한 감사인으로 바뀐다" +
  "(외부감사법 제11조제2항, 주기적 지정). 교체만으로는 이상 징후가 아닐 수 있다.";

/** "부적정"과 "비적정"에도 "적정"이 들어 있어 낱말만 찾으면 적정으로 읽힌다. */
export function isNonCleanOpinion(opinion: string | null): boolean {
  return /[부비]적정|한정|거절|adverse|disclaimer|(?<!un)qualified/i.test(compact(opinion));
}

export const disclosureAnomalyTool = defineTool({
  name: "disclosure_anomaly",
  description:
    "회계·거버넌스 이상 징후 스코어: 정정공시 비율, 감사인 교체, 감사의견 비적정, 자본 스트레스. " +
    "점수 0-100 + 개별 flag 와 evidence 를 구조화해 반환. " +
    "LLM 이 판단을 내릴 수 있는 데이터 프레임 제공 (직접 권고하지 않음).",
  input: Input,
  handler: async (ctx, args) => {
    const record = resolveCorp(ctx.resolver, args.corp);
    const { bgn_de, end_de } = defaultRange(args);

    // 1. 공시 목록 수집 (페이지 순회)
    const disclosures: ListItem[] = [];
    let page_no = 1;
    while (true) {
      const raw = await ctx.client.getJson<DartListResp>("list.json", {
        corp_code: record.corp_code,
        bgn_de,
        end_de,
        page_no,
        page_count: 100,
      });
      if (raw.status !== "000") {
        if (raw.status === "013") break; // 검색 결과 없음
        throw new Error(`DART list 오류 [${raw.status}]: ${raw.message}`);
      }
      disclosures.push(...(raw.list ?? []));
      if (!raw.total_page || page_no >= raw.total_page) break;
      page_no++;
      if (page_no > 20) break; // 상한
    }

    // 정정공시 비율
    const amendments = disclosures.filter((d) =>
      /\[(기재정정|첨부정정|첨부추가)\]/.test(d.report_nm),
    );
    const amendment_ratio = disclosures.length
      ? amendments.length / disclosures.length
      : 0;

    // 자본 스트레스 공시 (이벤트 키워드)
    const capitalStress = disclosures.filter((d) =>
      /(유상증자|전환사채|신주인수권부사채|교환사채|자기주식\s*처분결정)/.test(d.report_nm),
    );

    // 2. 감사인·의견 시계열
    const endYear = parseInt(end_de.slice(0, 4), 10);
    const years =
      args.audit_years && args.audit_years.length > 0
        ? args.audit_years.slice().sort((a, b) => a - b)
        : [endYear - 2, endYear - 1, endYear];

    const auditResults = await Promise.all(
      years.map(async (year) => {
        try {
          const raw = await ctx.client.getJson<{
            status: string;
            message: string;
            list?: AuditItem[];
          }>("accnutAdtorNmNdAdtOpinion.json", {
            corp_code: record.corp_code,
            bsns_year: String(year),
            reprt_code: "11011",
          });
          if (raw.status !== "000") {
            return { year, status: raw.status, message: raw.message, items: [] as AuditItem[] };
          }
          return { year, status: raw.status, items: raw.list ?? [] };
        } catch (e) {
          return {
            year,
            error: e instanceof Error ? e.message : String(e),
            items: [] as AuditItem[],
          };
        }
      }),
    );

    const auditTimeline = auditResults.map((r) => {
      // 당기의 연결과 별도 행을 함께 본다. 어느 한쪽만 비적정이어도 그 의견을 앞세운다.
      const current = r.items.filter((i) => compact(i.bsns_year) === compact(r.items[0].bsns_year));
      const values = (key: "adtor" | "adt_opinion" | "emphs_matter") =>
        current.map((i) => auditText(i[key])).filter((v): v is string => v !== null);
      const opinions = values("adt_opinion");
      return {
        year: r.year,
        auditor: compact(values("adtor")[0]) || null,
        opinion: opinions.find(isNonCleanOpinion) ?? opinions[0] ?? null,
        emphasis: values("emphs_matter")[0] ?? null,
        status: r.status ?? null,
        message: (r as { message?: string }).message ?? null,
      };
    });

    const auditors = auditTimeline.map((a) => a.auditor).filter((x): x is string => Boolean(x));
    const uniqueAuditors = Array.from(new Set(auditors));
    const auditorPath = auditors.filter((name, i) => name !== auditors[i - 1]);
    const auditor_changes = Math.max(0, auditorPath.length - 1);

    const nonCleanOpinions = auditTimeline.filter((a) => isNonCleanOpinion(a.opinion));

    // 3. 점수 계산 (0-100)
    let score = 0;
    const flags: Array<{ flag: string; points: number; evidence: unknown; note?: string }> = [];

    if (amendment_ratio > 0.2) {
      flags.push({
        flag: "high_amendment_ratio",
        points: 30,
        evidence: { ratio: amendment_ratio, total: disclosures.length, amended: amendments.length },
      });
      score += 30;
    } else if (amendment_ratio > 0.1) {
      flags.push({
        flag: "elevated_amendment_ratio",
        points: 15,
        evidence: { ratio: amendment_ratio, total: disclosures.length, amended: amendments.length },
      });
      score += 15;
    }

    if (auditor_changes >= 1) {
      const pts = auditor_changes >= 2 ? 30 : 10; // 한 번은 주기적 지정일 수 있어 그것만으로 관찰(15점)에 들지 않게 한다
      flags.push({
        flag: "auditor_change",
        points: pts,
        evidence: { changes: auditor_changes, timeline: auditTimeline },
        note: AUDITOR_ROTATION_NOTE,
      });
      score += pts;
    }

    if (nonCleanOpinions.length > 0) {
      flags.push({
        flag: "non_clean_audit_opinion",
        points: 40,
        evidence: nonCleanOpinions,
      });
      score += 40;
    }

    if (capitalStress.length >= 3) {
      flags.push({
        flag: "capital_stress_cluster",
        points: 10,
        evidence: {
          count: capitalStress.length,
          samples: capitalStress.slice(0, 5).map((d) => ({
            rcept_no: d.rcept_no,
            report_nm: d.report_nm,
            rcept_dt: d.rcept_dt,
          })),
        },
      });
      score += 10;
    }

    score = Math.min(100, score);

    const verdict: "red_flag" | "warning" | "watch" | "clean" =
      score >= 70 ? "red_flag" : score >= 40 ? "warning" : score >= 15 ? "watch" : "clean";

    const summary_text = buildAnomalySummary({
      corpName: record.corp_name,
      score,
      verdict,
      flags: flags.map((f) => f.flag),
      stats: {
        disclosures_total: disclosures.length,
        amendments: amendments.length,
        amendment_ratio,
        capital_stress_filings: capitalStress.length,
        auditor_changes,
        non_clean_opinions: nonCleanOpinions.length,
      },
      bgn_de,
      end_de,
      auditors: auditorPath,
    });

    return {
      resolved: record,
      period: { start: bgn_de, end: end_de },
      audit_years: years,
      score,
      verdict,
      summary_text,
      flags,
      stats: {
        disclosures_total: disclosures.length,
        amendments: amendments.length,
        amendment_ratio: Number(amendment_ratio.toFixed(3)),
        capital_stress_filings: capitalStress.length,
        auditor_changes,
        unique_auditors: uniqueAuditors,
      },
      audit_timeline: auditTimeline,
      note: "verdict 는 휴리스틱. 실제 투자 판단은 원문(download_document) 확인 필수.",
    };
  },
});

function buildAnomalySummary(p: {
  corpName: string;
  score: number;
  verdict: string;
  flags: string[];
  stats: {
    disclosures_total: number;
    amendments: number;
    amendment_ratio: number;
    capital_stress_filings: number;
    auditor_changes: number;
    non_clean_opinions: number;
  };
  bgn_de: string;
  end_de: string;
  auditors: string[];
}): string {
  const verdictKo: Record<string, string> = {
    red_flag: "🚨 적색경보",
    warning: "⚠️ 경고",
    watch: "👀 관찰",
    clean: "✅ 이상 없음",
  };
  const head = `${p.corpName} (${p.bgn_de}~${p.end_de}): ${verdictKo[p.verdict] ?? p.verdict}, 점수 ${p.score}/100.`;

  const parts: string[] = [];
  if (p.stats.amendments > 0) {
    parts.push(
      `정정공시 ${p.stats.amendments}/${p.stats.disclosures_total}건 (${(p.stats.amendment_ratio * 100).toFixed(1)}%)`,
    );
  }
  if (p.stats.auditor_changes > 0) {
    parts.push(`감사인 ${p.stats.auditor_changes}회 교체 (${p.auditors.join(" → ")}): 주기적 지정에 따른 교체일 수 있음`);
  }
  if (p.stats.non_clean_opinions > 0) {
    parts.push(`비적정 감사의견 ${p.stats.non_clean_opinions}건`);
  }
  if (p.stats.capital_stress_filings >= 3) {
    parts.push(`자본 스트레스 공시 ${p.stats.capital_stress_filings}건`);
  }
  const body = parts.length > 0 ? ` 주요 지표: ${parts.join(" · ")}.` : " 모든 지표 정상 범위.";
  return head + body;
}
