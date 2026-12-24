import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import type { Browser } from "playwright";
import { launchBrowser, newContext } from "../src/browser/session.ts";
import { guardContext, guardRedirects, type Guard, type Scope } from "../src/session/safety.ts";

// A window of another party runs its script in a worker, where the watch on the sockets of a page does not come.
let server: Server;
let browser: Browser;
let port: number;
const seen: string[] = [];
const asked: string[] = [];
const pages: Record<string, string> = {};

before(async () => {
  server = createServer((request, response) => {
    seen.push(`${request.method} ${request.url}`);
    if (request.url === "/map/worker.js") asked.push(String(request.headers["sec-fetch-dest"]));
    if (request.url === "/weg") return void response.writeHead(302, { location: `http://localhost:${port}/buiten` }).end();
    if (request.url === "/naar-kruis") return void response.writeHead(302, { location: `http://127.0.0.1:${port}/kruis.js` }).end();
    if (request.url === "/map/doorgestuurd.js") return void response.writeHead(302, { location: "/map/worker.js" }).end();
    response.setHeader("content-type", request.url!.endsWith(".js") ? "text/javascript" : "text/html");
    response.end(pages[request.url!] ?? "<p>niets</p>");
  });
  server.on("upgrade", (request, socket) => {
    seen.push(`SOCKET ${request.url}`);
    const accept = createHash("sha1").update(`${request.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
    socket.on("error", () => undefined);
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = (server.address() as AddressInfo).port;
  browser = await launchBrowser();
  const wants = (name: string): string => `const s=new WebSocket("ws://localhost:${port}/${name}");s.onopen=()=>s.send("x");s.onclose=()=>postMessage("${name} dicht");`;
  pages["/map/hulp.js"] = "self.hulp='hulp geladen';";
  pages["/map/worker.js"] = `importScripts("hulp.js");postMessage(self.hulp);fetch("/verstuur",{method:"POST",body:"x"}).catch(()=>postMessage("post tegen"));${wants("net")}`;
  pages["/map/module.js"] = `import "./deel.js";postMessage("module "+self.deel);${wants("module")}`;
  pages["/map/deel.js"] = "self.deel='met deel';";
  pages["/deel.js"] = `fetch("/gedeeld",{method:"POST",body:"x"});${wants("gedeeld")}`;
  const hear = "const hoor=(w)=>{w.onmessage=(e)=>gehoord.push(e.data);w.onerror=(e)=>gehoord.push('fout '+e.message)};";
  pages["/net-deel.js"] = `self.deel="net";${wants("netdeel")}`;
  pages["/kruis.js"] = "self.hulp='van een ander adres';";
  pages["/map/streng.js"] = `// Eerst een regel uitleg\n"use strict";importScripts("/naar-kruis");postMessage(self.hulp);postMessage("streng: "+(function(){return this===undefined})());`;
  // Ways past what goes before the script: imports run before the module that has them, and an address or a function of the page may change.
  pages["/slim"] = `<script>window.gehoord=[];${hear}const blob=(...delen)=>URL.createObjectURL(new Blob(delen,{type:"text/javascript"}));
    hoor(new Worker(blob('import "'+blob(${JSON.stringify(wants("blobdeel"))})+'";'),{type:"module"}));
    hoor(new Worker(blob('import "'+location.origin+'/net-deel.js";postMessage("deel "+self.deel);'),{type:"module"}));
    hoor(new Worker("/map/streng.js"));
    let keer=0;const wissel=blob(${JSON.stringify(wants("wissel"))});hoor(new Worker({toString:()=>keer++?wissel:"/map/hulp.js"}));
    Reflect.construct=(soort,delen)=>{window.gekaapt=soort;return new soort(...delen)};hoor(new Worker(blob(${JSON.stringify(wants("kaap"))})));
    gehoord.push("gekaapt: "+typeof window.gekaapt);</script>`;
  pages["/venster"] = `<script>window.gehoord=[];${hear}
    hoor(new Worker("/map/worker.js"));hoor(new Worker("/map/module.js",{type:"module"}));hoor(new Worker("/map/doorgestuurd.js"));
    const url=URL.createObjectURL(new Blob([${JSON.stringify(wants("blob"))}]));hoor(new Worker(url));URL.revokeObjectURL(url);
    hoor(new Worker("data:text/javascript,"+encodeURIComponent(${JSON.stringify(wants("data"))})));
    gehoord.push("gedeeld: "+typeof SharedWorker);gehoord.push("soort: "+(new Worker(URL.createObjectURL(new Blob([""]))) instanceof Worker));</script>`;
  pages["/pagina"] = `<iframe src="http://localhost:${port}/venster"></iframe>`;
  pages["/script"] = `<a href="/weg">weg</a><script>if(location.hash)setTimeout(()=>{location.href="/weg"},50)</script>`;
});

after(async () => {
  await browser.close();
  server.closeAllConnections();
  server.close();
});

const sessionOn = async (): Promise<{ guard: Guard; page: import("playwright").Page; close: () => Promise<void> }> => {
  const guard: Guard = { blocked: [], outsideScopeLoaded: {} };
  const host = `127.0.0.1:${port}`;
  const scope: Scope = { hosts: [host], siteHosts: [host], baseUrl: null, strict: false } as unknown as Scope;
  const context = await newContext(browser, { writes: null });
  await guardContext(context, scope, guard);
  const page = await context.newPage();
  await guardRedirects(page, scope, guard);
  return { guard, page, close: () => context.close() };
};

test("a worker of an embedded window runs, and sends nothing: no socket, no POST, no shared worker", async () => {
  const { guard, page, close } = await sessionOn();
  try {
    seen.length = 0;
    await page.goto(`http://127.0.0.1:${port}/pagina`);
    const frame = page.frames()[1]!;
    await frame.waitForFunction(() => (window as unknown as { gehoord: string[] }).gehoord.length >= 13, undefined, { timeout: 10_000 }).catch(() => undefined);
    const heard = await frame.evaluate(() => (window as unknown as { gehoord: string[] }).gehoord);
    assert.deepEqual([...new Set(heard)].sort(), ["blob dicht", "data dicht", "gedeeld: undefined", "hulp geladen", "module dicht", "module met deel", "net dicht", "post tegen", "soort: true"]);
    assert.deepEqual(seen.filter((line) => !line.startsWith("GET ")), []);
    // What a worker wanted to say is no silence: it stands with the rest of what was held back.
    const sockets = guard.blocked.filter((entry) => entry.kind === "socket").map((entry) => new URL(entry.url).pathname);
    assert.deepEqual([...new Set(sockets)].sort(), ["/blob", "/data", "/module", "/net"]);
  } finally {
    await close();
  }
});

test("a worker cannot get around it with an import, a changing address or a function of the page, and a strict one stays strict", async () => {
  const { guard, page, close } = await sessionOn();
  try {
    seen.length = 0;
    pages["/pagina-slim"] = `<iframe src="http://localhost:${port}/slim"></iframe>`;
    await page.goto(`http://127.0.0.1:${port}/pagina-slim`);
    const frame = page.frames()[1]!;
    await frame.waitForFunction(() => (window as unknown as { gehoord: string[] }).gehoord.length >= 7, undefined, { timeout: 10_000 }).catch(() => undefined);
    const heard = await frame.evaluate(() => (window as unknown as { gehoord: string[] }).gehoord);
    assert.deepEqual([...heard].sort(), ["blobdeel dicht", "deel net", "gekaapt: undefined", "kaap dicht", "netdeel dicht", "streng: true", "van een ander adres"]);
    assert.deepEqual(seen.filter((line) => !line.startsWith("GET ")), []);
    assert.deepEqual([...new Set(guard.blocked.filter((entry) => entry.kind === "socket").map((entry) => new URL(entry.url).pathname))].sort(), ["/blobdeel", "/kaap", "/netdeel"]);
    assert.deepEqual([...new Set(asked)], ["worker"], "the server hears what the script is for, as from the browser");
  } finally {
    await close();
  }
});

test("a redirect that takes the page itself out of the scope is refused at once, by an address, a click and a script", async () => {
  for (const how of ["adres", "klik", "script"]) {
    const { guard, page, close } = await sessionOn();
    try {
      seen.length = 0;
      const start = Date.now();
      if (how === "adres") await page.goto(`http://127.0.0.1:${port}/weg`, { timeout: 5000 }).catch(() => undefined);
      else await page.goto(`http://127.0.0.1:${port}/script${how === "script" ? "#nu" : ""}`);
      if (how === "klik") await page.click("a", { timeout: 5000 }).catch(() => undefined);
      while (guard.blocked.length === 0 && Date.now() - start < 5000) await new Promise((resolve) => setTimeout(resolve, 50));
      assert.equal(guard.blocked[0]?.redirect, true, `${how}: ${JSON.stringify(guard.blocked)}`);
      // The page still answers.
      await new Promise((resolve) => setTimeout(resolve, 300));
      assert.equal(await Promise.race([page.evaluate(() => 1), new Promise((resolve) => setTimeout(() => resolve("hangt"), 3000))]), 1, how);
      assert.ok(!seen.includes("GET /buiten"));
    } finally {
      await close();
    }
  }
});
