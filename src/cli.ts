#!/usr/bin/env node
import "dotenv/config";
import { Command } from "commander";
import { VERSION } from "./version.js";
import { CorpCodeResolver } from "./lib/corp-code.js";
import { DartClient } from "./lib/dart-client.js";
import type { ToolDef } from "./tools/_helpers.js";
import { resolveCorpCodeTool } from "./tools/resolve-corp-code.js";
import { searchDisclosuresTool } from "./tools/search-disclosures.js";

/** MCP 도구를 그대로 불러 결과 JSON 만 표준 출력에 쓴다. 진행 메시지는 표준 오류로 나간다. */
async function run(tool: ToolDef, args: Record<string, unknown>) {
  const apiKey = process.env.DART_API_KEY?.trim();
  if (!apiKey) throw new Error("DART_API_KEY 가 설정되지 않았습니다.");
  const client = new DartClient({ apiKey });
  const resolver = new CorpCodeResolver();
  await resolver.init(client);
  console.log(JSON.stringify(await tool.handler(args, { client, resolver }), null, 2));
}

const program = new Command();

program
  .name("korean-dart")
  .description("OpenDART CLI — 회사 코드 조회와 공시 검색")
  .version(VERSION);

program
  .command("resolve <keyword>")
  .description("회사명·종목코드 → corp_code 조회")
  .action((query: string) => run(resolveCorpCodeTool, { query }));

program
  .command("search <corp>")
  .description("회사의 최근 90일 공시 검색")
  .action((corp: string) => run(searchDisclosuresTool, { corp }));

program.parseAsync(process.argv).catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
