import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { generateKeyPair, exportJWK, SignJWT } from "jose";
import { isOidcConfigured, verifyAccessToken } from "../src/auth/oidc.js";

test("OIDC verifier validates asymmetric signature, issuer, audience and expiry", async () => {
  const { publicKey, privateKey } = await generateKeyPair("ES256");
  const jwk = await exportJWK(publicKey);
  jwk.kid = "tsrfarm-oidc-test";
  jwk.alg = "ES256";
  jwk.use = "sig";

  const server = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "application/json", "cache-control": "public, max-age=60" });
    response.end(JSON.stringify({ keys: [jwk] }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const issuer = `http://127.0.0.1:${address.port}`;
  const previous = {
    issuer: process.env.AUTH_ISSUER,
    audience: process.env.AUTH_AUDIENCE,
    jwks: process.env.AUTH_JWKS_URL
  };
  process.env.AUTH_ISSUER = issuer;
  process.env.AUTH_AUDIENCE = "tsrfarm-api";
  process.env.AUTH_JWKS_URL = `${issuer}/.well-known/jwks.json`;

  try {
    const valid = await new SignJWT({})
      .setProtectedHeader({ alg: "ES256", kid: "tsrfarm-oidc-test" })
      .setIssuer(issuer).setAudience("tsrfarm-api")
      .setSubject("provider|user-123").setIssuedAt().setExpirationTime("5m")
      .sign(privateKey);
    const identity = await verifyAccessToken(valid);
    assert.deepEqual(identity, { subject: "provider|user-123", issuer });

    const wrongAudience = await new SignJWT({})
      .setProtectedHeader({ alg: "ES256", kid: "tsrfarm-oidc-test" })
      .setIssuer(issuer).setAudience("another-api")
      .setSubject("user-123").setIssuedAt().setExpirationTime("5m")
      .sign(privateKey);
    assert.equal(await verifyAccessToken(wrongAudience), null);

    const wrongIssuer = await new SignJWT({})
      .setProtectedHeader({ alg: "ES256", kid: "tsrfarm-oidc-test" })
      .setIssuer("https://unexpected-issuer.example.test").setAudience("tsrfarm-api")
      .setSubject("user-123").setIssuedAt().setExpirationTime("5m")
      .sign(privateKey);
    assert.equal(await verifyAccessToken(wrongIssuer), null);

    const expired = await new SignJWT({})
      .setProtectedHeader({ alg: "ES256", kid: "tsrfarm-oidc-test" })
      .setIssuer(issuer).setAudience("tsrfarm-api")
      .setSubject("user-123").setIssuedAt().setExpirationTime("0s")
      .sign(privateKey);
    assert.equal(await verifyAccessToken(expired), null);

    const unknownKid = await new SignJWT({})
      .setProtectedHeader({ alg: "ES256", kid: "unknown-key-id" })
      .setIssuer(issuer).setAudience("tsrfarm-api")
      .setSubject("user-123").setIssuedAt().setExpirationTime("5m")
      .sign(privateKey);
    assert.equal(await verifyAccessToken(unknownKid), null);

    const missingSubject = await new SignJWT({})
      .setProtectedHeader({ alg: "ES256", kid: "tsrfarm-oidc-test" })
      .setIssuer(issuer).setAudience("tsrfarm-api")
      .setIssuedAt().setExpirationTime("5m")
      .sign(privateKey);
    assert.equal(await verifyAccessToken(missingSubject), null);

    const unsupportedAlgorithm = await new SignJWT({})
      .setProtectedHeader({ alg: "HS256" })
      .setIssuer(issuer).setAudience("tsrfarm-api")
      .setSubject("user-123").setIssuedAt().setExpirationTime("5m")
      .sign(new TextEncoder().encode("not-a-provider-signing-key"));
    assert.equal(await verifyAccessToken(unsupportedAlgorithm), null);

    assert.equal(await verifyAccessToken("not.a.valid.jwt"), null);
    assert.equal(await verifyAccessToken("a".repeat(16_385)), null);

    process.env.AUTH_ISSUER = "http://untrusted.example.test";
    assert.equal(isOidcConfigured(), false);
    process.env.AUTH_ISSUER = "http://127.0.0.1:43123";
    process.env.AUTH_JWKS_URL = "http://user:password@127.0.0.1:43123/jwks";
    assert.equal(isOidcConfigured(), false);
  } finally {
    if (previous.issuer === undefined) delete process.env.AUTH_ISSUER;
    else process.env.AUTH_ISSUER = previous.issuer;
    if (previous.audience === undefined) delete process.env.AUTH_AUDIENCE;
    else process.env.AUTH_AUDIENCE = previous.audience;
    if (previous.jwks === undefined) delete process.env.AUTH_JWKS_URL;
    else process.env.AUTH_JWKS_URL = previous.jwks;
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});
