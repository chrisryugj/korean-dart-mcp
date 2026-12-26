import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { TOOL_REGISTRY } from "./index.js";

const read = (path: string) => readFileSync(new URL("../../" + path, import.meta.url), "utf8");
const names = TOOL_REGISTRY.map((tool) => tool.name).sort();

it.each(["README.md", "README-EN.md"])("%s의 도구 표는 등록된 도구를 한 번씩 싣는다", (file) => {
  const catalog = read(file).split(/^## (?:도구 구조|Tool catalog) /m)[1]?.split(/^## /m)[0];
  expect(catalog).toBeDefined();
  const rows = [...catalog.matchAll(/^\|\s*`([a-z_]+)`\s*\|/gm)];
  expect(rows.map((row) => row[1]).sort()).toEqual(names);
  expect(catalog).toMatch(new RegExp("^\\(" + names.length + "(?:개| tools)\\)"));
});

it("설치 화면과 배포 설명의 도구 수는 등록 목록을 따른다", () => {
  const count = names.length + "개 MCP 도구";
  const pkg = JSON.parse(read("package.json"));
  const plugin = JSON.parse(read(".claude-plugin/plugin.json"));
  const market = JSON.parse(read(".claude-plugin/marketplace.json"));
  const listing = market.plugins.find((entry: { name: string }) => entry.name === plugin.name);
  expect([pkg.description, plugin.description, listing?.description, read("src/setup.ts")])
    .toEqual(Array(4).fill(expect.stringContaining(count)));
});
