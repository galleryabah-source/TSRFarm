import { Pool } from "pg";
import { buildApp } from "./app.js";

// Cloudflare's Workers runtime provides this virtual module when nodejs_compat is enabled.
// @ts-expect-error Cloudflare Workers built-in module, resolved by Wrangler.
import { httpServerHandler } from "cloudflare:node";

type Env = {
  HYPERDRIVE?: {
    connectionString: string;
  };
};

type WorkerContext = {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException(): void;
};

type HttpHandler = {
  fetch(request: Request, env: Env, context: WorkerContext): Promise<Response>;
};

let handlerPromise: Promise<HttpHandler> | undefined;

async function createHandler(env: Env): Promise<HttpHandler> {
  const connectionString = env.HYPERDRIVE?.connectionString;
  if (!connectionString) {
    throw new Error("HYPERDRIVE binding is required; configure a dedicated TSRFARM staging Hyperdrive.");
  }

  // Hyperdrive owns the upstream connection pool. maxUses=1 prevents a pg client
  // socket from being recycled across separate Worker request checkouts.
  const pool = new Pool({
    connectionString,
    max: 10,
    maxUses: 1,
    idleTimeoutMillis: 0,
    connectionTimeoutMillis: 5_000,
    statement_timeout: 5_000,
    application_name: "tsrfarm-api-cloudflare-worker"
  });

  // Fastify's Pino logger currently relies on Node internals unavailable in Workers.
  // Worker logs are emitted through console and Cloudflare Observability instead.
  const app = buildApp(pool, { logger: false });
  await app.ready();
  return httpServerHandler(app.server) as HttpHandler;
}

export default {
  async fetch(request: Request, env: Env, context: WorkerContext): Promise<Response> {
    handlerPromise ??= createHandler(env).catch((error) => {
      handlerPromise = undefined;
      throw error;
    });
    const handler = await handlerPromise;
    return handler.fetch(request, env, context);
  }
};
