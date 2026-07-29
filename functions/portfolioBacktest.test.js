"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  runPortfolioBacktest,
  runRobustnessAnalysis,
  scoreUniverse,
} = require("./portfolioBacktest");

function prices(multiplier, drift, days = 520) {
  const rows = [];
  const start = new Date("2022-01-03T00:00:00Z");
  let close = 100 * multiplier;
  for (let index = 0; index < days; index += 1) {
    const date = new Date(start);
    date.setUTCDate(date.getUTCDate() + index);
    if (date.getUTCDay() === 0 || date.getUTCDay() === 6) continue;
    close *= 1 + drift + ((index % 9) - 4) * 0.0002;
    rows.push({ date: date.toISOString().slice(0, 10), close });
  }
  return rows;
}

function asset(ticker, per, roe, drift) {
  return {
    ticker,
    name: ticker,
    prices: prices(1, drift),
    snapshots: [
      {
        availableFrom: "2022-01-01",
        metrics: {
          per,
          pbr: per / 10,
          pfcf: per + 2,
          roe,
          roic: roe - 2,
          opMargin: roe / 2,
          debtRatio: 1 / roe,
        },
      },
    ],
  };
}

const assets = [
  asset("A", 5, 25, 0.001),
  asset("B", 8, 20, 0.0007),
  asset("C", 20, 8, -0.0002),
];
const benchmark = { ticker: "BM", prices: prices(1, 0.0003) };
const config = {
  startDate: "2022-02-01",
  endDate: "2023-05-31",
  initialCapital: 10000000,
  strategy: "value_quality",
  topN: 2,
  rebalanceFrequency: "quarterly",
  commissionPct: 0.02,
  slippagePct: 0.08,
  factorWeights: {},
};

test("value-quality ranking prefers cheap, profitable companies", () => {
  const ranked = scoreUniverse(assets, "2023-01-01", "value_quality");
  assert.deepEqual(
    ranked.map((row) => row.ticker),
    ["A", "B", "C"]
  );
});

test("portfolio engine is deterministic and uses point-in-time snapshots", () => {
  const first = runPortfolioBacktest({ assets, benchmark, config });
  const second = runPortfolioBacktest({ assets, benchmark, config });
  assert.deepEqual(first, second);
  assert.ok(first.rebalances.length >= 4);
  assert.deepEqual(
    first.rebalances[0].selected.map((row) => row.ticker),
    ["A", "B"]
  );
  assert.ok(first.metrics.totalCosts > 0);
});

test("snapshot published after a rebalance is not visible before that date", () => {
  const futureOnly = assets.map((item) => ({
    ...item,
    snapshots: item.snapshots.map((snapshot) => ({
      ...snapshot,
      availableFrom: "2024-01-01",
    })),
  }));
  assert.throws(
    () => runPortfolioBacktest({ assets: futureOnly, benchmark, config }),
    /공시 스냅샷 종목이 부족/
  );
});

test("missing factors are not converted to zero-valued ranks", () => {
  const withoutRoic = assets.map((item) => ({
    ...item,
    snapshots: item.snapshots.map((snapshot) => ({
      ...snapshot,
      metrics: { ...snapshot.metrics, roic: null },
    })),
  }));
  const ranked = scoreUniverse(withoutRoic, "2023-01-01", "quality");
  ranked.forEach((item) => assert.equal(item.factorScores.roic, null));
});

test("point-in-time universe excludes a stock outside its observed membership range", () => {
  const ranged = assets.map((item) => ({
    ...item,
    membershipRanges:
      item.ticker === "A"
        ? [{ start: "2022-01-01", end: "2022-12-31" }]
        : [{ start: "2022-01-01", end: "2024-12-31" }],
  }));
  const ranked = scoreUniverse(ranged, "2023-01-02", "value_quality");
  assert.equal(ranked.some((item) => item.ticker === "A"), false);
  assert.deepEqual(ranked.map((item) => item.ticker), ["B", "C"]);
});

test("robustness analysis separates periods and runs sensitivity scenarios", () => {
  const analysis = runRobustnessAnalysis({
    assets,
    benchmark,
    config,
    analysis: {
      splitDate: "2022-10-31",
      topNs: [2, 3],
      frequencies: ["quarterly", "annual"],
      costMultipliers: [1, 2],
    },
  });
  assert.equal(analysis.inSample.period.endDate, "2022-10-31");
  assert.equal(analysis.outOfSample.period.startDate, "2022-11-01");
  assert.equal(analysis.sensitivity.scenarios.length, 8);
  assert.ok(Array.isArray(analysis.rollingReturns));
  assert.equal(analysis.strategyComparison.length, 5);
  assert.ok(analysis.multipleStartAnalysis.length > 0);
});
