// 원래 표기를 유지하고, 중복 판별만 부호·쉼표·소수 끝자리 0을 정리한 문자열로 한다.
export function decimal(value: string): string | null {
  if (!/^[+-]?(?:(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d*)?|\.\d+)$/.test(value)) return null;
  const [whole, fraction = ""] = value.replace(/^[+-]|,/g, "").split(".");
  const integer = whole.replace(/^0+/, "") || "0";
  const tail = fraction.replace(/0+$/, "");
  const sign = value.startsWith("-") && (integer !== "0" || tail) ? "-" : "";
  return sign + integer + (tail ? "." + tail : "");
}
