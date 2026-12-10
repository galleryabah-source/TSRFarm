import { NextRequest, NextResponse } from "next/server";

type RouteContext = {
  params: Promise<{ path: string[] }>;
};

/**
 * Same-origin bridge to the private Fastify API.
 * Only the configured server-side API origin is used; caller input controls
 * path segments and query parameters, never the upstream host.
 */
async function proxy(request: NextRequest, context: RouteContext) {
  const apiBaseUrl = process.env.TSRFARM_API_URL;
  if (!apiBaseUrl) {
    return NextResponse.json(
      { error: { code: "API_NOT_CONFIGURED", message: "Layanan API belum dikonfigurasi." } },
      { status: 503 }
    );
  }

  const { path } = await context.params;
  if (!path.length || path.some(segment => segment === "." || segment === "..")) {
    return NextResponse.json(
      { error: { code: "INVALID_API_PATH", message: "Path API tidak valid." } },
      { status: 400 }
    );
  }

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
    const body = method === "GET" || method === "HEAD" ? undefined : await request.arrayBuffer();
    const upstream = await fetch(upstreamUrl, {
      method,
      headers,
      ...(body ? { body } : {}),
      cache: "no-store",
      redirect: "manual"
    });
    const responseHeaders = new Headers({
      "cache-control": "no-store"
    });
    const contentType = upstream.headers.get("content-type");
    if (contentType) responseHeaders.set("content-type", contentType);
    const responseBody = method === "HEAD" || upstream.status === 204 || upstream.status === 304
      ? null
      : await upstream.arrayBuffer();
    return new NextResponse(responseBody, {
      status: upstream.status,
      headers: responseHeaders
    });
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
