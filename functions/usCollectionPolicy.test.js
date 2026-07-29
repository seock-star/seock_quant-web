const assert = require("node:assert/strict");
const test = require("node:test");
const {
  TASK_CONFIG,
  INITIAL_POLICY,
  cycleIdForTask,
  estimatedCallsPerMonth,
} = require("./usCollectionPolicy");

test("US collection cycles split price, fundamentals and profile cadence", () => {
  const date = new Date("2026-07-29T00:00:00Z");
  assert.match(cycleIdForTask("price", date), /^2026-W\d{2}$/);
  assert.equal(cycleIdForTask("fundamentals", date), "2026-07");
  assert.equal(cycleIdForTask("profile", date), "2026-Q3");
  assert.deepEqual(
    Object.fromEntries(Object.entries(TASK_CONFIG).map(([key, value]) => [key, value.batchSize])),
    { price: 40, fundamentals: 25, profile: 60, technical: 20 }
  );
});

test("US initial backfill starts small and has a hard daily ceiling", () => {
  assert.equal(INITIAL_POLICY.batchSize, 10);
  assert.equal(INITIAL_POLICY.dailyLimit, 100);
  assert.ok(INITIAL_POLICY.batchSize <= INITIAL_POLICY.maxBatchSize);
  assert.ok(INITIAL_POLICY.dailyLimit <= INITIAL_POLICY.maxDailyLimit);
  assert.match(cycleIdForTask("technical", new Date("2026-07-29T00:00:00Z")), /^2026-W/);
});

test("split cadence uses fewer calls than the previous daily bundle", () => {
  const estimate = estimatedCallsPerMonth(5000);
  assert.ok(estimate.split < estimate.previousDailyBundle);
  assert.ok(estimate.split / estimate.previousDailyBundle < 0.1);
});
