import { NextRequest, NextResponse } from "next/server";

type RouteContext = { params: Promise<{ path: string[] }> };

/** Same-origin bridge. The upstream host is server-configured; only explicit API routes pass. */
async function proxy(request: NextRequest, context: RouteContext) {
  const apiBaseUrl = process.env.TSRFARM_API_URL;
  if (!apiBaseUrl) return NextResponse.json(
    { error: { code: "API_NOT_CONFIGURED", message: "Layanan API belum dikonfigurasi." } },
    { status: 503 }
  );

  const { path } = await context.params;
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  const tenant = path[0] === "tenants" && uuid.test(path[1] ?? "");
  const farm = tenant && path[2] === "farms" && uuid.test(path[3] ?? "");
  const plot = tenant && path[2] === "farms" && uuid.test(path[3] ?? "") && path[4] === "plots" && uuid.test(path[5] ?? "");
  const cycle = tenant && path[2] === "planting-cycles" && uuid.test(path[3] ?? "");
  const plotCycles = tenant && path[2] === "plots" && uuid.test(path[3] ?? "") && path[4] === "planting-cycles";
  const sync = tenant && path[2] === "sync";

  const allowed =
    (path.length === 1 && path[0] === "crops" && request.method === "GET") ||
    (tenant && path.length === 3 && path[2] === "farms" && request.method === "GET") ||
    (tenant && path.length === 3 && path[2] === "farms" && request.method === "POST") ||
    (farm && path.length === 5 && path[4] === "plots" && request.method === "GET") ||
    (farm && path.length === 5 && path[4] === "plots" && request.method === "POST") ||
    (plot && path.length === 6 && request.method === "PATCH") ||
    (plotCycles && path.length === 5 && request.method === "GET") ||
    (plotCycles && path.length === 5 && request.method === "POST") ||
    (cycle && path.length === 5 && path[4] === "status" && request.method === "POST") ||
    (cycle && path.length === 5 && path[4] === "observations" && request.method === "GET") ||
    (cycle && path.length === 5 && path[4] === "observations" && request.method === "POST") ||
    (cycle && path.length === 5 && path[4] === "field-guide" && request.method === "GET") ||
    (cycle && path.length === 5 && path[4] === "plant-health-cases" && ["GET","POST"].includes(request.method)) ||
    (cycle && path.length === 7 && path[4] === "plant-health-cases" && uuid.test(path[5] ?? "") && path[6] === "assessments" && ["GET","POST"].includes(request.method)) ||
    (tenant && path.length === 5 && path[2] === "plots" && uuid.test(path[3] ?? "") && path[4] === "soil-samples" && ["GET","POST"].includes(request.method)) ||
    (tenant && path.length === 7 && path[2] === "plots" && uuid.test(path[3] ?? "") && path[4] === "soil-samples" && uuid.test(path[5] ?? "") && path[6] === "results" && ["GET","POST"].includes(request.method)) ||
    (tenant && path.length === 8 && path[2] === "plots" && uuid.test(path[3] ?? "") && path[4] === "soil-samples" && uuid.test(path[5] ?? "") && path[6] === "interpretation-context" && request.method === "GET") ||
    (sync && path.length === 4 && path[3] === "bootstrap" && request.method === "POST") ||
    (sync && path.length === 6 && path[3] === "bootstrap" && uuid.test(path[4] ?? "") && path[5] === "items" && request.method === "GET") ||
    (sync && path.length === 4 && path[3] === "batches" && request.method === "POST") ||
    (sync && path.length === 4 && path[3] === "changes" && request.method === "GET");

  if (!allowed) return NextResponse.json(
    { error: { code: "API_ROUTE_NOT_ALLOWED", message: "Rute API tidak diizinkan melalui web proxy." } },
    { status: 404 }
  );

  const upstreamUrl = new URL(
    `/api/v1/${path.map(segment => encodeURIComponent(segment)).join("/")}`,
    apiBaseUrl
  );
  upstreamUrl.search = request.nextUrl.search;
  const headers = new Headers();
  for (const name of ["authorization", "content-type", "accept", "x-request-id"]) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }

  try {
    const method = request.method;
    const body = method === "GET" ? undefined : await request.arrayBuffer();
    const upstream = await fetch(upstreamUrl, {
      method, headers, ...(body ? { body } : {}),
      cache: "no-store", redirect: "manual"
    });
    const responseHeaders = new Headers({ "cache-control": "no-store" });
    const contentType = upstream.headers.get("content-type");
    if (contentType) responseHeaders.set("content-type", contentType);
    const responseBody = upstream.status === 204 || upstream.status === 304 ? null : await upstream.arrayBuffer();
    return new NextResponse(responseBody, { status: upstream.status, headers: responseHeaders });
  } catch {
    return NextResponse.json(
      { error: { code: "API_UPSTREAM_UNAVAILABLE", message: "Layanan API sementara tidak dapat dihubungi." } },
      { status: 502 }
    );
  }
}

export const GET = proxy;
export const POST = proxy;
export const PUT = proxy;
export const PATCH = proxy;
export const DELETE = proxy;
