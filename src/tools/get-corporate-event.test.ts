import { expect, it } from "vitest";
import type { ToolCtx } from "./_helpers.js";
import { getCorporateEventTool, pickEventDate } from "./get-corporate-event.js";

// 네이버 2021~2024년 조회의 실제 응답에서 필요한 항목만 남겼다. rcept_dt 는 오지 않는다.
const disposal2024 = { rcept_no: "20240701000614", dp_dd: "2024년 07월 01일" };
const disposal2022 = { rcept_no: "20260323001224", dp_dd: "2022년 04월 01일" }; // 2026년에 정정한 2022년 결정
const merger2023 = { rcept_no: "20230201000001", bddd: "2023년 01월 31일" };

it("rcept_dt 가 없는 응답도 결정일로 날짜를 채우고 최신순으로 합친다", async () => {
  const lists: Record<string, object[]> = {
    "tsstkDpDecsn.json": [disposal2022, disposal2024],
    "cmpMgDecsn.json": [merger2023],
  };
  const ctx = {
    resolver: { resolve: () => ({ corp_code: "00000001", corp_name: "시험회사" }) },
    client: {
      getJson: async (path: string) =>
        lists[path] ? { status: "000", list: lists[path] } : { status: "013", message: "조회된 데이타가 없습니다." },
    },
  } as unknown as ToolCtx;
  const r = (await getCorporateEventTool.handler({ corp: "시험회사", mode: "timeline" }, ctx)) as any;
  expect(r.timeline.map((e: any) => [e.date, e.event_type])).toEqual([
    ["2024-07-01", "treasury_disposal"],
    ["2023-01-31", "company_merger"],
    ["2022-04-01", "treasury_disposal"],
  ]);
});

it.each([
  [{ rcept_no: "20240305000129", aq_dd: "2024년 03월 05일" }, "2024-03-05"],
  [{ rcept_no: "20200526000070", fric_bddd: "2020년 03월 03일" }, "2020-03-03"], // HLB 유무상증자
  [{ rcept_no: "20221129000416", ssl_bgd: "2022년 08월 16일" }, "2022-11-29"], // HLB 유상증자: 결정일 항목이 없다
  [{}, ""],
])("pickEventDate(%j) → %s", (item, date) => {
  expect(pickEventDate(item as Record<string, string>)).toBe(date);
});
