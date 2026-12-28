import test from "node:test";
import assert from "node:assert/strict";
import { isValidMapCoordinate } from "../src/lib/farm-gis-geometry.mjs";

test("GIS accepts valid geographic coordinates including boundary values", () => {
  assert.equal(isValidMapCoordinate(-6.9, 107.6), true);
  assert.equal(isValidMapCoordinate(-90, -180), true);
  assert.equal(isValidMapCoordinate(90, 180), true);
});

test("GIS rejects missing, non-numeric and non-finite coordinates", () => {
  assert.equal(isValidMapCoordinate(null, 107.6), false);
  assert.equal(isValidMapCoordinate(-6.9, undefined), false);
  assert.equal(isValidMapCoordinate(" -6.9", 107.6), false);
  assert.equal(isValidMapCoordinate(Number.NaN, 107.6), false);
  assert.equal(isValidMapCoordinate(-6.9, Number.POSITIVE_INFINITY), false);
});

test("GIS rejects out-of-range latitude and longitude", () => {
  assert.equal(isValidMapCoordinate(-90.001, 107.6), false);
  assert.equal(isValidMapCoordinate(90.001, 107.6), false);
  assert.equal(isValidMapCoordinate(-6.9, -180.001), false);
  assert.equal(isValidMapCoordinate(-6.9, 180.001), false);
});
