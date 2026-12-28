// Cloudflare Worker edge proxy for the full Node.js Fastify API Container.
// Cloudflare Workers provides this virtual module at bundle time.
// @ts-expect-error Cloudflare Workers built-in module is not a Node package.
import { DurableObject } from "cloudflare:workers";

type Env = {
  API_CONTAINER: {
    getByName(name: string): {
      fetch(request: Request): Promise<Response>;
    };
  };
  DATABASE_URL: string;
  DATABASE_SSL: string;
  AUTH_ISSUER: string;
  AUTH_AUDIENCE: string;
  AUTH_JWKS_URL: string;
  SUPABASE_URL?: string;
  SUPABASE_SERVICE_ROLE_KEY?: string;
};

type ContainerPort = {
  fetch(request: Request | string): Promise<Response>;
};

type ApiContainerHandle = {
  running: boolean;
  start(options?: { env?: Record<string, string>; enableInternet?: boolean }): void;
  setInactivityTimeout(milliseconds: number): Promise<void>;
  getTcpPort(port: number): ContainerPort;
};

const API_CONTAINER_NAME = "tsrfarm-api-staging";
const API_PORT = 8080;
const INACTIVITY_TIMEOUT_MS = 10 * 60 * 1000;
const STARTUP_ATTEMPTS = 100;
const STARTUP_DELAY_MS = 200;

export class ApiContainer extends DurableObject {
  private readonly env: Env;
  private readonly ctx: { container: ApiContainerHandle };
  private starting: Promise<void> | undefined;

  constructor(ctx: { container: ApiContainerHandle }, env: Env) {
    super(ctx, env);
    this.ctx = ctx;
    this.env = env;
  }

  async fetch(request: Request): Promise<Response> {
    this.starting ??= this.startAndWaitForPort().finally(() => {
      this.starting = undefined;
    });
    await this.starting;

    const url = new URL(request.url);
    url.protocol = "http:";
    url.host = "container";
    const forwarded = new Request(url, request);
    forwarded.headers.delete("host");
    return (this.ctx.container as ApiContainerHandle)
      .getTcpPort(API_PORT)
      .fetch(forwarded);
  }

  private async startAndWaitForPort(): Promise<void> {
    const container = this.ctx.container as ApiContainerHandle;
    await container.setInactivityTimeout(INACTIVITY_TIMEOUT_MS);

    if (!container.running) {
      const required = [
        this.env.DATABASE_URL,
        this.env.AUTH_ISSUER,
        this.env.AUTH_AUDIENCE,
        this.env.AUTH_JWKS_URL
      ];
      if (required.some(value => !value || value.includes("replace-with"))) {
        throw new Error("TSRFARM_API_STAGING_SECRETS_MISSING");
      }

      container.start({
        enableInternet: true,
        env: {
          NODE_ENV: "production",
          HOST: "0.0.0.0",
          PORT: String(API_PORT),
          DATABASE_URL: this.env.DATABASE_URL,
          DATABASE_SSL: this.env.DATABASE_SSL || "true",
          AUTH_ISSUER: this.env.AUTH_ISSUER,
          AUTH_AUDIENCE: this.env.AUTH_AUDIENCE,
          AUTH_JWKS_URL: this.env.AUTH_JWKS_URL,
          ...(this.env.SUPABASE_URL ? { SUPABASE_URL: this.env.SUPABASE_URL } : {}),
          ...(this.env.SUPABASE_SERVICE_ROLE_KEY
            ? { SUPABASE_SERVICE_ROLE_KEY: this.env.SUPABASE_SERVICE_ROLE_KEY }
            : {})
        }
      });
    }

    const port = container.getTcpPort(API_PORT);
    let lastError: unknown;
    for (let attempt = 0; attempt < STARTUP_ATTEMPTS; attempt += 1) {
      try {
        const response = await port.fetch("http://container/healthz");
        await response.body?.cancel();
        if (!response.ok) throw new Error(`API container health returned ${response.status}`);
        return;
      } catch (error) {
        lastError = error;
        await new Promise(resolve => setTimeout(resolve, STARTUP_DELAY_MS));
      }
    }
    throw new Error("TSRFARM_API_CONTAINER_START_TIMEOUT", { cause: lastError });
  }
}

export default {
  fetch(request: Request, env: Env): Promise<Response> {
    return env.API_CONTAINER.getByName(API_CONTAINER_NAME).fetch(request);
  }
};
