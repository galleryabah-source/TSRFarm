export const API_PROXY_ALLOWED_REQUEST_HEADERS = Object.freeze([
  "authorization",
  "x-device-credential",
  "content-type",
  "accept",
  "x-request-id"
]);

/** Copy only the request metadata explicitly required by the upstream API. */
export function createApiProxyRequestHeaders(source) {
  const headers = new Headers();
  for (const name of API_PROXY_ALLOWED_REQUEST_HEADERS) {
    const value = source.get(name);
    if (value) headers.set(name, value);
  }
  return headers;
}
