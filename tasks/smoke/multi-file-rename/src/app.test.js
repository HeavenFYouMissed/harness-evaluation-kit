import assert from "node:assert/strict";
import test from "node:test";
import { greet } from "./names.js";
import { run } from "./app.js";

test("greet exists", () => {
  assert.equal(greet("Ada"), "Hello, Ada");
});

test("run uses greet", () => {
  assert.equal(run(), "Hello, world");
});
