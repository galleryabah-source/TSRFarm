#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

const roots = [
  { dir: "apps/api", lock: "apps/api/package-lock.json" },
  { dir: "apps/sync-client", lock: "apps/sync-client/package-lock.json" }
];

function fail(message) {
  console.error(`LOCKFILE CHECK FAILED: ${message}`);
  process.exitCode = 1;
}

for (const root of roots) {
  const manifest = JSON.parse(await readFile(resolve(repositoryRoot, root.dir, "package.json"), "utf8"));
  let lock;
  try {
    lock = JSON.parse(await readFile(resolve(repositoryRoot, root.lock), "utf8"));
  } catch {
    fail(`${root.lock} is missing or invalid JSON; generate and commit it before CI can use npm ci.`);
    continue;
  }

  if (lock.lockfileVersion !== 3) fail(`${root.lock} must use lockfileVersion 3.`);
  if (lock.name !== manifest.name || lock.version !== manifest.version) {
    fail(`${root.lock} root identity does not match ${root.dir}/package.json.`);
  }

  const rootPackage = lock.packages?.[""];
  if (!rootPackage) {
    fail(`${root.lock} has no root package entry.`);
    continue;
  }

  for (const section of ["dependencies", "devDependencies", "optionalDependencies"]) {
    const declared = manifest[section] ?? {};
    const locked = rootPackage[section] ?? {};
    for (const [name, spec] of Object.entries(declared)) {
      if (locked[name] !== spec) fail(`${root.lock}: ${section} spec drift for ${name}; expected ${spec}, found ${locked[name] ?? "missing"}.`);
    }
    for (const name of Object.keys(locked)) {
      if (!(name in declared)) fail(`${root.lock}: undeclared root ${section} entry ${name}.`);
    }
  }

  for (const [path, entry] of Object.entries(lock.packages ?? {})) {
    if (!path || entry.link) continue;
    if (entry.resolved && !entry.resolved.startsWith("https://registry.npmjs.org/")) {
      fail(`${root.lock}: non-canonical package source for ${path}: ${entry.resolved}`);
    }
    if (entry.resolved && !entry.integrity) {
      fail(`${root.lock}: missing integrity digest for ${path}.`);
    }
  }
}

if (!process.exitCode) console.log("Deterministic npm lockfiles verified: API and offline-sync manifests, npm lockfile v3, canonical npm registry URLs and integrity digests.");
