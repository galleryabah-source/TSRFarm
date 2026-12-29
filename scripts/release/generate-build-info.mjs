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
const pkg = JSON.parse(packageBytes.toString("utf8"));
const lock = JSON.parse(lockBytes.toString("utf8"));
const contract = JSON.parse(contractBytes.toString("utf8"));
if (lock.lockfileVersion !== 3) throw new Error("API dependency lockfile must use npm lockfile v3.");
if (lock.name !== pkg.name || lock.version !== pkg.version) throw new Error("API lockfile root identity differs from package manifest.");
if (contract.engineVersion !== engineVersion) throw new Error("ENGINE_VERSION differs from runtime contract.");
if (contract.nodeVersion !== process.version) throw new Error("Node.js version differs from runtime contract.");
if (contract.entrypoint !== "apps/api/dist/server.js") throw new Error("Unexpected runtime entrypoint.");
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
  nodeVersion: process.version,
  npmVersion,
  entrypoint: contract.entrypoint
};
const output = resolve(root, "build-info.json");
await writeFile(output, `${JSON.stringify(buildInfo, null, 2)}\n`, { flag: "w", mode: 0o444 });
console.log(JSON.stringify({ output: "/app/build-info.json", ...buildInfo }));
