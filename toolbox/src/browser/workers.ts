/**
 * What a page starts beside itself. The socket watch of a context sits in the page, so it never sees a socket that a worker
 * opens, and a request of a shared worker belongs to no page and passes no route at all. So no worker gets a socket, and no
 * page gets a shared worker or WebTransport, as in a browser that does not have them; a page is written to cope with that.
 *
 * A worker starts with `IN_WORKER` before its own script. A script from the network gets it from the route
 * (`answerWorkerScript`); one the page made itself (`blob:`, `data:`) passes no route, and gets it from the page (`INSTALL`).
 */
import type { APIResponse, BrowserContext, Request, Route } from "playwright";

/** The address a worker asks for when it wanted a socket, with the address of that socket in the query: no such host exists, and the route notes and refuses it. */
const SOCKET_WANTED = "https://worker-socket.loep.invalid/?";

/** On one line, so the line numbers of the script stay. Does nothing outside a worker. */
const IN_WORKER = `;(()=>{if(typeof document!=="undefined"||typeof WorkerGlobalScope==="undefined")return;const ask=self.fetch.bind(self);for(const name of ["Worker","SharedWorker","WebTransport","WebSocketStream"])delete self[name];class WebSocket extends EventTarget{constructor(url){super();this.url=String(url);this.readyState=0;this.protocol="";this.extensions="";this.binaryType="blob";this.bufferedAmount=0;ask(${JSON.stringify(SOCKET_WANTED)}+encodeURIComponent(this.url),{mode:"no-cors"}).catch(()=>{});setTimeout(()=>{this.readyState=3;for(const event of [new Event("error"),new CloseEvent("close",{code:1006})]){this.dispatchEvent(event);const heard=this["on"+event.type];if(typeof heard==="function")heard.call(this,event)}},0)}send(){if(this.readyState===0)throw new DOMException("Still in CONNECTING state.","InvalidStateError")}close(){}}["CONNECTING","OPEN","CLOSING","CLOSED"].forEach((name,value)=>{WebSocket[name]=WebSocket.prototype[name]=value});Object.defineProperty(self,"WebSocket",{value:WebSocket,configurable:true,writable:true})})();`;

/** Runs in every frame before its scripts. */
function install(first: string): void {
  const page = window as unknown as Record<string, unknown>;
  for (const name of ["SharedWorker", "WebTransport", "WebSocketStream"]) delete page[name];
  const Native = window.Worker;
  if (!Native) return;
  const made = new Map<string, Blob>();
  const create = URL.createObjectURL.bind(URL);
  const revoke = URL.revokeObjectURL.bind(URL);
  URL.createObjectURL = (source: Blob | MediaSource): string => {
    const url = create(source);
    if (source instanceof Blob) made.set(url, source);
    return url;
  };
  URL.revokeObjectURL = (url: string): void => {
    made.delete(url);
    revoke(url);
  };
  /** The script behind an address the page made itself; one of another frame is read. */
  const scriptOf = (url: string): Blob | string => {
    const known = made.get(url);
    if (known) return known;
    const request = new XMLHttpRequest();
    request.open("GET", url, false);
    request.send();
    return request.responseText;
  };
  const Watched = function (this: unknown, address: string | URL, options?: WorkerOptions): Worker {
    if (!new.target) throw new TypeError("Failed to construct 'Worker': Please use the 'new' operator, this DOM object constructor cannot be called as a function.");
    const url = new URL(String(address), document.baseURI).href;
    if (!/^(blob|data):/i.test(url)) return Reflect.construct(Native, [address, options], new.target) as Worker;
    const own = create(new Blob([first, scriptOf(url)], { type: "text/javascript" }));
    try {
      return Reflect.construct(Native, [own, options], new.target) as Worker;
    } finally {
      // The browser holds the script from the moment the worker is made.
      setTimeout(() => revoke(own), 10_000);
    }
  };
  Watched.prototype = Native.prototype;
  Object.defineProperty(Native.prototype, "constructor", { value: Watched, configurable: true, writable: true });
  Object.defineProperty(Watched, "name", { value: "Worker" });
  Object.defineProperty(window, "Worker", { value: Watched, configurable: true, writable: true });
}

/** Keep the workers of every page of this context from sending past the watch on it. Called before the context has a page. */
export const watchWorkers = (context: BrowserContext): Promise<unknown> => context.addInitScript(install, IN_WORKER);

/**
 * Whether a request may be for the script a worker starts with. Chromium shows such a request to the route without a user
 * agent, other browsers name what it is for; a script of a page that is taken for one is not harmed.
 */
export function asksWorkerScript(request: Request): boolean {
  if (request.method() !== "GET" || !["script", "other"].includes(request.resourceType())) return false;
  const headers = request.headers();
  return headers["sec-fetch-dest"] === undefined ? headers["user-agent"] === undefined : /worker/.test(headers["sec-fetch-dest"]);
}

/** Give a worker its script, with what goes before it. A redirect is followed here and stays on the origin, as the browser asks of a worker. */
export async function answerWorkerScript(route: Route, mayFollow: (url: string) => boolean | Promise<boolean>, timeoutMs: number): Promise<void> {
  const { origin } = new URL(route.request().url());
  let response: APIResponse = await route.fetch({ maxRedirects: 0, timeout: timeoutMs });
  for (let hop = 0; hop < 5 && response.status() >= 300 && response.status() < 400 && response.headers()["location"]; hop++) {
    const next = new URL(response.headers()["location"]!, response.url());
    if (next.origin !== origin || !(await mayFollow(next.href))) return route.abort("blockedbyclient");
    response = await route.fetch({ url: next.href, maxRedirects: 0, timeout: timeoutMs });
  }
  if (!response.ok()) return route.fulfill({ response });
  // The length and the coding are those of what the server sent; a browser reads neither from the answer of a route.
  const { "content-length": _length, "content-encoding": _coding, ...headers } = response.headers();
  return route.fulfill({ status: response.status(), headers, body: Buffer.concat([Buffer.from(IN_WORKER), await response.body()]) });
}

/** The address of the socket a worker wanted, when this request is that question. */
export const socketWantedBy = (url: string): string | null => (url.startsWith(SOCKET_WANTED) ? decodeURIComponent(url.slice(SOCKET_WANTED.length)) : null);

export const WORKER_SOCKET_NL = "een worker van de pagina wilde een websocket openen: loep kan niet zien wat daarover gaat, dus die verbinding kwam er niet";
