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
import { defineTool, failureCause, reportRange, resolveCorp, statusCause } from "./_helpers.js";

const Input = z.object({
  corp: z.string().min(1).describe("회사명/종목코드/corp_code"),
  start: z.string().optional().describe("기간 시작 (기본: 종료일의 3년 전)"),
  end: z.string().optional().describe("기간 종료 (기본: 한국 시간 오늘)"),
  audit_years: z
    .array(z.number().int().min(2015))
    .optional()
    .describe("감사인·의견 비교할 연도 (미지정 시 사업보고서가 나온 최근 3년)"),
});

/** 공시가 가장 많은 축인 삼성전자가 3년에 41쪽(4,027건)이다. */
const MAX_PAGES = 100;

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
  bsns_year?: string; // "제55기 (당기)" 또는 "제55기". 연결·별도와 전기 행의 순서는 보장되지 않는다.
  adtor?: string; // 감사인
  adt_opinion?: string; // 감사의견
  emphs_matter?: string; // 강조사항
  [k: string]: string | undefined;
}

/** 값이 없으면 "-", "해당사항 없음", "특이사항 없음." 처럼 온다. */
function auditText(s: unknown): string | null {
  if (typeof s !== "string") return null;
  const text = s.replace(/\s+/g, " ").trim();
  return /^((해당|(해당|특이|특기|지적|강조)사항)?없음)?$/.test(compact(text).replace(/^["'-]+|["'.]+$/g, "")) ? null : text;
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

/** "적정의견" 말고도 "적정(공정)", "별도 : 적정 연결 : 적정" 처럼 적는다. 다른 말이 남으면 적정으로 보지 않는다. */
function isCleanOpinion(opinion: string): boolean {
  const text = compact(opinion);
  const rest = text.replace(/적정|unqualified|unmodified|opinion|감사|의견|공정|별도|연결|재무제표|예외사항없음|[(),:·/]/gi, "");
  return /적정|unqualified|unmodified/i.test(text) && !isNonCleanOpinion(text) && !rest;
}

/** 회사마다 다르게 적는 기수를 "제7기(당기)" 꼴로 맞춘다. */
function termLabel(term: string): string {
  return compact(term).replace(/（/g, "(").replace(/）/g, ")")
    .replace(/\([^()]*$/, "$&)") // 제20기(당기
    .replace(/^([^()]*)\)$/, "$1") // 제69기 당기)
    .replace(/\([^()]*~[^()]*\)$/, "") // 제56기(당기) (2022.1.1~2022.12.31)
    .replace(/^FY(?=\d{4})/i, "") // FY2024 (당기)
    .replace(/^(제?\d+기(?:\(\d{4}년\))?)(연간|\((?:당|전+)기\))\1.*$/, "$1$2") // 제17기(당기) 제17기(당반기): 한 칸에 분기·반기도 적은 것
    .replace(/연간$/, "") // 제30기 연간
    .replace(/당(?:분기말?|기말)/, "당기") // 사업보고서의 당기 칸을 분기 서식 이름으로 적은 것
    .replace(/^(제?\d+)(?:기\((당|전+)\)|\((당|전+)\)기|\((당|전+)기\))$/, "$1기($2$3$4기)") // 제7(당)기, 제4(당기)
    .replace(/(^|\(|제)0+(?=[1-9]\d*기)/, "$1"); // 제07기
}

/** 당기 표시를 우선하고, 표시가 없는 연결·별도도 같은 기수일 때만 합친다. */
function currentAuditRows(items: AuditItem[], year: number, corpCode: string): {
  rows: AuditItem[];
  message?: string;
} {
  const unknown = { rows: [], message: "당기 감사정보 미확인" };
  if (!Array.isArray(items)) return unknown;

  type Period = number | "연도" | "당기";
  const groups = new Map<Period, AuditItem[]>();
  const marks = new Set<Period>();
  const priors = new Set<number>();
  let latest = 0;
  for (const item of items) {
    if (!item || typeof item !== "object") return unknown;
    if (item.corp_code !== undefined && item.corp_code !== corpCode) continue;
    if (item.reprt_code !== undefined && item.reprt_code !== "11011") continue;
    // 빈 자리 표시만 있는 행은 당기의 식별 근거도, 반대 근거도 아니다.
    if ([item.bsns_year, item.adtor, item.adt_opinion, item.emphs_matter].every(
      (v) => v == null || (typeof v === "string" && auditText(v) === null))) continue;
    if (typeof item.bsns_year !== "string") return unknown;

    // "2024년(제21기)" 와 "제18기(2024년)" 은 연도로 당기인지 가리고 기수로 묶는다.
    let label = termLabel(item.bsns_year);
    const dated = label.match(/^(\d{4})(?:년도?)?\((제?\d+기)\)$/) ?? label.match(/^(?=.*\((\d{4})(?:년도?)?\)$)(제?\d+기)/);
    if (dated && Number(dated[1]) > year) continue;
    if (/[분반]기|설립/.test(label)) continue; // "2022년 상반기" 검토 의견과 "제1기 (설립시점)" 은 당기의 감사의견이 아니다
    if (dated) label = dated[2] + (Number(dated[1]) === year ? "(당기)" : "(전기)");
    if (/전기|전년/.test(label)) {
      if (label.includes("당기")) return unknown;
      const prior = label.match(/제?([1-9]\d{0,3})기/);
      if (prior) priors.add(Number(prior[1]));
      continue;
    }
    const rest = label.replace(/^(?:\(당기\)|당기)|(?:\(당기\)|당기)$/, "");
    const current = rest !== label;
    const term = current ? rest.replace(/^\(([^()]+)\)$/, "$1") : rest;
    const ordinal = term.match(/^제?([1-9]\d{0,3})기$/);
    const calendar = term.match(/^(\d{4})(?:년도?)?$/);
    let key: Period;
    if (ordinal) {
      key = Number(ordinal[1]);
      latest = Math.max(latest, key);
    } else if (calendar) {
      if (Number(calendar[1]) !== year) {
        if (current) return unknown;
        continue;
      }
      key = "연도";
    } else if (current && !/\d/.test(term)) {
      key = "당기"; // 기수를 적지 않았거나 "제××기" 로 남긴 것
    } else {
      return unknown;
    }
    if (current) marks.add(key);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(item);
  }

  // 전기까지 "당기" 로 적은 회사가 있다. 가장 큰 기수가 당기이고, 다음 해 보고서와 대조한 9건이 모두 그랬다.
  // 같은 기수가 당기와 전기에 모두 있으면 합병 전후 두 회사의 표가 섞인 것이라 고르지 않는다.
  const terms = [...marks].filter((key) => typeof key === "number");
  if (marks.size > 1 && (terms.length < marks.size || terms.some((key) => priors.has(key)))) return unknown;
  const marked = marks.size > 1 ? Math.max(...terms) : [...marks][0];

  // 연도나 "당기"만 적힌 행에서 몇 기인지 역산할 수 없다.
  if (groups.size > 1 && (groups.has("연도") || groups.has("당기"))) return unknown;
  if (marked === undefined && latest && latest <= Math.max(0, ...priors)) return unknown;
  // 연결재무제표가 없는 회사는 당기 행 하나가 "-" 로만 온다.
  const rows = groups.get(marked ?? (groups.has("연도") ? "연도" : latest))?.filter((item) =>
    [item.adtor, item.adt_opinion, item.emphs_matter].some((v) => auditText(v) !== null));
  if (!rows?.length) return unknown;

  // 접수번호의 크기나 행 순서로 정정 전후의 유효본을 추측하지 않는다.
  const receipts = new Set(rows.map((item) => item.rcept_no));
  if (receipts.size > 1 || rows.some(({ rcept_no }) =>
    rcept_no !== undefined && (typeof rcept_no !== "string" || !/^\d{14}$/.test(rcept_no)))) {
    return { rows: [], message: "당기 감사정보 미확인(접수번호 혼재 또는 오류)" };
  }
  return { rows };
}

export const disclosureAnomalyTool = defineTool({
  name: "disclosure_anomaly",
  description:
    "회계·거버넌스 이상 징후 스코어: 정정공시 비율, 감사인 교체, 감사의견 비적정, 자본 스트레스. " +
    "점수 0-100 + 개별 flag 와 evidence 를 구조화해 반환. " +
    "audit_incomplete가 참이면 확인된 항목만 집계하므로 clean을 감사의견 적정으로 해석하지 마세요. " +
    "LLM 이 판단을 내릴 수 있는 데이터 프레임 제공 (직접 권고하지 않음).",
  input: Input,
  handler: async (ctx, args) => {
    const record = resolveCorp(ctx.resolver, args.corp);
    const { bgn_de, end_de } = reportRange(args);

    // 1. 공시 목록 수집 (페이지 순회)
    const disclosures: ListItem[] = [];
    let page_no = 1;
    let list_truncated = false;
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
      if (page_no > MAX_PAGES) {
        list_truncated = true;
        break;
      }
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
    const now = new Date(Date.now() + 9 * 3600_000); // 한국 시간
    const endYear = Math.min(parseInt(end_de.slice(0, 4), 10), now.getUTCFullYear());
    const explicitYears = !!args.audit_years?.length;
    const years = explicitYears
      ? args.audit_years!.slice().sort((a, b) => a - b)
      : [endYear - 2, endYear - 1, endYear];

    const readAudit = async (year: number) => {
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
          const status = typeof raw.status === "string" && /^\d{3}$/.test(raw.status) ? raw.status : null;
          return { year, status, cause: status === null ? "" : ` (${statusCause(status)})`, items: [] as AuditItem[] };
        }
        return { year, status: raw.status, cause: "", items: raw.list ?? [] };
      } catch (e) {
        return { year, status: null, cause: failureCause(e), items: [] as AuditItem[] };
      }
    };
    const auditResults = await Promise.all(years.map(readAudit));

    // 올해 사업보고서는 결산 뒤에, 작년 것은 3월 말까지 나온다. 아직 없으면 그 앞 해를 읽어 비교할 3년을 채운다.
    const lastDue = now.getUTCFullYear() - (now.getUTCMonth() < 3 ? 2 : 1);
    while (!explicitYears && years[2] > lastDue && auditResults[2].status === "013") {
      years.pop();
      auditResults.pop();
      years.unshift(years[0] - 1);
      auditResults.unshift(await readAudit(years[0]));
    }

    const auditTimeline = auditResults.map((r) => {
      // 당기의 연결과 별도 행을 함께 본다. 어느 한쪽만 비적정이어도 그 의견을 앞세운다.
      const { rows: current, message } = r.status === "000"
        ? currentAuditRows(r.items, r.year, record.corp_code)
        : { rows: [], message: r.status === "013" ? "감사정보 없음" : "감사정보 조회 실패" + r.cause };
      const values = (key: "adtor" | "adt_opinion" | "emphs_matter") =>
        current.map((i) => auditText(i[key])).filter((v): v is string => v !== null);
      // "삼일회계법인 삼일회계법인" 처럼 분기마다 되풀이해 적거나 "회게법인" 으로 잘못 적은 이름을 하나로 본다.
      const names = [...new Set(values("adtor").map((v) => compact(v).replace(/회게법인/g, "회계법인").replace(/^(.+?)\1+$/, "$1")))];
      const opinions = values("adt_opinion");
      const unread = opinions.find((v) => !isNonCleanOpinion(v) && !isCleanOpinion(v));
      const incomplete = opinions.length !== current.length || unread !== undefined;
      return {
        year: r.year,
        auditor: names.length === 1 ? names[0] : null,
        opinion: opinions.find(isNonCleanOpinion) ?? (incomplete ? null : opinions[0] ?? null),
        emphasis: values("emphs_matter")[0] ?? null,
        status: r.status ?? null,
        message: message ?? (names.length > 1 ? "당기 감사인 상충" : incomplete ? "당기 감사의견 미확인" + (unread ? `: ${unread.slice(0, 80)}` : "")
          : !names.length ? "당기 감사인 미확인" : null),
      };
    });

    // 가운데 해를 확인하지 못해도 앞뒤 감사인이 다르면 적어도 한 번은 바뀌었다.
    const auditors = auditTimeline.map((a) => a.auditor);
    const uniqueAuditors = Array.from(new Set(auditors.filter((x): x is string => x !== null)));
    const auditorPath = auditors.filter((name, i) => name !== auditors[i - 1]);
    const known = auditors.filter((name) => name !== null);
    const auditor_changes = known.filter((name, i) => i > 0 && name !== known[i - 1]).length;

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

    const auditIssues = auditTimeline.filter((a) => a.message).map((a) => a.year + "년 " + a.message);
    const summary_text = buildAnomalySummary({
      corpName: record.corp_name,
      score,
      verdict,
      auditIssues,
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
      auditors: auditorPath.map((name) => name ?? "미확인"),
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
        disclosures_truncated: list_truncated,
        amendments: amendments.length,
        amendment_ratio: Number(amendment_ratio.toFixed(3)),
        capital_stress_filings: capitalStress.length,
        auditor_changes,
        unique_auditors: uniqueAuditors,
      },
      audit_incomplete: auditIssues.length > 0,
      audit_timeline: auditTimeline,
      note: "verdict 는 휴리스틱. 실제 투자 판단은 원문(download_document) 확인 필수.",
    };
  },
});

function buildAnomalySummary(p: {
  corpName: string;
  score: number;
  verdict: string;
  auditIssues: string[];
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
    clean: p.auditIssues.length ? "확인된 항목만 집계" : "✅ 이상 없음",
  };
  const head = `${p.corpName} (${p.bgn_de}~${p.end_de}): ${verdictKo[p.verdict] ?? p.verdict}, 점수 ${p.score}/100.`;

  const parts: string[] = [...p.auditIssues];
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
