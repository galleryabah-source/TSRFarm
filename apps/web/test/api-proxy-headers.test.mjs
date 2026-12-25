import test from "node:test";
import assert from "node:assert/strict";
import { createApiProxyRequestHeaders } from "../src/lib/api-proxy-headers.mjs";

test("forwards the enrolled device credential and required API metadata", () => {
  const source = new Headers({
    Authorization: "Bearer access-token",
    "X-Device-Credential": "enrolled-device-proof",
    "Content-Type": "application/json",
    Accept: "application/json",
    "X-Request-ID": "request-123"
  });

  const forwarded = createApiProxyRequestHeaders(source);
  assert.equal(forwarded.get("authorization"), "Bearer access-token");
  assert.equal(forwarded.get("x-device-credential"), "enrolled-device-proof");
  assert.equal(forwarded.get("content-type"), "application/json");
  assert.equal(forwarded.get("accept"), "application/json");
  assert.equal(forwarded.get("x-request-id"), "request-123");
});

test("does not forward cookies or arbitrary client-controlled headers", () => {
  const source = new Headers({
    Cookie: "session=must-not-cross-proxy",
    "X-Forwarded-Host": "attacker.example",
    "X-Admin": "true",
    "X-Device-Credential": "device-proof"
  });

  const forwarded = createApiProxyRequestHeaders(source);
  assert.equal(forwarded.get("cookie"), null);
  assert.equal(forwarded.get("x-forwarded-host"), null);
  assert.equal(forwarded.get("x-admin"), null);
  assert.equal(forwarded.get("x-device-credential"), "device-proof");
});

test("omits absent and empty allowlisted headers", () => {
  const forwarded = createApiProxyRequestHeaders(new Headers({
    Accept: "",
    "X-Request-ID": "request-456"
  }));
  assert.equal(forwarded.get("accept"), null);
  assert.equal(forwarded.get("authorization"), null);
  assert.equal(forwarded.get("x-request-id"), "request-456");
});
