import { createRemoteJWKSet, jwtVerify, type JWTPayload } from "jose";

export type VerifiedIdentity = { subject: string; issuer: string };
type OidcConfig = { issuer: string; audience: string; jwksUrl: URL };
let cachedConfigKey = "";
let cachedJwks: ReturnType<typeof createRemoteJWKSet> | undefined;

function isLoopbackHost(hostname: string): boolean {
  const normalized = hostname.replace(/^\\[|\\]$/g, "").toLowerCase();
  return normalized === "localhost" || normalized === "127.0.0.1" || normalized === "::1";
}

function readOidcConfig(): OidcConfig | null {
  const issuerValue = process.env.AUTH_ISSUER?.trim();
  const audience = process.env.AUTH_AUDIENCE?.trim();
  const jwksValue = process.env.AUTH_JWKS_URL?.trim();
  if (!issuerValue || !audience || !jwksValue) return null;
  try {
    const issuerUrl = new URL(issuerValue);
    const jwksUrl = new URL(jwksValue);
    const localIssuerHttp = issuerUrl.protocol === "http:" && isLoopbackHost(issuerUrl.hostname);
    const localJwksHttp = jwksUrl.protocol === "http:" && isLoopbackHost(jwksUrl.hostname);

    // OIDC issuer identifiers must be canonical URLs, not credential-bearing
    // or fragment-bearing URLs. Plain HTTP is restricted to loopback testing.
    if (issuerUrl.username || issuerUrl.password || issuerUrl.search || issuerUrl.hash) return null;
    if (jwksUrl.username || jwksUrl.password || jwksUrl.hash) return null;
    if (issuerUrl.protocol !== "https:" && !localIssuerHttp) return null;
    if (jwksUrl.protocol !== "https:" && !localJwksHttp) return null;
    return { issuer: issuerValue, audience, jwksUrl };
  } catch { return null; }
}

export function isOidcConfigured(): boolean { return readOidcConfig() !== null; }

function getRemoteJwks(config: OidcConfig) {
  const key = config.jwksUrl.toString();
  if (cachedJwks && cachedConfigKey === key) return cachedJwks;
  cachedJwks = createRemoteJWKSet(config.jwksUrl, {
    timeoutDuration: 5_000, cooldownDuration: 30_000, cacheMaxAge: 10 * 60_000
  });
  cachedConfigKey = key;
  return cachedJwks;
}

export async function verifyAccessToken(token: string): Promise<VerifiedIdentity | null> {
  if (token.length === 0 || token.length > 16_384) return null;
  const config = readOidcConfig();
  if (!config) return null;
  try {
    const { payload } = await jwtVerify(token, getRemoteJwks(config), {
      issuer: config.issuer, audience: config.audience,
      algorithms: ["ES256", "RS256", "EdDSA"],
      requiredClaims: ["sub", "iss", "exp"]
    });
    const subject = (payload as JWTPayload).sub;
    if (typeof subject !== "string" || subject.length < 1 || subject.length > 255) return null;
    return { subject, issuer: config.issuer };
  } catch { return null; }
}
