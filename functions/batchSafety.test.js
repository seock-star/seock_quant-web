"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  DEFAULT_POLICY,
  retryDelayMs,
  shouldOpenCircuit,
  buildRunMetrics,
} = require("./batchSafety");

test("retry backoff grows exponentially and is capped", () => {
  assert.equal(retryDelayMs(1), DEFAULT_POLICY.baseBackoffMs);
  assert.equal(retryDelayMs(2), DEFAULT_POLICY.baseBackoffMs * 2);
  assert.equal(retryDelayMs(99), DEFAULT_POLICY.maxBackoffMs);
});

test("circuit opens after consecutive failures", () => {
  assert.deepEqual(
    shouldOpenCircuit({ attempted: 4, failed: 4, consecutiveFailures: 4 }),
    { open: true, reason: "consecutive_failures" }
  );
});

test("circuit stays closed for a small or healthy sample", () => {
  assert.equal(
    shouldOpenCircuit({ attempted: 3, failed: 3, consecutiveFailures: 3 }).open,
    false
  );
  assert.equal(
    shouldOpenCircuit({ attempted: 10, failed: 2, consecutiveFailures: 1 }).open,
    false
  );
});

test("run metrics expose success rate and compute usage signal", () => {
  assert.deepEqual(
    buildRunMetrics({
      startedAt: 1000,
      finishedAt: 5000,
      requested: 5,
      processed: 5,
      succeeded: 4,
      failed: 1,
      externalCalls: 5,
      memoryMiB: 512,
    }),
    {
      status: "success",
      stopReason: null,
      requested: 5,
      processed: 5,
      succeeded: 4,
      failed: 1,
      retried: 0,
      deadLettered: 0,
      successRatePct: 80,
      externalCalls: 5,
      durationMs: 4000,
      estimatedGbSeconds: 2,
    }
  );
});
