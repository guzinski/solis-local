import test from "node:test";
import assert from "node:assert/strict";
import { combineCurves } from "../public/series.js";

test("combined power interpolates between samples and never invents a missing inverter", () => {
  const first = [[0, 1000], [10, 1100], [15, 1200], [23, 900], [60, 500]];
  const second = [[5, 100], [15, 200], [20, 300]];
  assert.deepEqual(combineCurves(first, second, 10), [
    [0, 1100, 1000, 100], [10, 1250, 1100, 150], [15, 1400, 1200, 200],
    [23, 1200, 900, 300], [60, 500, 500, null],
  ]);
  assert.deepEqual(combineCurves([[0, 1000]], [], 10), [[0, 1000, 1000, null]]);
});
