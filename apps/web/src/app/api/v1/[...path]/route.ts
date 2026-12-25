import { NextRequest, NextResponse } from "next/server";
import { createApiProxyRequestHeaders } from "../../../../lib/api-proxy-headers.mjs";
import { isApiProxyRouteAllowed } from "../../../../lib/api-proxy-routes.mjs";

type RouteContext = { params: Promise<{ path: string[] }> };

/** Same-origin bridge. The upstream host is server-configured; only explicit API routes pass. */
async function proxy(request: NextRequest, context: RouteContext) {
  const apiBaseUrl = process.env.TSRFARM_API_URL;
  if (!apiBaseUrl) return NextResponse.json(
    { error: { code: "API_NOT_CONFIGURED", message: "Layanan API belum dikonfigurasi." } },
    { status: 503 }
  );

  const { path } = await context.params;
  if (!isApiProxyRouteAllowed(path, request.method)) return NextResponse.json(
    { error: { code: "API_ROUTE_NOT_ALLOWED", message: "Rute API tidak diizinkan melalui web proxy." } },
    { status: 404 }
  );

  const upstreamUrl = new URL(
    `/api/v1/${path.map(segment => encodeURIComponent(segment)).join("/")}`,
    apiBaseUrl
  );
  upstreamUrl.search = request.nextUrl.search;
  const headers = createApiProxyRequestHeaders(request.headers);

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
