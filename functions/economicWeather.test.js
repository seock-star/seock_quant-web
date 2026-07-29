"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { calculateEconomicWeather } = require("./economicWeather");

test("economic weather is deterministic for the same observations", () => {
  const input = {
    market: "us",
    values: { vix: 25, highYieldSpread: 5, yieldSpread: 0.2, nfci: -0.2 },
    dates: { vix: "2026-07-28" },
    asOf: "2026-07-29T00:00:00.000Z",
  };
  assert.deepEqual(calculateEconomicWeather(input), calculateEconomicWeather(input));
});

test("missing indicators are excluded and remaining weights are normalized", () => {
  const result = calculateEconomicWeather({
    market: "kr",
    values: { kospiTrendGap: -13, kospiVolatility20: null, usdKrwChange20: null },
    asOf: "2026-07-29T00:00:00.000Z",
  });
  assert.equal(result.score, 100);
  assert.equal(result.coveragePct, 45);
  assert.equal(result.indicators.length, 1);
  assert.equal(result.delayed, true);
});

test("weather delta compares against the prior cached score", () => {
  const result = calculateEconomicWeather({
    market: "us",
    values: { vix: 10, highYieldSpread: 2 },
    previousScore: 20,
  });
  assert.equal(result.score, 0);
  assert.equal(result.delta, -20);
  assert.equal(result.weather.label, "맑음");
});
