/**
 * How a browser says that a navigation got no answer: no connection, one that broke off, or no such host. What it
 * refuses itself (a policy, a download, a certificate) is not in here: then the site did answer (#978).
 */
export const NO_ANSWER = /ERR_(CONNECTION_\w+|EMPTY_RESPONSE|TIMED_OUT|NETWORK_CHANGED|INTERNET_DISCONNECTED|ADDRESS_UNREACHABLE|SOCKET_NOT_CONNECTED|NAME_NOT_RESOLVED|PROXY_CONNECTION_FAILED|TUNNEL_CONNECTION_FAILED)|NS_ERROR_(CONNECTION_REFUSED|NET_RESET|NET_INTERRUPT|NET_TIMEOUT|UNKNOWN_HOST|OFFLINE)|Could not connect/;

/** Whether a page failed because the site gave no answer, also within the time of a navigation: measuring again at once asks more of a site that is already struggling. */
export const gaveNoAnswer = (error: string): boolean => NO_ANSWER.test(error) || /Timeout \d+ms exceeded/.test(error);
