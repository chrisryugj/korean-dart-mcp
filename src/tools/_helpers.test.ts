import { expect, it } from "vitest";
import { failureCause, statusCause } from "./_helpers.js";

it("DART 상태 코드는 뜻을 붙이고 코드 꼴이 아닌 값은 싣지 않는다", () => {
  expect(statusCause("020")).toBe("[020] 요청 제한 초과");
  expect(statusCause("999")).toBe("[999]");
  for (const bad of ["원격 본문", null, 20, "0200"]) expect(statusCause(bad)).toBe("");
});

it("클라이언트가 만든 시간 초과와 HTTP 상태만 원인으로 알린다", () => {
  expect(failureCause(new Error("DART 응답 시간 초과 (30초)"))).toBe(" (DART 응답 시간 초과 (30초))");
  expect(failureCause(new Error("DART list.json → HTTP 503"))).toBe(" (DART list.json → HTTP 503)");
  for (const e of [new Error("원격 예외 상세"), new Error("DART list.json → HTTP 503 https://example.invalid/?key=1"), "문자열", null]) {
    expect(failureCause(e)).toBe("");
  }
});
