import assert from "node:assert/strict";
import test from "node:test";
import { patternLayout } from "../web/classic/core/pattern.js";

test("eight channels fit the original compact layout rather than forcing a wide strip", () => {
  const layout = patternLayout(8, 457);
  assert.equal(layout.chans, 8);
  assert(layout.step * 8 <= 400);
});

test("sixteen-channel scrolling preserves the eight-column viewport density", () => {
  const layout = patternLayout(16, 457);
  assert.equal(layout.chans, 8);
  assert.equal(layout.step, 50);
  assert.equal(Math.floor(400 / layout.step), 8);
});

test("wide viewports fit all sixteen channels and narrow viewports remain scrollable", () => {
  assert.equal(patternLayout(16, 1000).chans, 16);
  const mobile = patternLayout(16, 390);
  assert.equal(mobile.chans, 6);
  assert(mobile.step * 6 <= 333);
});
