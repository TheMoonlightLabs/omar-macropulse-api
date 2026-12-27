import test from "node:test";
import assert from "node:assert/strict";
import worker, { parseLatestFredObservation, classifyYieldCurve, evaluateForecast } from "../worker.js";

test("GET /health returns 200 and sources", async () => {
  const res = await worker.fetch(new Request("https://example.com/health"));
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.ok, true);
  assert.equal(data.service, "macropulse");
  assert.deepEqual(data.sources, ["coinbase", "ecb_frankfurter_fx", "us_treasury_fiscaldata", "sec_edgar"]);
});

test("GET /openapi.json returns OpenAPI 3.1 spec", async () => {
  const res = await worker.fetch(new Request("https://example.com/openapi.json"));
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.openapi, "3.1.0");
  assert.ok(data.paths["/v1/forecast"]);
});

test("parseLatestFredObservation skips missing dots and parses latest value", () => {
  const csv = "observation_date,DGS10\n2026-01-01,4.10\n2026-01-02,4.25\n2026-01-03,.\n";
  const obs = parseLatestFredObservation(csv);
  assert.deepEqual(obs, { date: "2026-01-02", value: 4.25 });
});

test("classifyYieldCurve detects INVERTED, FLAT, NORMAL", () => {
  assert.equal(classifyYieldCurve(3.8, 4.1).regime, "INVERTED");
  assert.equal(classifyYieldCurve(4.1, 4.0).regime, "FLAT");
  assert.equal(classifyYieldCurve(4.6, 4.0).regime, "NORMAL");
});

test("GET /v1/sec rejects invalid CIK with 400", async () => {
  const res = await worker.fetch(new Request("https://example.com/v1/sec?cik=AAPL"));
  assert.equal(res.status, 400);
  const data = await res.json();
  assert.equal(data.ok, false);
});

test("POST /v1/forecast computes valid forecast with SHA-256 receipt", async () => {
  const res = await worker.fetch(
    new Request("https://example.com/v1/forecast", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        asset: "BTC-USD",
        spot_price: 49200,
        target_price: 50000,
        horizon_hours: 24,
        dgs10: 4.3,
        dgs2: 4.0,
        vix: 18,
      }),
    })
  );
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.ok, true);
  assert.equal(data.direction, "BULLISH");
  assert.equal(data.macro_regime.yield_curve, "NORMAL");
  assert.equal(data.receipt_sha256.length, 64);
});

test("POST /v1/forecast returns 400 on bad JSON and 413 on >100KB body", async () => {
  const badRes = await worker.fetch(
    new Request("https://example.com/v1/forecast", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{bad json",
    })
  );
  assert.equal(badRes.status, 400);

  const bigBody = "a".repeat(101 * 1024);
  const bigRes = await worker.fetch(
    new Request("https://example.com/v1/forecast", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: bigBody,
    })
  );
  assert.equal(bigRes.status, 413);
});
