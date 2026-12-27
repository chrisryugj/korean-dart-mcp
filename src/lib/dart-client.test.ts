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

function mockZipResponse(body: string | ArrayBuffer) {
  vi.stubGlobal("fetch", async () =>
    new Response(body, { headers: { "content-type": "application/zip" } }),
  );
  return new DartClient({ apiKey: "test" });
}

it("ZIP 대신 512바이트가 넘는 JSON 오류가 오면 코드와 한글 메시지 앞부분을 알린다", async () => {
  const message = "요청이 거부되었습니다. " + "가".repeat(200);
  const client = mockZipResponse(JSON.stringify({ message, status: "020" }));
  await expect(client.getZip("document.xml")).rejects.toThrow("[020] 요청이 거부되었습니다.");
});

it("UTF-8 BOM으로 시작하는 JSON 오류도 코드와 한글 메시지를 알린다", async () => {
  const client = mockZipResponse('\uFEFF{"status":"013","message":"조회 결과가 없습니다."}');
  await expect(client.getZip("document.xml")).rejects.toThrow("[013] 조회 결과");
});

it("실제 OpenDART 처럼 XML 로 온 오류도 코드와 메시지를 알린다", async () => {
  const xml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><result><status>013</status><message>접수번호 오류 : 20240101000001</message></result>';
  await expect(mockZipResponse(xml).getZip("document.xml")).rejects.toThrow(
    new Error("DART document.xml → [013] 접수번호 오류 : 20240101000001"),
  );
  await expect(mockZipResponse("<html><body>점검 중</body></html>").getZip("document.xml")).rejects.toThrow("비-ZIP 응답");
});

it("긴 메시지는 일부만 보여 주고 숫자로 온 상태 코드도 보존한다", async () => {
  const message = "확인".repeat(300) + "마지막";
  const client = mockZipResponse(JSON.stringify({ status: 800, message }));
  await expect(client.getZip("corpCode.xml")).rejects.toThrow(
    new Error(`DART corpCode.xml → [800] ${message.slice(0, 200)}`),
  );
});

it("64 KiB가 넘는 오류 본문은 전체를 해석하지 않는다", async () => {
  const client = mockZipResponse(JSON.stringify({ status: "020", message: "가".repeat(22000) }));
  await expect(client.getZip("document.xml")).rejects.toThrow("비-ZIP 응답");
});

it("잘못된 JSON은 비-ZIP 응답으로 알린다", async () => {
  const client = mockZipResponse('{"status":"013","message":"잘린 응답"');
  await expect(client.getZip("document.xml")).rejects.toThrow("비-ZIP 응답");
});

it.each(["PK", "PKZZ"])("불완전하거나 잘못된 ZIP 서명 %j는 거부한다", async (body) => {
  const client = mockZipResponse(body);
  await expect(client.getZip("document.xml")).rejects.toThrow("비-ZIP 응답");
});

it.each(["PK\u0003\u0004", "PK\u0005\u0006"])(
  "ZIP 서명 %j로 시작하는 버퍼를 그대로 돌려준다",
  async (signature) => {
    const body = new Uint8Array([...Buffer.from(signature), 0x00, 0xff, 0x80]);
    const client = mockZipResponse(body.buffer);
    expect(await client.getZip("document.xml")).toStrictEqual(Buffer.from(body));
  },
);
