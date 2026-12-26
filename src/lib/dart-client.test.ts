import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, expect, it, vi } from "vitest";
import { DartClient } from "./dart-client.js";

const realFetch = fetch;
const servers: Server[] = [];
afterEach(() => {
  vi.unstubAllGlobals();
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    server.close();
  }
});

/** DART 주소로 가는 요청을 로컬 서버로 돌린다. 본문이 멈추는 상황은 실제 소켓이라야 재현된다. */
async function serve(reply: (res: ServerResponse) => void) {
  const server = createServer((_req, res) => reply(res));
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  vi.stubGlobal("fetch", (_url: string, init: RequestInit) => realFetch(base, init));
  return new DartClient({ apiKey: "test", timeout: 200 });
}

it("헤더만 오고 본문이 멈춘 응답도 timeout 에 끝난다", async () => {
  const client = await serve((res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.write('{"status":"000",');
  });
  await expect(client.getJson("list.json")).rejects.toThrow("시간 초과");
  await expect(client.getZip("document.xml")).rejects.toThrow("시간 초과");
}, 2000);

it("ZIP 은 JSON 제한보다 오래 걸려도 받는다", async () => {
  const client = await serve((res) => {
    res.write("PK\u0003\u0004");
    setTimeout(() => res.end("rest"), 400);
  });
  expect((await client.getZip("document.xml")).toString()).toContain("rest");
}, 2000);

it("제시간에 끝난 응답은 그대로 돌려준다", async () => {
  const client = await serve((res) => res.end('{"status":"000"}'));
  expect(await client.getJson("list.json")).toEqual({ status: "000" });
});

it("HTTP 오류와 ZIP 자리에 온 DART 오류를 구분해 알린다", async () => {
  const down = await serve((res) => res.writeHead(503).end());
  await expect(down.getJson("list.json")).rejects.toThrow("HTTP 503");
  const empty = await serve((res) => res.end('{"status":"013","message":"조회된 데이타가 없습니다."}'));
  await expect(empty.getZip("document.xml")).rejects.toThrow("[013] 조회된 데이타가 없습니다.");
});
