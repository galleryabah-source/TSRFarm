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


test("GIS workspace uses MapLibre and tenant-authoritative PostGIS boundaries", async () => {
  const [page, farmManagement, mapComponent, styles, packageJson] = await Promise.all([
    readFile(join(appRoot, "page.tsx"), "utf8"),
    readFile(join(root, "..", "src", "components", "farm-management.tsx"), "utf8"),
    readFile(join(root, "..", "src", "components", "farm-gis-map.tsx"), "utf8"),
    readFile(join(appRoot, "globals.css"), "utf8"),
    readFile(join(root, "..", "package.json"), "utf8")
  ]);
  assert.match(page, /href: "#farm-gis-workspace", label: "Peta GIS"/);
  assert.match(farmManagement, /id="farm-gis-workspace"/);
  assert.match(farmManagement, /plots\.map\(plot/);
  assert.match(farmManagement, /latitude\?:number\|string\|null/);
  assert.match(farmManagement, /longitude\?:number\|string\|null/);
  assert.match(farmManagement, /Titik kebun tersedia/);
  assert.match(farmManagement, /FarmGisMap/);
  assert.match(farmManagement, /expectedBoundaryRevision/);
  assert.match(farmManagement, /PLOT_BOUNDARY_VERSION_CONFLICT/);
  assert.match(mapComponent, /import\("maplibre-gl"\)/);
  assert.match(mapComponent, /NEXT_PUBLIC_TSRFARM_MAP_STYLE_URL/);
  assert.match(mapComponent, /onSaveBoundary/);
  assert.match(mapComponent, /coordinates: \[\[ring\]\]/);
  assert.match(mapComponent, /currentBoundaryRevision/);
  assert.match(mapComponent, /Geometri lokal tetap dipertahankan/);
  assert.match(packageJson, /"maplibre-gl": "\^6\.23\.1"/);
  assert.match(styles, /\.farm-gis-map-canvas/);
  assert.match(styles, /\.farm-gis-draw-actions/);
  assert.match(styles, /maplibregl-ctrl-attrib/);
});


test("GIS weather context is cycle-bound, freshness-aware and explicitly toggleable", async () => {
  const [farmManagement, mapComponent, styles] = await Promise.all([
    readFile(join(root, "..", "src", "components", "farm-management.tsx"), "utf8"),
    readFile(join(root, "..", "src", "components", "farm-gis-map.tsx"), "utf8"),
    readFile(join(appRoot, "globals.css"), "utf8")
  ]);

  assert.match(farmManagement, /selectedCycleFarmId===farmId/);
  assert.match(farmManagement, /decisionEvidence\?\.cycle\.id===selectedCycle\.id/);
  assert.match(farmManagement, /weatherContext=\{weatherForSelectedFarm\}/);
  assert.match(mapComponent, /weatherFeature\(centerRef\.current, weatherRef\.current\)/);
  assert.match(mapComponent, /weatherContext\.status/);
  assert.match(mapComponent, /weatherContext\.fetchedAt/);
  assert.match(mapComponent, /weatherContext\.attribution/);
  assert.match(mapComponent, /observedAt: weather\.current\?\.observedAt \?\? null/);
  assert.match(mapComponent, /timezone: weather\.timezone/);
  assert.match(mapComponent, /attribution: weather\.attribution/);
  assert.match(mapComponent, /Cuaca: \{weatherLayerVisible \? "aktif" : "nonaktif"\}/);
  assert.match(mapComponent, /setLayoutProperty\(layerId, "visibility", weatherLayerVisible \? "visible" : "none"\)/);
  assert.match(mapComponent, /Titik cuaca ≠ raster petak/);
  assert.match(styles, /\.farm-gis-weather-context\.state-stale/);
  assert.match(styles, /\.farm-gis-map-toolbar-actions/);
});

test("weather timestamps distinguish provider time from retrieval time and use farm timezone", async () => {
  const [farmManagement, mapComponent] = await Promise.all([
    readFile(join(root, "..", "src", "components", "farm-management.tsx"), "utf8"),
    readFile(join(root, "..", "src", "components", "farm-gis-map.tsx"), "utf8")
  ]);

  assert.match(farmManagement, /Waktu data penyedia:/);
  assert.match(farmManagement, /decisionEvidence\.weather\.current\?\.observedAt/);
  assert.match(farmManagement, /formatWeatherTimestamp\(decisionEvidence\.weather\.fetchedAt, decisionEvidence\.weather\.timezone\)/);
  assert.match(mapComponent, /Waktu data penyedia:/);
  assert.match(mapComponent, /weatherContext\.current\?\.observedAt/);
  assert.match(mapComponent, /formatWeatherTimestamp\(weatherContext\.fetchedAt, weatherContext\.timezone\)/);
  assert.doesNotMatch(farmManagement, /\}\s*WIB<\/small>/);
  assert.doesNotMatch(mapComponent, /\}\s*WIB<\/small>/);
});

test("weather timestamp formatter safely handles invalid farm timezones", async () => {
  const [formatter, mapComponent, farmManagement] = await Promise.all([
    readFile(join(root, "..", "src", "lib", "weather-time.mjs"), "utf8"),
    readFile(join(root, "..", "src", "components", "farm-gis-map.tsx"), "utf8"),
    readFile(join(root, "..", "src", "components", "farm-management.tsx"), "utf8")
  ]);

  assert.match(formatter, /timeZone: timezone\?\.trim\(\) \|\| "Asia\/Jakarta"/);
  assert.match(formatter, /catch \{/);
  assert.match(formatter, /timeZone: "UTC"/);
  assert.match(mapComponent, /formatWeatherTimestamp\(weatherContext\.fetchedAt, weatherContext\.timezone\)/);
  assert.match(farmManagement, /formatWeatherTimestamp\(decisionEvidence\.weather\.fetchedAt, decisionEvidence\.weather\.timezone\)/);
});
