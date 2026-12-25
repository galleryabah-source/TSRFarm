import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = dirname(fileURLToPath(import.meta.url));
const appRoot = join(root, "..", "src", "app");

test("web application imports the canonical TSRFARM design tokens", async () => {
  const [globals, tokens, contract] = await Promise.all([
    readFile(join(appRoot, "globals.css"), "utf8"),
    readFile(join(appRoot, "design-tokens.css"), "utf8"),
    readFile(join(root, "..", "..", "..", "docs", "UI_UX_DESIGN_SYSTEM.md"), "utf8")
  ]);

  assert.match(globals, /^@import "\.\/design-tokens\.css";/);
  for (const token of [
    "--tsr-brand-800: #087c35",
    "--tsr-canvas: #f4f7f5",
    "--tsr-surface: #ffffff",
    "--tsr-line: #e1e8e3",
    "--tsr-radius-card: 16px",
    "--tsr-space-4: 16px"
  ]) {
    assert.ok(tokens.includes(token), `missing canonical token: ${token}`);
  }
  assert.match(tokens, /--green: var\(--tsr-brand-800\)/);
  assert.match(contract, /Authenticated dashboard composition/);
  assert.match(contract, /sidebar: \*\*light\*\*/);
  assert.match(contract, /Visual regression and change control/);
});
