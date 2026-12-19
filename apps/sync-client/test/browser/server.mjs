import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const port = Number(process.env.PORT ?? 4173);
const stats = { bootstrap: {}, changes: {} };
const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();

function count(group, tenantId) {
  group[tenantId] = (group[tenantId] ?? 0) + 1;
}

function json(response, status, body) {
  response.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  response.end(JSON.stringify(body));
}

function delay(ms) {
  return new Promise(resolveDelay => setTimeout(resolveDelay, ms));
}

const server = createServer(async (request, response) => {
  const url = new URL(request.url ?? "/", "http://127.0.0.1");
  if (url.pathname === "/__test__/stats") return json(response, 200, stats);
  if (url.pathname === "/__test__/reset" && request.method === "POST") {
    for (const key of Object.keys(stats.bootstrap)) delete stats.bootstrap[key];
    for (const key of Object.keys(stats.changes)) delete stats.changes[key];
    return json(response, 200, { reset: true });
  }

  if (url.pathname.startsWith("/api/v1/")) {
    if (request.headers.authorization !== "Bearer browser-e2e-token") {
      return json(response, 401, { error: { message: "Unauthorized test session" } });
    }
    if (request.headers["x-device-credential"] !== "browser-e2e-device-credential") {
      return json(response, 401, { error: { message: "Unauthorized test device" } });
    }
    const match = url.pathname.match(/^\/api\/v1\/tenants\/([^/]+)\/sync\/(.*)$/);
    if (!match) return json(response, 404, { error: { message: "Unknown test API route" } });
    const tenantId = decodeURIComponent(match[1]);
    const route = match[2];

    if (request.method === "POST" && route === "bootstrap") {
      count(stats.bootstrap, tenantId);
      await delay(700);
      return json(response, 201, {
        data: {
          sessionId: "session-" + tenantId,
          cursorWatermark: "0",
          itemCount: 0,
          expiresAt,
          pageSize: 200
        }
      });
    }
    if (request.method === "POST" && /^bootstrap\/[^/]+\/complete$/.test(route)) {
      return json(response, 200, { data: { status: "complete" } });
    }
    if (request.method === "GET" && route.startsWith("bootstrap/") && route.endsWith("/items")) {
      return json(response, 200, {
        data: [],
        page: { nextCursor: "0", hasMore: false, cursorWatermark: "0", itemCount: 0, expiresAt }
      });
    }
    if (request.method === "POST" && route.startsWith("bootstrap/") && route.endsWith("/complete")) {
      return json(response, 200, {
        data: { status: "complete", idempotent: false }
      });
    }
    if (request.method === "GET" && route === "changes") {
      count(stats.changes, tenantId);
      return json(response, 200, { data: [], nextCursor: url.searchParams.get("after") ?? "0", hasMore: false });
    }
    return json(response, 404, { error: { message: "Unknown test sync endpoint" } });
  }

  const requested = url.pathname === "/" ? "/test/browser/index.html" : decodeURIComponent(url.pathname);
  const file = resolve(root, "." + requested);
  if (file !== root && !file.startsWith(root + sep)) return json(response, 403, { error: "Forbidden" });
  try {
    const body = await readFile(file);
    const type = extname(file) === ".html" ? "text/html; charset=utf-8" :
      extname(file) === ".js" || extname(file) === ".mjs" ? "text/javascript; charset=utf-8" :
      "application/octet-stream";
    response.writeHead(200, { "content-type": type, "cache-control": "no-store" });
    response.end(body);
  } catch {
    json(response, 404, { error: "Not found" });
  }
});

server.listen(port, "127.0.0.1", () => {
  process.stdout.write("TSRFarm browser sync E2E server listening on " + port + "\n");
});
