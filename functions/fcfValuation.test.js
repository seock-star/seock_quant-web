const assert = require("node:assert/strict");
const test = require("node:test");
const {
  buildFcfValuation,
  calculateEnterpriseFcffValuation,
  calculateFcfValuation,
  calculateGrowthProfile,
  calculateWacc,
} = require("./fcfValuation");

test("FCF valuation is deterministic and ordered by scenario", () => {
  const input = {
    currentPrice: 100,
    fcfPerShare: 8,
    currency: "USD",
    source: "FINNHUB",
  };
  const first = calculateFcfValuation(input);
  const second = calculateFcfValuation(input);
  assert.deepEqual(first, second);
  assert.equal(first.available, true);
  assert.deepEqual(
    first.scenarios.map((scenario) => scenario.id),
    ["conservative", "base", "optimistic"]
  );
  assert.ok(first.scenarios[0].fairValue < first.scenarios[1].fairValue);
  assert.ok(first.scenarios[1].fairValue < first.scenarios[2].fairValue);
});

test("reported FCF takes precedence over P/FCF-implied FCF", () => {
  const result = buildFcfValuation({
    currentPrice: 50,
    pfcf: 20,
    rawFreeCashFlow: 1_000,
    absoluteMarketCap: 10_000,
    currency: "USD",
    source: "DART",
  });
  assert.equal(result.available, true);
  assert.equal(result.fcfPerShare, 5);
  assert.match(result.sourceBasis, /reported FCF/);
});

test("missing or non-positive cash flow returns an honest unavailable result", () => {
  const missing = buildFcfValuation({
    currentPrice: 100,
    pfcf: null,
    rawFreeCashFlow: -10,
    absoluteMarketCap: 1_000,
  });
  assert.equal(missing.available, false);
  assert.match(missing.reason, /잉여현금흐름/);
});

test("five-year FCFF history produces stability-adjusted growth", () => {
  const profile = calculateGrowthProfile([
    { year: 2020, fcff: 100 },
    { year: 2021, fcff: 108 },
    { year: 2022, fcff: 115 },
    { year: 2023, fcff: 121 },
    { year: 2024, fcff: 128 },
  ]);
  assert.equal(profile.years, 5);
  assert.ok(profile.stabilityScore > 90);
  assert.ok(profile.baseGrowth > 0.05 && profile.baseGrowth < 0.08);
});

test("unstable FCFF history caps base growth at three percent", () => {
  const profile = calculateGrowthProfile([
    { year: 2020, fcff: 100 },
    { year: 2021, fcff: 180 },
    { year: 2022, fcff: -20 },
    { year: 2023, fcff: 80 },
    { year: 2024, fcff: 240 },
  ]);
  assert.equal(profile.stabilityScore, 0);
  assert.ok(profile.baseGrowth <= 0.03);
});

test("WACC uses market-value weights and after-tax debt cost", () => {
  const result = calculateWacc({
    marketCap: 800,
    totalDebt: 200,
    beta: 1,
    riskFreeRate: 0.04,
    equityRiskPremium: 0.05,
    interestExpense: 10,
    taxRate: 0.2,
  });
  assert.equal(result.equityWeight, 0.8);
  assert.equal(result.debtWeight, 0.2);
  assert.equal(result.costOfEquity, 0.09);
  assert.equal(result.preTaxCostOfDebt, 0.05);
  assert.equal(result.wacc, 0.08);
});

test("enterprise FCFF subtracts debt, adds cash and returns three scenarios", () => {
  const result = calculateEnterpriseFcffValuation({
    history: [
      { year: 2020, fcff: 90, formula: "test" },
      { year: 2021, fcff: 95, formula: "test" },
      { year: 2022, fcff: 100, formula: "test" },
      { year: 2023, fcff: 105, formula: "test" },
      { year: 2024, fcff: 110, formula: "test" },
    ],
    currentPrice: 10,
    marketCap: 1000,
    cash: 100,
    totalDebt: 200,
    sharesOutstanding: 100,
    beta: 1,
    riskFreeRate: 0.04,
    equityRiskPremium: 0.05,
    taxRate: 0.2,
    currency: "USD",
    source: "TEST",
  });
  assert.equal(result.available, true);
  assert.equal(result.modelLevel, "fcff");
  assert.equal(result.scenarios.length, 3);
  assert.equal(result.capitalAdjustment.formula.includes("cash"), true);
  assert.ok(
    result.scenarios[0].fairValue < result.scenarios[1].fairValue &&
      result.scenarios[1].fairValue < result.scenarios[2].fairValue
  );
});
