export declare const API_PROXY_ALLOWED_REQUEST_HEADERS: readonly [
  "authorization",
  "x-device-credential",
  "content-type",
  "accept",
  "x-request-id"
];
export declare function createApiProxyRequestHeaders(source: Headers): Headers;
