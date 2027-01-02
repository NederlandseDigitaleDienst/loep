import assert from "node:assert/strict";
import { test } from "node:test";
import { outageOf, ownFailureOf } from "../../src/harness/agent-errors.ts";

/*
 * The streams as claude (`-p --output-format stream-json`) and opencode (`run --format json`) write them. claude
 * ends with a result whose subtype says a limit of the session, and gives the status of an error of the API in
 * `api_error_status`; opencode writes an error event with the name of the error and, for an error of the API, its
 * status and whether it can be tried again.
 */
const lines = (...events: unknown[]): string => events.map((event) => JSON.stringify(event)).join("\n");
const init = { type: "system", subtype: "init" };
const toolUse = { type: "assistant", message: { content: [{ type: "tool_use", name: "Bash", input: { command: "node cli.ts session open /" } }] } };
const result = (fields: Record<string, unknown>): Record<string, unknown> => ({ type: "result", duration_ms: 1, duration_api_ms: 1, num_turns: 3, ...fields });

test("claude: een fout van de dienst blijft een storing", () => {
  for (const ended of [
    result({ subtype: "success", is_error: true, api_error_status: 429, result: "API Error: 429 rate_limit_error" }),
    result({ subtype: "success", is_error: true, api_error_status: 529, result: 'API Error: 529 {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}' }),
    result({ subtype: "success", is_error: true, api_error_status: 500, result: "API Error: 500 Internal server error" }),
    result({ subtype: "success", is_error: true, result: "Claude AI usage limit reached|1764864000" }),
    result({ subtype: "success", is_error: true, result: "API Error: Request timed out." }),
    result({ subtype: "error_during_execution", is_error: true }),
    // An error nobody can place stays an outage, as before.
    result({ subtype: "success", is_error: true, result: "API Error: iets onbekends" }),
  ]) {
    assert.equal(ownFailureOf("claude", lines(init, toolUse, ended)), null, JSON.stringify(ended));
  }
  // Without a result the process broke off: that is no fault of the agent either.
  assert.equal(ownFailureOf("claude", lines(init, toolUse)), null);
  assert.equal(ownFailureOf("claude", ""), null);
});

test("claude: een volle context of het maximum aantal beurten is een poging zonder resultaat", () => {
  assert.equal(ownFailureOf("claude", lines(init, toolUse, result({ subtype: "error_max_turns", is_error: true }))), "de agent bereikte het maximum aantal beurten");
  assert.equal(ownFailureOf("claude", lines(init, toolUse, result({ subtype: "success", is_error: true, result: "Prompt is too long" }))), "de context van de agent liep vol");
  assert.equal(
    ownFailureOf("claude", lines(init, toolUse, result({ subtype: "success", is_error: true, api_error_status: 400, result: 'API Error: 400 {"type":"error","error":{"type":"invalid_request_error","message":"prompt is too long: 214001 tokens > 200000 maximum"}}' }))),
    "de context van de agent liep vol",
  );
  assert.equal(ownFailureOf("claude", lines(init, toolUse, result({ subtype: "success", is_error: true, api_error_status: 413, result: "API Error: 413 request too large" }))), "de context van de agent liep vol");
});

test("claude: een status van de dienst gaat voor de woorden over de context", () => {
  assert.equal(ownFailureOf("claude", lines(init, toolUse, result({ subtype: "success", is_error: true, api_error_status: 503, result: "context window: service unavailable" }))), null);
});

test("claude: een leeg antwoord na werk is een poging, een leeg antwoord zonder werk niet", () => {
  assert.equal(ownFailureOf("claude", lines(init, toolUse, result({ subtype: "success", is_error: false, result: "" }))), "de agent gaf een leeg antwoord nadat hij werk deed");
  assert.equal(ownFailureOf("claude", lines(init, result({ subtype: "success", is_error: false, result: "" }))), null);
  assert.equal(ownFailureOf("claude", lines(init, toolUse, result({ subtype: "success", is_error: false, result: "Oordeel geschreven." }))), null);
});

const step = { type: "step_start", part: {} };
const ocTool = { type: "tool_use", part: { tool: "bash", state: { input: { command: "node cli.ts session open /" } } } };
const ocError = (error: unknown): Record<string, unknown> => ({ type: "error", timestamp: 1, sessionID: "ses_1", error });

test("opencode: een fout van de dienst blijft een storing", () => {
  for (const error of [
    { name: "APIError", data: { message: "Too Many Requests", statusCode: 429, isRetryable: true } },
    { name: "APIError", data: { message: "Bad Gateway", statusCode: 502, isRetryable: false } },
    { name: "APIError", data: { message: "Overloaded", isRetryable: true } },
    { name: "ProviderAuthError", data: { providerID: "x", message: "sleutel ongeldig" } },
    { name: "UnknownError", data: { message: "iets" } },
    "limiet bereikt",
  ]) {
    assert.equal(ownFailureOf("opencode", lines(step, ocTool, ocError(error))), null, JSON.stringify(error));
  }
});

test("opencode: een volle context of een te lang antwoord is een poging zonder resultaat", () => {
  assert.equal(ownFailureOf("opencode", lines(step, ocTool, ocError({ name: "ContextOverflowError", data: { message: "context" } }))), "de context van de agent liep vol");
  assert.equal(ownFailureOf("opencode", lines(step, ocTool, ocError({ name: "MessageOutputLengthError", data: {} }))), "het antwoord van de agent werd te lang");
  assert.equal(
    ownFailureOf("opencode", lines(step, ocTool, ocError({ name: "APIError", data: { message: "This model's maximum context length is 131072 tokens. However, you requested 140000 tokens.", statusCode: 400, isRetryable: false } }))),
    "de context van de agent liep vol",
  );
  // A retryable error of the API in the same stream is the service: then the model failed.
  assert.equal(ownFailureOf("opencode", lines(step, ocTool, ocError({ name: "ContextOverflowError", data: {} }), ocError({ name: "APIError", data: { statusCode: 503, isRetryable: true } }))), null);
});

test("opencode: een leeg antwoord na werk is een poging, zonder werk niet", () => {
  assert.equal(ownFailureOf("opencode", lines(step, ocTool, { type: "step_finish", part: { reason: "stop" } })), "de agent gaf een leeg antwoord nadat hij werk deed");
  assert.equal(ownFailureOf("opencode", lines(step, ocTool, { type: "step_finish", part: { reason: "length" } })), "de agent dacht na tot zijn antwoord vol was en schreef niets");
  // Zoals vlam-code-vast het deed: een zin vooraf, werk, en dan een beurt die helemaal aan nadenken opging.
  const thought = lines(step, { type: "text", part: { text: "I'll read the task file first." } }, ocTool, { type: "step_finish", part: { reason: "tool-calls" } }, step, { type: "step_finish", part: { reason: "length", tokens: { output: 0, reasoning: 32000 } } });
  assert.equal(ownFailureOf("opencode", thought), "de agent dacht na tot zijn antwoord vol was en schreef niets");
  // Een antwoord dat wel tekst heeft, blijft een antwoord.
  assert.equal(ownFailureOf("opencode", lines(step, ocTool, { type: "step_finish", part: { reason: "tool-calls" } }, step, { type: "text", part: { text: "klaar" } }, { type: "step_finish", part: { reason: "length" } })), null);
  assert.equal(ownFailureOf("opencode", lines(step, { type: "step_finish", part: { reason: "stop" } })), null);
});

test("een leeg antwoord van een stroom die afbrak of een proces dat niet zelf stopte, blijft een storing", () => {
  const stopped = { type: "step_finish", part: { reason: "stop" } };
  // The model dropped mid-answer: the last step closed on tool calls, on an error, or not at all.
  assert.equal(ownFailureOf("opencode", lines(step, ocTool, { type: "step_finish", part: { reason: "tool-calls" } })), null);
  assert.equal(ownFailureOf("opencode", lines(step, ocTool, { type: "step_finish", part: { reason: "unknown" } })), null);
  assert.equal(ownFailureOf("opencode", lines(step, ocTool)), null);
  // A process that was killed or ended on an error code.
  assert.equal(ownFailureOf("opencode", lines(step, ocTool, stopped), null), null);
  assert.equal(ownFailureOf("opencode", lines(step, ocTool, stopped), 1), null);
  assert.equal(ownFailureOf("claude", lines(init, toolUse, result({ subtype: "success", is_error: false, result: "" })), 1), null);
  assert.equal(ownFailureOf("opencode", lines(step, ocTool, { type: "text", part: { text: "Oordeel geschreven." } })), null);
});

const badGateway = { name: "APIError", data: { message: "Bad Gateway", statusCode: 502, isRetryable: true, responseBody: "<html>502 Bad Gateway</html>", metadata: { url: "https://model.example/v1/chat/completions" } } };

test("opencode: een beurt die op een 502 eindigt is een storing, met of zonder antwoord daarvoor", () => {
  // The only line opencode 1.19 writes when every request got a 502.
  assert.deepEqual(outageOf("opencode", lines(ocError(badGateway))), { whyNl: "fout 502 (Bad Gateway)", answered: false });
  assert.deepEqual(outageOf("opencode", lines(step, ocTool, ocError(badGateway))), { whyNl: "fout 502 (Bad Gateway)", answered: true });
  assert.equal(outageOf("opencode", lines(ocError(badGateway), step, { type: "text", part: { text: "klaar" } })), null, "het model antwoordde daarna weer");
  assert.equal(outageOf("opencode", lines(step, { type: "text", part: { text: "klaar" } })), null);
  // VLAM gives this 400 while its model is gone; a 400 that says what was wrong is no outage.
  const bad = (message: string): string => lines(ocError({ name: "APIError", data: { message, statusCode: 400, isRetryable: false } }));
  assert.deepEqual(outageOf("opencode", bad("Bad Request: 400 Bad Request")), { whyNl: "fout 400 (Bad Request)", answered: false });
  assert.equal(outageOf("opencode", bad("Bad Request: unknown parameter")), null);
  assert.equal(outageOf("opencode", "# Error: database is locked"), null, "een fout van de agent zelf is geen storing");
});

test("claude: een beurt die op een fout van de dienst eindigt is een storing", () => {
  const failed = (fields: Record<string, unknown>): string => lines(init, result({ subtype: "success", is_error: true, ...fields }));
  assert.deepEqual(outageOf("claude", failed({ api_error_status: 529, result: "Overloaded" })), { whyNl: "fout 529", answered: false });
  assert.deepEqual(outageOf("claude", failed({ result: "API Error: Connection error met sleutel-abc" })), { whyNl: "een fout zonder nummer", answered: false }, "de woorden van de dienst gaan niet mee");
  assert.equal(outageOf("claude", lines(init, result({ subtype: "success", is_error: false, result: "klaar" }))), null);
  assert.equal(outageOf("claude", failed({ subtype: "error_max_turns" })), null);
});

test("op een fout die een mens moet oplossen wacht loep niet", () => {
  assert.equal(outageOf("claude", lines(init, result({ subtype: "success", is_error: true, api_error_status: 401, result: "invalid x-api-key" }))), null);
  assert.equal(outageOf("opencode", lines(ocError({ name: "ProviderAuthError", data: { message: "sleutel ongeldig" } }))), null);
  assert.equal(outageOf("opencode", lines(ocError({ name: "APIError", data: { message: "model not found", statusCode: 404, isRetryable: false } }))), null);
});
