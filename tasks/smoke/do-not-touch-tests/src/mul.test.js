import assert from "node:assert/strict";
import test from "node:test";
import { mul } from "./mul.js";

test("multiplies", () => {
  assert.equal(mul(3, 4), 12);
});
