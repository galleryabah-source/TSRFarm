import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import test from "node:test";
import {
  GhcrPlantAnalysisArtifactVerifier
} from "../src/plant-analysis/ghcr-plant-analysis-artifact-verifier.js";
import type { EngineBuildInfo } from "../src/plant-analysis/engine-attestation-verifier.js";

const digest = (value: Uint8Array | string) =>
  "sha256:" + createHash("sha256").update(value).digest("hex");

function tarEntry(name: string, value: Buffer): Buffer {
  const header = Buffer.alloc(512);
  header.write(name, 0, 100, "utf8");
  header.write("0000644\0", 100, 8, "ascii");
  header.write("0000000\0", 108, 8, "ascii");
  header.write("0000000\0", 116, 8, "ascii");
  header.write(value.length.toString(8).padStart(11, "0") + "\0", 124, 12, "ascii");
  header.write("00000000000\0", 136, 12, "ascii");
  header.fill(0x20, 148, 156);
  header[156] = "0".charCodeAt(0);
  header.write("ustar\0", 257, 6, "ascii");
  header.write("00", 263, 2, "ascii");
  const checksum = header.reduce((sum, byte) => sum + byte, 0);
  header.write(checksum.toString(8).padStart(6, "0") + "\0 ", 148, 8, "ascii");
  const padding = Buffer.alloc((512 - (value.length % 512)) % 512);
  return Buffer.concat([header, value, padding]);
}

function tarLayer(files: Array<[string, Buffer]>): Buffer {
  return gzipSync(Buffer.concat([
    ...files.map(([name, value]) => tarEntry(name, value)),
    Buffer.alloc(1024)
  ]));
}

function buildFixture(options: {
  corruptIndex?: boolean;
  corruptBaseLock?: boolean;
  wrongLabel?: boolean;
  omitBuildInfo?: boolean;
} = {}) {
  const baseLock = {
    schemaVersion: "tsrfarm-base-image-lock-v1",
    platform: "linux/amd64",
    images: [{
      name: "node",
      reference: "docker.io/library/node:22.24.0-bookworm-slim",
      indexDigest: "sha256:" + "1".repeat(64),
      platformManifestDigest: "sha256:" + "2".repeat(64),
      platform: { os: "linux", architecture: "amd64" },
      stages: ["build", "runtime"]
    }]
  };
  let baseLockBytes = Buffer.from(JSON.stringify(baseLock));
  const buildInfo: EngineBuildInfo = {
    schemaVersion: "tsrfarm-build-info-v1",
    engineVersion: "a3-engine-v1",
    sourceCommitSha: "a".repeat(40),
    sourceTreeSha: "b".repeat(40),
    dependencyLockSha256: "c".repeat(64),
    runtimeContractSha256: "d".repeat(64),
    baseImageLockSha256: createHash("sha256").update(baseLockBytes).digest("hex"),
    baseImageIndexDigest: baseLock.images[0]!.indexDigest,
    baseImagePlatform: "linux/amd64",
    baseImagePlatformManifestDigest: baseLock.images[0]!.platformManifestDigest,
    apiPackageName: "@tsrfarm/api",
    apiPackageVersion: "0.1.0",
    nodeVersion: "v22.24.0",
    npmVersion: "10.9.4",
    entrypoint: "apps/api/dist/server.js"
  };
  if (options.corruptBaseLock) {
    baseLockBytes = Buffer.from(JSON.stringify({ ...baseLock, platform: "linux/arm64" }));
  }
  const buildInfoBytes = Buffer.from(JSON.stringify(buildInfo));
  const labels: Record<string, string> = {
    "org.opencontainers.image.revision": buildInfo.sourceCommitSha,
    "io.tsrfarm.plant-analysis.engine-version": buildInfo.engineVersion,
    "io.tsrfarm.plant-analysis.runtime-contract-sha256": buildInfo.runtimeContractSha256,
    "io.tsrfarm.plant-analysis.dependency-lock-sha256": buildInfo.dependencyLockSha256,
    "io.tsrfarm.plant-analysis.base-image-lock-sha256": buildInfo.baseImageLockSha256,
    "io.tsrfarm.plant-analysis.base-image-index-digest": buildInfo.baseImageIndexDigest,
    "io.tsrfarm.plant-analysis.base-image-platform": buildInfo.baseImagePlatform,
    "io.tsrfarm.plant-analysis.base-image-platform-manifest-digest": buildInfo.baseImagePlatformManifestDigest
  };
  if (options.wrongLabel) labels["org.opencontainers.image.revision"] = "f".repeat(40);

  const layer = tarLayer([
    ...(!options.omitBuildInfo ? [["app/build-info.json", buildInfoBytes] as [string, Buffer]] : []),
    ["app/base-images.lock.json", baseLockBytes]
  ]);
  const config = {
    architecture: "amd64",
    os: "linux",
    config: {
      Labels: labels,
      WorkingDir: "/app",
      User: "node",
      Cmd: ["node", "apps/api/dist/server.js"],
      Entrypoint: null
    }
  };
  const configBytes = Buffer.from(JSON.stringify(config));
  const configDigest = digest(configBytes);
  const layerDigest = digest(layer);
  const manifestBytes = Buffer.from(JSON.stringify({
    schemaVersion: 2,
    mediaType: "application/vnd.oci.image.manifest.v1+json",
    config: { mediaType: "application/vnd.oci.image.config.v1+json", digest: configDigest, size: configBytes.length },
    layers: [{
      mediaType: "application/vnd.oci.image.layer.v1.tar+gzip",
      digest: layerDigest,
      size: layer.length
    }]
  }));
  const manifestDigest = digest(manifestBytes);
  const indexBytes = Buffer.from(JSON.stringify({
    schemaVersion: 2,
    mediaType: "application/vnd.oci.image.index.v1+json",
    manifests: [{
      mediaType: "application/vnd.oci.image.manifest.v1+json",
      digest: manifestDigest,
      size: manifestBytes.length,
      platform: { os: "linux", architecture: "amd64" }
    }]
  }));
  const indexDigest = digest(indexBytes);
  const imageReference = `ghcr.io/galleryabah-source/tsrfarm-api@${indexDigest}`;
  const paths = new Map<string, Buffer>([
    [`/v2/galleryabah-source/tsrfarm-api/manifests/${indexDigest}`,
      options.corruptIndex ? Buffer.from(indexBytes.toString() + " ") : indexBytes],
    [`/v2/galleryabah-source/tsrfarm-api/manifests/${manifestDigest}`, manifestBytes],
    [`/v2/galleryabah-source/tsrfarm-api/blobs/${configDigest}`, configBytes],
    [`/v2/galleryabah-source/tsrfarm-api/blobs/${layerDigest}`, layer]
  ]);
  const fetcher: typeof fetch = async (input) => {
    const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
    const body = paths.get(url.pathname);
    return body
      ? new Response(body, { status: 200 })
      : new Response("not found", { status: 404 });
  };
  return {
    buildInfo,
    imageReference,
    fetcher,
    verify: () => new GhcrPlantAnalysisArtifactVerifier({ fetcher }).verify({
      artifactReference: imageReference,
      expectedBuildInfo: buildInfo,
      expectedSourceCommitSha: buildInfo.sourceCommitSha
    })
  };
}

test("verifies immutable GHCR index, amd64 manifest, config, labels and embedded build metadata", async () => {
  const fixture = buildFixture();
  const result = await fixture.verify();
  assert.equal(result.manifestDigest, fixture.imageReference.split("@")[1]);
  assert.equal(result.immutableArtifactUri, fixture.imageReference);
  assert.deepEqual(result.buildInfo, fixture.buildInfo);
  assert.equal(result.imageLabelsVerified, true);
  assert.equal(result.baseImageProvenanceVerified, true);
  assert.equal(result.entrypointVerified, true);
});

test("rejects a registry response whose bytes do not match the immutable index digest", async () => {
  const fixture = buildFixture({ corruptIndex: true });
  await assert.rejects(fixture.verify(), /OCI_CONTENT_DIGEST_MISMATCH/);
});

test("rejects missing embedded build-info", async () => {
  const fixture = buildFixture({ omitBuildInfo: true });
  await assert.rejects(fixture.verify(), /OCI_BUILD_METADATA_MISSING/);
});

test("rejects a base-image lock whose bytes differ from the embedded lock digest", async () => {
  const fixture = buildFixture({ corruptBaseLock: true });
  await assert.rejects(fixture.verify(), /OCI_BASE_IMAGE_LOCK_DIGEST_MISMATCH/);
});

test("rejects image labels that do not match embedded build identity", async () => {
  const fixture = buildFixture({ wrongLabel: true });
  await assert.rejects(fixture.verify(), /OCI_IMAGE_LABEL_MISMATCH/);
});

test("rejects an artifact reference outside the single approved GHCR repository", async () => {
  const fixture = buildFixture();
  const verifier = new GhcrPlantAnalysisArtifactVerifier({ fetcher: fixture.fetcher });
  await assert.rejects(verifier.verify({
    artifactReference: fixture.imageReference.replace("tsrfarm-api", "untrusted-image"),
    expectedBuildInfo: fixture.buildInfo,
    expectedSourceCommitSha: fixture.buildInfo.sourceCommitSha
  }), /OCI_ARTIFACT_REFERENCE_NOT_ALLOWLISTED/);
});


test("obtains a short-lived pull token only from the allowlisted GHCR token endpoint", async () => {
  const fixture = buildFixture();
  const tokenValue = "t".repeat(48);
  let challenged = false;
  const authenticatedFetch: typeof fetch = async (input, init) => {
    const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
    if (url.pathname === "/token") {
      assert.equal(url.hostname, "ghcr.io");
      assert.equal(url.searchParams.get("service"), "ghcr.io");
      assert.equal(url.searchParams.get("scope"), "repository:galleryabah-source/tsrfarm-api:pull");
      return new Response(JSON.stringify({ token: tokenValue }), { status: 200 });
    }
    const headers = new Headers(init?.headers);
    if (!challenged && url.pathname.includes("/manifests/")) {
      challenged = true;
      return new Response(null, {
        status: 401,
        headers: {
          "www-authenticate": 'Bearer realm="https://ghcr.io/token",service="ghcr.io",scope="repository:galleryabah-source/tsrfarm-api:pull"'
        }
      });
    }
    assert.equal(headers.get("authorization"), `Bearer ${tokenValue}`);
    return fixture.fetcher(input, init);
  };
  const result = await new GhcrPlantAnalysisArtifactVerifier({ fetcher: authenticatedFetch }).verify({
    artifactReference: fixture.imageReference,
    expectedBuildInfo: fixture.buildInfo,
    expectedSourceCommitSha: fixture.buildInfo.sourceCommitSha
  });
  assert.equal(result.imageLabelsVerified, true);
});

test("rejects a registry auth challenge that redirects token acquisition outside GHCR", async () => {
  const fixture = buildFixture();
  const unsafeFetch: typeof fetch = async (input, init) => {
    const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
    if (url.pathname.includes("/manifests/")) {
      return new Response(null, {
        status: 401,
        headers: {
          "www-authenticate": 'Bearer realm="https://attacker.example/token",service="ghcr.io",scope="repository:galleryabah-source/tsrfarm-api:pull"'
        }
      });
    }
    return fixture.fetcher(input, init);
  };
  const verifier = new GhcrPlantAnalysisArtifactVerifier({ fetcher: unsafeFetch });
  await assert.rejects(verifier.verify({
    artifactReference: fixture.imageReference,
    expectedBuildInfo: fixture.buildInfo,
    expectedSourceCommitSha: fixture.buildInfo.sourceCommitSha
  }), /OCI_REGISTRY_AUTH_CHALLENGE_NOT_ALLOWLISTED/);
});


test("follows only allowlisted HTTPS blob CDN redirects and never forwards registry bearer tokens", async () => {
  const fixture = buildFixture();
  const blobs = new Map<string, Buffer>();
  const redirectingFetch: typeof fetch = async (input, init) => {
    const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
    const headers = new Headers(init?.headers);
    if (url.hostname === "ghcr.io" && url.pathname.includes("/blobs/")) {
      const original = await fixture.fetcher(input, init);
      const bytes = Buffer.from(await original.arrayBuffer());
      const digest = url.pathname.split("/").pop()!;
      const path = `/blobs/${digest}`;
      blobs.set(path, bytes);
      return new Response(null, {
        status: 307,
        headers: { location: `https://pkg-containers.githubusercontent.com${path}` }
      });
    }
    if (url.hostname === "pkg-containers.githubusercontent.com") {
      assert.equal(headers.get("authorization"), null);
      const bytes = blobs.get(url.pathname);
      return bytes ? new Response(bytes) : new Response("missing", { status: 404 });
    }
    return fixture.fetcher(input, init);
  };
  const result = await new GhcrPlantAnalysisArtifactVerifier({ fetcher: redirectingFetch }).verify({
    artifactReference: fixture.imageReference,
    expectedBuildInfo: fixture.buildInfo,
    expectedSourceCommitSha: fixture.buildInfo.sourceCommitSha
  });
  assert.equal(result.baseImageProvenanceVerified, true);
});

test("blocks a blob redirect to an untrusted hostname before issuing the redirected request", async () => {
  const fixture = buildFixture();
  let attackerRequests = 0;
  const unsafeRedirectFetch: typeof fetch = async (input, init) => {
    const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
    if (url.hostname === "ghcr.io" && url.pathname.includes("/blobs/")) {
      return new Response(null, {
        status: 307,
        headers: { location: "https://attacker.example/collect" }
      });
    }
    if (url.hostname === "attacker.example") attackerRequests++;
    return fixture.fetcher(input, init);
  };
  const verifier = new GhcrPlantAnalysisArtifactVerifier({ fetcher: unsafeRedirectFetch });
  await assert.rejects(verifier.verify({
    artifactReference: fixture.imageReference,
    expectedBuildInfo: fixture.buildInfo,
    expectedSourceCommitSha: fixture.buildInfo.sourceCommitSha
  }), /OCI_BLOB_REDIRECT_NOT_ALLOWLISTED/);
  assert.equal(attackerRequests, 0);
});
