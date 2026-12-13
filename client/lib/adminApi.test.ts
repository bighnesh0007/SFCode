import assert from "node:assert/strict";
import { test } from "node:test";
import { savePoints, type PointsSettings } from "./adminApi";

void test("savePoints sends only the editable fields, even after a save returned more", async () => {
  const sent: unknown[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = ((_url: string, init?: RequestInit) => {
    sent.push(JSON.parse(typeof init?.body === "string" ? init.body : "null"));
    return Promise.resolve(new Response(JSON.stringify({ success: true, data: {} }), { status: 200 }));
  }) as typeof fetch;
  try {
    const matrix = { lwc: { Easy: 1, Medium: 2, Hard: 3 } } as unknown as PointsSettings["matrix"];
    // What an older server returned from a save, kept in page state.
    const state = { matrix, coinsPerPoint: 3, cutover: "2026-01-01T00:00:00Z", earlier: [] } as PointsSettings;
    await savePoints("t", state);
    assert.deepEqual(sent[0], { matrix, coinsPerPoint: 3 });
  } finally {
    globalThis.fetch = realFetch;
  }
});
