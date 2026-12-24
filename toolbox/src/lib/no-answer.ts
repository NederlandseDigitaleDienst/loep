/**
 * How a browser says that a navigation got no answer: no connection, one that broke off, or no such host. What it
 * refuses itself (a policy, a download, a certificate) is not in here: then the site did answer (#978).
 */
export const NO_ANSWER = /ERR_(CONNECTION_\w+|EMPTY_RESPONSE|TIMED_OUT|NETWORK_CHANGED|INTERNET_DISCONNECTED|ADDRESS_UNREACHABLE|SOCKET_NOT_CONNECTED|NAME_NOT_RESOLVED|PROXY_CONNECTION_FAILED|TUNNEL_CONNECTION_FAILED)|NS_ERROR_(CONNECTION_REFUSED|NET_RESET|NET_INTERRUPT|NET_TIMEOUT|UNKNOWN_HOST|OFFLINE)|Could not connect/;

/** How a request outside the browser fails when nothing answers, by the code of the error or of what caused it. */
const NO_ANSWER_CODE = /^(ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH|EPIPE|UND_ERR_(SOCKET|CONNECT_TIMEOUT|HEADERS_TIMEOUT|BODY_TIMEOUT))$/;

/** The code that says a request outside the browser got no answer, or null when it failed for another reason. */
export function noAnswerCode(error: unknown): string | null {
  for (let cause = error; cause instanceof Error; cause = cause.cause) {
    const { code } = cause as NodeJS.ErrnoException;
    if (code !== undefined && NO_ANSWER_CODE.test(code)) return code;
  }
  return null;
}

/** Whether a page failed because the site gave no answer, also within the time of a navigation: measuring again at once asks more of a site that is already struggling. */
export const gaveNoAnswer = (error: string): boolean => NO_ANSWER.test(error) || /Timeout \d+ms exceeded/.test(error);
