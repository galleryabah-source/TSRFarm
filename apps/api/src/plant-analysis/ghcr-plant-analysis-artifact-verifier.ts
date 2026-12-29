import { createHash } from "node:crypto";
import { gunzipSync } from "node:zlib";
import {
  engineBuildInfoMatches,
  isValidEngineBuildInfo,
  type EngineBuildInfo
} from "./engine-attestation-verifier.js";
import type {
  EngineArtifactVerifier,
  VerifiedOciBuildArtifact
} from "./engine-build-admission-service.js";

const REGISTRY = "ghcr.io";
const REPOSITORY = "galleryabah-source/tsrfarm-api";
const PLATFORM = "linux/amd64";
const MAX_MANIFEST_BYTES = 2 * 1024 * 1024;
const MAX_CONFIG_BYTES = 8 * 1024 * 1024;
const MAX_COMPRESSED_LAYER_BYTES = 128 * 1024 * 1024;
const MAX_UNCOMPRESSED_LAYER_BYTES = 256 * 1024 * 1024;
const MAX_TOTAL_LAYER_BYTES = 768 * 1024 * 1024;
const TARGET_FILES = new Set(["app/build-info.json", "app/base-images.lock.json"]);
const INDEX_MEDIA_TYPES = new Set([
  "application/vnd.oci.image.index.v1+json",
  "application/vnd.docker.distribution.manifest.list.v2+json"
]);
const IMAGE_MANIFEST_MEDIA_TYPES = new Set([
  "application/vnd.oci.image.manifest.v1+json",
  "application/vnd.docker.distribution.manifest.v2+json"
]);
const CONFIG_MEDIA_TYPES = new Set([
  "application/vnd.oci.image.config.v1+json",
  "application/vnd.docker.container.image.v1+json"
]);
const GZIP_LAYER_MEDIA_TYPES = new Set([
  "application/vnd.oci.image.layer.v1.tar+gzip",
  "application/vnd.docker.image.rootfs.diff.tar.gzip"
]);
const TAR_LAYER_MEDIA_TYPES = new Set([
  "application/vnd.oci.image.layer.v1.tar",
  "application/vnd.docker.image.rootfs.diff.tar"
]);
const MANIFEST_ACCEPT = [
  ...INDEX_MEDIA_TYPES,
  ...IMAGE_MANIFEST_MEDIA_TYPES
].join(", ");

type JsonRecord = Record<string, unknown>;
type RegistryAuthChallenge = { realm: string; service: string; scope: string };

function sha256(value: Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

function isRecord(value: unknown): value is JsonRecord {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function parseArtifactReference(value: string): { repository: string; digest: string } {
  const match = /^ghcr\.io\/(galleryabah-source\/tsrfarm-api)@(sha256:[0-9a-f]{64})$/.exec(value);
  if (!match) throw new Error("OCI_ARTIFACT_REFERENCE_NOT_ALLOWLISTED");
  return { repository: match[1]!, digest: match[2]! };
}

function parseBearerChallenge(value: string | null): RegistryAuthChallenge {
  if (!value || !value.startsWith("Bearer ")) throw new Error("OCI_REGISTRY_AUTH_CHALLENGE_INVALID");
  const fields = new Map<string, string>();
  for (const match of value.slice(7).matchAll(/([A-Za-z]+)="([^"]*)"/g)) {
    fields.set(match[1]!.toLowerCase(), match[2]!);
  }
  const realm = fields.get("realm") ?? "";
  const service = fields.get("service") ?? "";
  const scope = fields.get("scope") ?? "";
  const url = new URL(realm);
  if (url.protocol !== "https:" || url.hostname !== REGISTRY || url.pathname !== "/token" ||
      service !== REGISTRY || scope !== `repository:${REPOSITORY}:pull`) {
    throw new Error("OCI_REGISTRY_AUTH_CHALLENGE_NOT_ALLOWLISTED");
  }
  return { realm, service, scope };
}

async function readBounded(response: Response, maxBytes: number): Promise<Buffer> {
  const declared = Number(response.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > maxBytes) throw new Error("OCI_RESPONSE_TOO_LARGE");
  if (!response.body) return Buffer.alloc(0);
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  while (true) {
    const item = await reader.read();
    if (item.done) break;
    const chunk = Buffer.from(item.value);
    total += chunk.length;
    if (total > maxBytes) {
      await reader.cancel();
      throw new Error("OCI_RESPONSE_TOO_LARGE");
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, total);
}

function parseJson(bytes: Uint8Array, reason: string): JsonRecord {
  try {
    const value: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    if (!isRecord(value)) throw new Error(reason);
    return value;
  } catch {
    throw new Error(reason);
  }
}

function parseDigest(value: unknown): string {
  if (typeof value !== "string" || !/^sha256:[0-9a-f]{64}$/.test(value)) {
    throw new Error("OCI_DIGEST_INVALID");
  }
  return value;
}

function verifyDigest(bytes: Uint8Array, expected: string): void {
  if (`sha256:${sha256(bytes)}` !== expected) throw new Error("OCI_CONTENT_DIGEST_MISMATCH");
}

function octal(buffer: Buffer, start: number, length: number): number {
  const raw = buffer.subarray(start, start + length).toString("ascii").replace(/\0.*$/, "").trim();
  if (!raw) return 0;
  if (!/^[0-7]+$/.test(raw)) throw new Error("OCI_LAYER_TAR_SIZE_INVALID");
  const value = Number.parseInt(raw, 8);
  if (!Number.isSafeInteger(value) || value < 0) throw new Error("OCI_LAYER_TAR_SIZE_INVALID");
  return value;
}

function parsePaxPath(data: Buffer): string | null {
  let offset = 0;
  while (offset < data.length) {
    const space = data.indexOf(0x20, offset);
    if (space < 0) throw new Error("OCI_LAYER_PAX_INVALID");
    const recordLength = Number.parseInt(data.subarray(offset, space).toString("ascii"), 10);
    if (!Number.isSafeInteger(recordLength) || recordLength <= space - offset + 1 ||
        offset + recordLength > data.length) throw new Error("OCI_LAYER_PAX_INVALID");
    const record = data.subarray(space + 1, offset + recordLength - 1).toString("utf8");
    if (record.startsWith("path=")) return record.slice(5);
    offset += recordLength;
  }
  return null;
}

function normalizeTarPath(value: string): string {
  return value.replace(/^\.\//, "").replace(/^\/+/, "");
}

/** Extracts only two allowlisted metadata files; all other layer paths are ignored. */
function applyTarLayer(tar: Buffer, files: Map<string, Buffer | null>): void {
  let offset = 0;
  let pendingPaxPath: string | null = null;
  let pendingLongName: string | null = null;
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every(byte => byte === 0)) break;
    const name = header.subarray(0, 100).toString("utf8").replace(/\0.*$/, "");
    const prefix = header.subarray(345, 500).toString("utf8").replace(/\0.*$/, "");
    const type = String.fromCharCode(header[156] ?? 0);
    const size = octal(header, 124, 12);
    const dataStart = offset + 512;
    const dataEnd = dataStart + size;
    if (dataEnd > tar.length) throw new Error("OCI_LAYER_TAR_TRUNCATED");
    const data = tar.subarray(dataStart, dataEnd);

    if (type === "x") {
      pendingPaxPath = parsePaxPath(data) ?? pendingPaxPath;
    } else if (type === "L") {
      pendingLongName = data.toString("utf8").replace(/\0.*$/, "");
    } else {
      const combined = prefix ? `${prefix}/${name}` : name;
      const path = normalizeTarPath(pendingPaxPath ?? pendingLongName ?? combined);
      pendingPaxPath = null;
      pendingLongName = null;
      if (path === "app/.wh..wh..opq") {
        files.set("app/build-info.json", null);
        files.set("app/base-images.lock.json", null);
      } else if (path === "app/.wh.build-info.json") {
        files.set("app/build-info.json", null);
      } else if (path === "app/.wh.base-images.lock.json") {
        files.set("app/base-images.lock.json", null);
      } else if (TARGET_FILES.has(path) && (type === "0" || type === "\0" || type === "")) {
        files.set(path, Buffer.from(data));
      }
    }
    offset = dataStart + Math.ceil(size / 512) * 512;
  }
}

function extractLayerMetadata(layer: Buffer, mediaType: string, files: Map<string, Buffer | null>): void {
  let tar: Buffer;
  if (GZIP_LAYER_MEDIA_TYPES.has(mediaType) ||
      (mediaType === "" && layer[0] === 0x1f && layer[1] === 0x8b)) {
    tar = gunzipSync(layer, { maxOutputLength: MAX_UNCOMPRESSED_LAYER_BYTES });
  } else if (TAR_LAYER_MEDIA_TYPES.has(mediaType) || mediaType === "") {
    tar = layer;
  } else {
    throw new Error("OCI_LAYER_MEDIA_TYPE_UNSUPPORTED");
  }
  applyTarLayer(tar, files);
}

export type OciRegistryVerifierOptions = {
  fetcher?: typeof fetch;
  bearerToken?: string;
};

/**
 * Independent GHCR reader. It never publishes, signs, or writes registry records.
 * The repository allowlist is intentionally fixed to the TSRFarm API image.
 */
export class GhcrPlantAnalysisArtifactVerifier implements EngineArtifactVerifier {
  private readonly fetcher: typeof fetch;
  private bearerToken: string | undefined;

  constructor(options: OciRegistryVerifierOptions = {}) {
    this.fetcher = options.fetcher ?? fetch;
    this.bearerToken = options.bearerToken;
  }

  private async registryFetch(url: string, accept?: string, maxBytes = MAX_MANIFEST_BYTES): Promise<Buffer> {
    const headers = new Headers();
    if (accept) headers.set("accept", accept);
    if (this.bearerToken) headers.set("authorization", `Bearer ${this.bearerToken}`);
    const blobRequest = new URL(url).pathname.includes("/blobs/");
    const redirectMode: RequestRedirect = blobRequest ? "manual" : "error";
    let response = await this.fetcher(url, { headers, redirect: redirectMode });
    if (response.status === 401 && !this.bearerToken) {
      const challenge = parseBearerChallenge(response.headers.get("www-authenticate"));
      const tokenUrl = new URL(challenge.realm);
      tokenUrl.searchParams.set("service", challenge.service);
      tokenUrl.searchParams.set("scope", challenge.scope);
      const tokenResponse = await this.fetcher(tokenUrl, { redirect: "error" });
      if (!tokenResponse.ok) throw new Error("OCI_REGISTRY_TOKEN_UNAVAILABLE");
      const tokenBody = parseJson(await readBounded(tokenResponse, 64 * 1024), "OCI_REGISTRY_TOKEN_INVALID");
      const token = tokenBody.token ?? tokenBody.access_token;
      if (typeof token !== "string" || token.length < 20 || token.length > 8192) {
        throw new Error("OCI_REGISTRY_TOKEN_INVALID");
      }
      this.bearerToken = token;
      const retryHeaders = new Headers(headers);
      retryHeaders.set("authorization", `Bearer ${token}`);
      response = await this.fetcher(url, { headers: retryHeaders, redirect: redirectMode });
    }
    if (blobRequest) response = await this.followTrustedBlobRedirects(response, url, accept);
    if (!response.ok) throw new Error(`OCI_REGISTRY_HTTP_${response.status}`);
    return readBounded(response, maxBytes);
  }

  private async followTrustedBlobRedirects(
    initial: Response,
    requestUrl: string,
    accept?: string
  ): Promise<Response> {
    let response = initial;
    let currentUrl = requestUrl;
    const allowedHosts = new Set([
      "ghcr.io",
      "pkg-containers.githubusercontent.com",
      "github-cloud.s3.amazonaws.com"
    ]);
    for (let hop = 0; hop < 3; hop++) {
      if (![301, 302, 303, 307, 308].includes(response.status)) return response;
      const location = response.headers.get("location");
      if (!location) throw new Error("OCI_BLOB_REDIRECT_LOCATION_MISSING");
      const nextUrl = new URL(location, currentUrl);
      if (nextUrl.protocol !== "https:" || nextUrl.username || nextUrl.password ||
          nextUrl.port || !allowedHosts.has(nextUrl.hostname)) {
        throw new Error("OCI_BLOB_REDIRECT_NOT_ALLOWLISTED");
      }
      const redirectHeaders = new Headers();
      if (accept) redirectHeaders.set("accept", accept);
      // Never forward the GHCR bearer token to a blob CDN.
      response = await this.fetcher(nextUrl, { headers: redirectHeaders, redirect: "manual" });
      currentUrl = nextUrl.toString();
    }
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      throw new Error("OCI_BLOB_REDIRECT_LIMIT_EXCEEDED");
    }
    return response;
  }

  async verify(input: {
    artifactReference: string;
    expectedBuildInfo: unknown;
    expectedSourceCommitSha: string;
  }): Promise<VerifiedOciBuildArtifact> {
    const parsed = parseArtifactReference(input.artifactReference);
    const baseUrl = `https://${REGISTRY}/v2/${parsed.repository}`;
    const topBytes = await this.registryFetch(
      `${baseUrl}/manifests/${parsed.digest}`,
      MANIFEST_ACCEPT
    );
    verifyDigest(topBytes, parsed.digest);
    const top = parseJson(topBytes, "OCI_MANIFEST_INVALID");
    let manifestBytes = topBytes;
    let manifestDigest = parsed.digest;
    let manifestMediaType = typeof top.mediaType === "string" ? top.mediaType : "";

    if (Array.isArray(top.manifests)) {
      if (!INDEX_MEDIA_TYPES.has(manifestMediaType)) throw new Error("OCI_INDEX_MEDIA_TYPE_INVALID");
      const matches = top.manifests.filter((entry: unknown) =>
        isRecord(entry) && isRecord(entry.platform) &&
        entry.platform.os === "linux" && entry.platform.architecture === "amd64"
      ) as JsonRecord[];
      if (matches.length !== 1) throw new Error("OCI_PLATFORM_MANIFEST_AMBIGUOUS");
      manifestDigest = parseDigest(matches[0]!.digest);
      if (!Number.isSafeInteger(matches[0]!.size) || matches[0]!.size as number <= 0) {
        throw new Error("OCI_PLATFORM_DESCRIPTOR_SIZE_INVALID");
      }
      manifestBytes = await this.registryFetch(
        `${baseUrl}/manifests/${manifestDigest}`,
        MANIFEST_ACCEPT
      );
      if (manifestBytes.length !== matches[0]!.size) throw new Error("OCI_PLATFORM_DESCRIPTOR_SIZE_MISMATCH");
      verifyDigest(manifestBytes, manifestDigest);
      manifestMediaType = typeof matches[0]!.mediaType === "string" ? matches[0]!.mediaType : "";
    }

    const manifest = parseJson(manifestBytes, "OCI_IMAGE_MANIFEST_INVALID");
    if (!IMAGE_MANIFEST_MEDIA_TYPES.has(manifestMediaType) ||
        manifest.schemaVersion !== 2 || !isRecord(manifest.config) || !Array.isArray(manifest.layers) ||
        manifest.layers.length === 0 || manifest.layers.length > 64) {
      throw new Error("OCI_IMAGE_MANIFEST_INVALID");
    }
    if (typeof manifest.config.mediaType !== "string" ||
        !CONFIG_MEDIA_TYPES.has(manifest.config.mediaType) ||
        !Number.isSafeInteger(manifest.config.size) || (manifest.config.size as number) <= 0) {
      throw new Error("OCI_CONFIG_DESCRIPTOR_INVALID");
    }
    const configDigest = parseDigest(manifest.config.digest);
    const configBytes = await this.registryFetch(
      `${baseUrl}/blobs/${configDigest}`,
      "application/octet-stream",
      MAX_CONFIG_BYTES
    );
    if (configBytes.length !== manifest.config.size) throw new Error("OCI_CONFIG_DESCRIPTOR_SIZE_MISMATCH");
    verifyDigest(configBytes, configDigest);
    const config = parseJson(configBytes, "OCI_IMAGE_CONFIG_INVALID");
    if (config.os !== "linux" || config.architecture !== "amd64" || !isRecord(config.config)) {
      throw new Error("OCI_IMAGE_PLATFORM_MISMATCH");
    }

    const labels = isRecord(config.config.Labels) ? config.config.Labels : {};
    const workingDir = config.config.WorkingDir;
    const user = config.config.User;
    const cmd = config.config.Cmd;
    if (workingDir !== "/app" || user !== "node" ||
        !Array.isArray(cmd) || cmd.length !== 2 ||
        cmd[0] !== "node" || cmd[1] !== "apps/api/dist/server.js" ||
        (config.config.Entrypoint !== null && config.config.Entrypoint !== undefined &&
          (!Array.isArray(config.config.Entrypoint) || config.config.Entrypoint.length !== 0))) {
      throw new Error("OCI_RUNTIME_CONFIG_MISMATCH");
    }

    const files = new Map<string, Buffer | null>();
    let totalLayerBytes = 0;
    for (const descriptor of manifest.layers) {
      if (!isRecord(descriptor)) throw new Error("OCI_LAYER_DESCRIPTOR_INVALID");
      const digest = parseDigest(descriptor.digest);
      const mediaType = typeof descriptor.mediaType === "string" ? descriptor.mediaType : "";
      if ((!GZIP_LAYER_MEDIA_TYPES.has(mediaType) && !TAR_LAYER_MEDIA_TYPES.has(mediaType)) ||
          !Number.isSafeInteger(descriptor.size) || (descriptor.size as number) <= 0) {
        throw new Error("OCI_LAYER_DESCRIPTOR_INVALID");
      }
      const layer = await this.registryFetch(
        `${baseUrl}/blobs/${digest}`,
        "application/octet-stream",
        MAX_COMPRESSED_LAYER_BYTES
      );
      totalLayerBytes += layer.length;
      if (totalLayerBytes > MAX_TOTAL_LAYER_BYTES) throw new Error("OCI_IMAGE_LAYER_BUDGET_EXCEEDED");
      if (layer.length !== descriptor.size) throw new Error("OCI_LAYER_DESCRIPTOR_SIZE_MISMATCH");
      verifyDigest(layer, digest);
      extractLayerMetadata(layer, mediaType, files);
    }

    const buildInfoBytes = files.get("app/build-info.json");
    const baseLockBytes = files.get("app/base-images.lock.json");
    if (!buildInfoBytes || !baseLockBytes) throw new Error("OCI_BUILD_METADATA_MISSING");
    const buildInfo = parseJson(buildInfoBytes, "OCI_BUILD_INFO_INVALID") as unknown as EngineBuildInfo;
    const expectedBuildInfoKeys = [
      "schemaVersion","engineVersion","sourceCommitSha","sourceTreeSha",
      "dependencyLockSha256","runtimeContractSha256","baseImageLockSha256",
      "baseImageIndexDigest","baseImagePlatform","baseImagePlatformManifestDigest",
      "apiPackageName","apiPackageVersion","nodeVersion","npmVersion","entrypoint"
    ].sort();
    if (Object.keys(buildInfo).sort().join("|") !== expectedBuildInfoKeys.join("|") ||
        !isValidEngineBuildInfo(buildInfo) ||
        !isValidEngineBuildInfo(input.expectedBuildInfo) ||
        !engineBuildInfoMatches(buildInfo, input.expectedBuildInfo) ||
        buildInfo.sourceCommitSha !== input.expectedSourceCommitSha) {
      throw new Error("OCI_BUILD_INFO_MISMATCH");
    }

    if (sha256(baseLockBytes) !== buildInfo.baseImageLockSha256) {
      throw new Error("OCI_BASE_IMAGE_LOCK_DIGEST_MISMATCH");
    }
    const baseLock = parseJson(baseLockBytes, "OCI_BASE_IMAGE_LOCK_INVALID");
    if (baseLock.schemaVersion !== "tsrfarm-base-image-lock-v1" ||
        baseLock.platform !== PLATFORM || !Array.isArray(baseLock.images)) {
      throw new Error("OCI_BASE_IMAGE_LOCK_INVALID");
    }
    const nodeBase = baseLock.images.find((entry: unknown) =>
      isRecord(entry) && entry.name === "node"
    );
    if (!isRecord(nodeBase) || nodeBase.reference !== "docker.io/library/node:22.24.0-bookworm-slim" ||
        nodeBase.indexDigest !== buildInfo.baseImageIndexDigest ||
        nodeBase.platformManifestDigest !== buildInfo.baseImagePlatformManifestDigest ||
        buildInfo.baseImagePlatform !== PLATFORM ||
        !Array.isArray(nodeBase.stages) ||
        !nodeBase.stages.includes("build") || !nodeBase.stages.includes("runtime")) {
      throw new Error("OCI_BASE_IMAGE_PROVENANCE_MISMATCH");
    }

    const expectedLabels: Record<string, string> = {
      "org.opencontainers.image.revision": buildInfo.sourceCommitSha,
      "io.tsrfarm.plant-analysis.engine-version": buildInfo.engineVersion,
      "io.tsrfarm.plant-analysis.runtime-contract-sha256": buildInfo.runtimeContractSha256,
      "io.tsrfarm.plant-analysis.dependency-lock-sha256": buildInfo.dependencyLockSha256,
      "io.tsrfarm.plant-analysis.base-image-lock-sha256": buildInfo.baseImageLockSha256,
      "io.tsrfarm.plant-analysis.base-image-index-digest": buildInfo.baseImageIndexDigest,
      "io.tsrfarm.plant-analysis.base-image-platform": buildInfo.baseImagePlatform,
      "io.tsrfarm.plant-analysis.base-image-platform-manifest-digest": buildInfo.baseImagePlatformManifestDigest
    };
    for (const [key, value] of Object.entries(expectedLabels)) {
      if (labels[key] !== value) throw new Error("OCI_IMAGE_LABEL_MISMATCH");
    }

    return {
      buildInfo,
      manifestDigest: parsed.digest,
      immutableArtifactUri: input.artifactReference,
      imageLabelsVerified: true,
      baseImageProvenanceVerified: true,
      entrypointVerified: true
    };
  }
}
