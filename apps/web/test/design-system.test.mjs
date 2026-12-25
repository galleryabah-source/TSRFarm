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


test("authenticated shell follows the approved light-sidebar dashboard structure", async () => {
  const [page, styles, farmManagement] = await Promise.all([
    readFile(join(appRoot, "page.tsx"), "utf8"),
    readFile(join(appRoot, "globals.css"), "utf8"),
    readFile(join(root, "..", "src", "components", "farm-management.tsx"), "utf8")
  ]);
  assert.match(page, /className="tsr-app-shell"/);
  assert.match(page, /className="tsr-sidebar"/);
  assert.match(page, /Dashboard Operasional Kebun/);
  assert.match(styles, /\.tsr-sidebar\s*\{[^}]*background:var\(--tsr-surface\)/s);
  assert.match(styles, /@media \(max-width:760px\)/);
  assert.match(styles, /\.tsr-content \.farm-card[^\{]*\{[^}]*background:var\(--tsr-surface\)/s);
  assert.match(styles, /\.tsr-content \.command-nav a:hover/);
  for (const anchor of [
    "command-overview", "farm-structure", "planting-cycles", "farm-operations",
    "plant-health", "cycle-performance", "plant-encyclopedia", "device-management"
  ]) {
    assert.ok(page.includes(`href: "#${anchor}"`), `sidebar navigation target missing: ${anchor}`);
    assert.ok(farmManagement.includes(`id="${anchor}"`), `sidebar target missing: ${anchor}`);
  }
});


test("GIS workspace uses tenant plot data and does not invent map coordinates", async () => {
  const [page, farmManagement, styles] = await Promise.all([
    readFile(join(appRoot, "page.tsx"), "utf8"),
    readFile(join(root, "..", "src", "components", "farm-management.tsx"), "utf8"),
    readFile(join(appRoot, "globals.css"), "utf8")
  ]);
  assert.match(page, /href: "#farm-gis-workspace", label: "Peta GIS"/);
  assert.match(farmManagement, /id="farm-gis-workspace"/);
  assert.match(farmManagement, /plots\.map\(plot/);
  assert.match(farmManagement, /latitude\?:number\|string\|null/);
  assert.match(farmManagement, /longitude\?:number\|string\|null/);
  assert.match(farmManagement, /Titik kebun tersedia/);
  assert.match(farmManagement, /plotBoundarySvgPath/);
  assert.match(farmManagement, /farm-gis-boundary-svg/);
  assert.match(farmManagement, /boundary\?:PlotBoundary\|null/);
  assert.match(farmManagement, /Visualisasi polygon menggunakan geometri yang tersimpan/);
  assert.match(farmManagement, /openstreetmap\.org/);
  assert.match(farmManagement, /Koordinat pusat kebun belum dicatat/);
  assert.match(styles, /\.farm-gis-plot-list/);
  assert.match(styles, /\.farm-gis-boundary-svg/);
});
