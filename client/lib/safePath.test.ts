import assert from "node:assert/strict";
import { test } from "node:test";
import { safePath } from "./safePath";

void test("safePath keeps same-site paths and refuses ones that leave the site", () => {
  assert.equal(safePath("/roadmap?x=1", "/problems"), "/roadmap?x=1");
  for (const bad of ["//evil.example", "/\\evil.example", "https://evil.example", "/a\\b", "/\tx", "", null, undefined]) {
    assert.equal(safePath(bad, "/problems"), "/problems", String(bad));
  }
});
