/**
 * What a page starts beside itself. The socket watch of a context sits in the page, so it never sees a socket that a worker
 * opens, and a request of a shared worker belongs to no page and passes no route at all. So no worker gets a socket, and no
 * page gets a shared worker or WebTransport, as in a browser that does not have them; a page is written to cope with that.
 *
 * A worker starts with `IN_WORKER` before its own script. A script from the network gets it from the route
 * (`answerWorkerScript`); one the page made itself (`blob:`, `data:`) passes no route, and gets it from the page (`install`).
 */
import { Script } from "node:vm";
import type { APIResponse, BrowserContext, Request, Route } from "playwright";

/** The address a worker asks for when it wanted a socket, with the address of that socket in the query: no such host exists, and the route notes and refuses it. */
const SOCKET_WANTED = "https://worker-socket.loep.invalid/?";

/** On one line, so the line numbers of the script stay. Does nothing outside a worker. */
const IN_WORKER = `;(()=>{if(typeof document!=="undefined"||typeof WorkerGlobalScope==="undefined")return;const ask=self.fetch.bind(self);for(const name of ["Worker","SharedWorker","WebTransport","WebSocketStream"])delete self[name];class WebSocket extends EventTarget{constructor(url){super();this.url=String(url);this.readyState=0;this.protocol="";this.extensions="";this.binaryType="blob";this.bufferedAmount=0;ask(${JSON.stringify(SOCKET_WANTED)}+encodeURIComponent(this.url),{mode:"no-cors"}).catch(()=>{});setTimeout(()=>{this.readyState=3;for(const event of [new Event("error"),new CloseEvent("close",{code:1006})]){this.dispatchEvent(event);const heard=this["on"+event.type];if(typeof heard==="function")heard.call(this,event)}},0)}send(){if(this.readyState===0)throw new DOMException("Still in CONNECTING state.","InvalidStateError")}close(){}}["CONNECTING","OPEN","CLOSING","CLOSED"].forEach((name,value)=>{WebSocket[name]=WebSocket.prototype[name]=value});Object.defineProperty(self,"WebSocket",{value:WebSocket,configurable:true,writable:true})})();`;

/**
 * The same for a module. What a module imports runs before the module itself, in the order of the imports: so what goes
 * first is an import as well, and stands before the others.
 */
const IN_MODULE_WORKER = `import ${JSON.stringify(`data:text/javascript,${encodeURIComponent(IN_WORKER)}`)};`;

/** A script that asks for strict mode has to begin with that. */
const STRICT = String.raw`^(?:\s|//[^\n]*\n|/\*[\s\S]*?\*/)*(["'])use strict\1`;

/** Runs in every frame before its scripts. What it needs later it holds from the start: a page can put its own in place of what a window has. */
function install({ classic, module, strict }: { classic: string; module: string; strict: string }): void {
  const page = window as unknown as Record<string, unknown>;
  for (const name of ["SharedWorker", "WebTransport", "WebSocketStream"]) delete page[name];
  const Native = window.Worker;
  if (!Native) return;
  const { construct } = Reflect;
  const { Blob, URL, XMLHttpRequest, String, setTimeout } = window;
  const { createObjectURL, revokeObjectURL } = URL;
  const create = createObjectURL.bind(URL);
  const revoke = revokeObjectURL.bind(URL);
  const isStrict = new RegExp(strict);
  /** The script behind an address the page made itself. */
  const scriptOf = (url: string): string => {
    const request = new XMLHttpRequest();
    request.open("GET", url, false);
    request.send();
    return request.responseText;
  };
  const Watched = function (this: unknown, address: string | URL, options?: WorkerOptions): Worker {
    if (!new.target) throw new TypeError("Failed to construct 'Worker': Please use the 'new' operator, this DOM object constructor cannot be called as a function.");
    // Read once: an address or an option that answers differently the second time is not asked again.
    const url = new URL(`${address as string}`, document.baseURI).href;
    const type = options?.type === "module" ? "module" : "classic";
    const settled: WorkerOptions = { type, ...(options?.name === undefined ? {} : { name: `${options.name}` }), ...(options?.credentials === undefined ? {} : { credentials: options.credentials }) };
    if (!/^(blob|data):/i.test(url)) return construct(Native, [url, settled], new.target) as Worker;
    let own: string;
    try {
      const script = scriptOf(url);
      own = create(new Blob([(type === "module" ? module : (isStrict.test(script) ? '"use strict";' : "") + classic) + script], { type: "text/javascript" }));
    } catch {
      // An address that is gone gives no script; the browser says so itself.
      return construct(Native, ["data:text/javascript,throw new Error('no script')", settled], new.target) as Worker;
    }
    // The browser holds the script from the moment the worker is made.
    setTimeout(() => revoke(own), 10_000);
    return construct(Native, [own, settled], new.target) as Worker;
  };
  Watched.prototype = Native.prototype;
  Object.defineProperty(Native.prototype, "constructor", { value: Watched, configurable: true, writable: true });
  Object.defineProperty(Watched, "name", { value: "Worker" });
  Object.defineProperty(window, "Worker", { value: Watched, configurable: true, writable: true });
}

/** Keep the workers of every page of this context from sending past the watch on it. Called before the context has a page. */
export const watchWorkers = (context: BrowserContext): Promise<unknown> => context.addInitScript(install, { classic: IN_WORKER, module: IN_MODULE_WORKER, strict: STRICT });

/** Per context: the worker scripts loep answered. */
const answered = new WeakMap<BrowserContext, Set<string>>();

/** Whether a worker that loep answered asks for this with `importScripts`: Chromium then does not follow a redirect of it to another origin, as it does for a worker it loaded itself. */
function importsIn(request: Request): boolean {
  if (request.resourceType() !== "other") return false;
  try {
    return answered.get(request.frame().page().context())?.has(request.headers()["referer"] ?? "") ?? false;
  } catch {
    // A request of no page is not one of its workers.
    return false;
  }
}

/**
 * Whether a request may be for the script a worker starts with, or for one that such a worker imports. Chromium shows such a request to the route without a user
 * agent, other browsers name what it is for; a script of a page that is taken for one is not harmed.
 */
export function asksWorkerScript(request: Request): boolean {
  if (request.method() !== "GET" || !["script", "other"].includes(request.resourceType())) return false;
  const headers = request.headers();
  if (importsIn(request)) return true;
  return headers["sec-fetch-dest"] === undefined ? headers["user-agent"] === undefined : /worker/.test(headers["sec-fetch-dest"]);
}

/** A script that imports is a module, and does not parse as anything else. A module that parses as a plain script imports nothing before it runs. */
function withGuard(script: string): string {
  try {
    new Script(script);
  } catch {
    return IN_MODULE_WORKER + script;
  }
  return (new RegExp(STRICT).test(script) ? '"use strict";' : "") + IN_WORKER + script;
}

/** What the browser itself says about this request, which it does not show to a route: a server may refuse a request without it. */
function fetchHeaders(request: Request): Record<string, string> {
  const site = new URL(request.url()).origin === new URL(request.frame().url()).origin ? "same-origin" : "cross-site";
  const starts = site === "same-origin" && !importsIn(request);
  return { ...request.headers(), "sec-fetch-site": site, "sec-fetch-mode": starts ? "same-origin" : "no-cors", "sec-fetch-dest": starts ? "worker" : "script" };
}

/** Give a worker its script, with what goes before it. A redirect is followed here. `edit` changes the script first, for a trial. */
export async function answerWorkerScript(route: Route, mayFollow: (url: string) => boolean | Promise<boolean>, timeoutMs: number, edit: (script: string) => string = (script) => script): Promise<void> {
  const { origin } = new URL(route.request().url());
  const headers = fetchHeaders(route.request());
  const imported = importsIn(route.request());
  const context = route.request().frame().page().context();
  if (!imported) answered.set(context, (answered.get(context) ?? new Set()).add(route.request().url()));
  let response: APIResponse = await route.fetch({ headers, maxRedirects: 0, timeout: timeoutMs });
  for (let hop = 0; hop < 5 && response.status() >= 300 && response.status() < 400 && response.headers()["location"]; hop++) {
    const next = new URL(response.headers()["location"]!, response.url());
    if (!(await mayFollow(next.href))) return route.abort("blockedbyclient");
    // The browser refuses this for the script a worker starts with, and says so to the page.
    if (next.origin !== origin && !imported) return route.continue();
    response = await route.fetch({ url: next.href, headers, maxRedirects: 0, timeout: timeoutMs });
  }
  if (!response.ok()) return route.fulfill({ response });
  // The length and the coding are those of what the server sent; a browser reads neither from the answer of a route.
  const { "content-length": _length, "content-encoding": _coding, ...told } = response.headers();
  return route.fulfill({ status: response.status(), headers: { ...told, "content-type": withUtf8(told["content-type"]) }, body: withGuard(edit(await response.text())) });
}

/** The script goes on as UTF-8, which is how it was read. */
const withUtf8 = (type: string | undefined): string => `${(type ?? "text/javascript").split(";")[0]}; charset=utf-8`;

/** The address of the socket a worker wanted, when this request is that question. */
export const socketWantedBy = (url: string): string | null => (url.startsWith(SOCKET_WANTED) ? decodeURIComponent(url.slice(SOCKET_WANTED.length)) : null);

export const WORKER_SOCKET_NL = "een worker van de pagina wilde een websocket openen: loep kan niet zien wat daarover gaat, dus die verbinding kwam er niet";
