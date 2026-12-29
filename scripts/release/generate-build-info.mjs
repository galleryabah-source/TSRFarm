#!/usr/bin/env node
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const root = process.cwd();
const required = ["SOURCE_COMMIT_SHA", "SOURCE_TREE_SHA", "ENGINE_VERSION"];
for (const key of required) {
  if (!process.env[key]) throw new Error(`Missing required build argument: ${key}`);
}
const commit = process.env.SOURCE_COMMIT_SHA;
const tree = process.env.SOURCE_TREE_SHA;
const engineVersion = process.env.ENGINE_VERSION;
if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error("SOURCE_COMMIT_SHA must be a full lowercase 40-character Git SHA.");
if (!/^[0-9a-f]{40}$/.test(tree)) throw new Error("SOURCE_TREE_SHA must be a full lowercase 40-character Git tree SHA.");
if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/.test(engineVersion)) throw new Error("ENGINE_VERSION is invalid.");
if (process.version !== "v22.24.0") throw new Error(`Expected Node.js v22.24.0; found ${process.version}.`);

const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const packageBytes = await readFile(resolve(root, "apps/api/package.json"));
const lockBytes = await readFile(resolve(root, "apps/api/package-lock.json"));
const contractBytes = await readFile(resolve(root, "release/plant-analysis-runtime-contract.json"));
const baseImageLockBytes = await readFile(resolve(root, "release/base-image-lock.json"));
const dockerfileBytes = await readFile(resolve(root, "apps/api/Dockerfile"));
const pkg = JSON.parse(packageBytes.toString("utf8"));
const lock = JSON.parse(lockBytes.toString("utf8"));
const contract = JSON.parse(contractBytes.toString("utf8"));
const baseImageLock = JSON.parse(baseImageLockBytes.toString("utf8"));
const baseImageReference = `${baseImageLock.reference}@${baseImageLock.indexDigest}`;
if (lock.lockfileVersion !== 3) throw new Error("API dependency lockfile must use npm lockfile v3.");
if (lock.name !== pkg.name || lock.version !== pkg.version) throw new Error("API lockfile root identity differs from package manifest.");
if (contract.engineVersion !== engineVersion) throw new Error("ENGINE_VERSION differs from runtime contract.");
if (contract.nodeVersion !== process.version) throw new Error("Node.js version differs from runtime contract.");
if (contract.entrypoint !== "apps/api/dist/server.js") throw new Error("Unexpected runtime entrypoint.");
if (contract.baseImageLockPath !== "release/base-image-lock.json") throw new Error("Unexpected base-image lock path.");
if (baseImageLock.schemaVersion !== "tsrfarm-base-image-lock-v1") throw new Error("Unsupported base-image lock schema.");
if (!/^sha256:[0-9a-f]{64}$/.test(baseImageLock.indexDigest)) throw new Error("Invalid base-image index digest.");
if (!/^sha256:[0-9a-f]{64}$/.test(baseImageLock.platformManifestDigest)) throw new Error("Invalid base-image platform manifest digest.");
if (baseImageLock.platform?.os !== "linux" || baseImageLock.platform?.architecture !== "amd64") throw new Error("Unsupported base-image platform.");
if (contract.baseImagePlatform !== "linux/amd64" || contract.baseImageIndexDigest !== baseImageLock.indexDigest) throw new Error("Base-image lock differs from runtime contract.");
const dockerfile = dockerfileBytes.toString("utf8");
const fromLines = dockerfile.split("\\n").filter(line => /^FROM\\s/.test(line.trim()));
if (fromLines.length !== 2 || fromLines.some(line => !line.includes(baseImageReference))) throw new Error("Both Docker stages must use the exact digest-pinned base image.");

const npmVersion = process.env.NPM_VERSION;
if (npmVersion !== contract.npmVersion) throw new Error("NPM_VERSION differs from runtime contract.");
const buildInfo = {
  schemaVersion: "tsrfarm-build-info-v1",
  engineVersion,
  sourceCommitSha: commit,
  sourceTreeSha: tree,
  apiPackageName: pkg.name,
  apiPackageVersion: pkg.version,
  dependencyLockSha256: digest(lockBytes),
  runtimeContractSha256: digest(contractBytes),
  baseImageLockSha256: digest(baseImageLockBytes),
  baseImageIndexDigest: baseImageLock.indexDigest,
  baseImagePlatform: `${baseImageLock.platform.os}/${baseImageLock.platform.architecture}`,
  baseImagePlatformManifestDigest: baseImageLock.platformManifestDigest,
  nodeVersion: process.version,
  npmVersion,
  entrypoint: contract.entrypoint
};
const output = resolve(root, "build-info.json");
await writeFile(output, `${JSON.stringify(buildInfo, null, 2)}\n`, { flag: "w", mode: 0o444 });
console.log(JSON.stringify({ output: "/app/build-info.json", ...buildInfo }));
