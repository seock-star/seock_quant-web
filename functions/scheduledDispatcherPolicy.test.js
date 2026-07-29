const test = require("node:test");
const assert = require("node:assert/strict");
const {
  TASK_INTERVAL_MS,
  chooseScheduledTask,
} = require("./scheduledDispatcherPolicy");

test("dispatcher runs no task without an explicit allowlist", () => {
  assert.equal(chooseScheduledTask({ enabledJobs: [] }), null);
});

test("dispatcher chooses at most one due task by priority", () => {
  assert.equal(
    chooseScheduledTask({
      enabledJobs: ["scheduledDataCollection", "scheduledUsPriceCollection"],
      lastRunAt: {},
      now: Date.now(),
    }),
    "scheduledUsPriceCollection"
  );
});

test("dispatcher waits until the task interval has elapsed", () => {
  const now = Date.now();
  assert.equal(
    chooseScheduledTask({
      enabledJobs: ["scheduledDataCollection"],
      lastRunAt: { scheduledDataCollection: now - TASK_INTERVAL_MS.scheduledDataCollection + 1 },
      now,
    }),
    null
  );
});

test("US initial backfill is eligible every two hours but remains opt-in", () => {
  const now = Date.now();
  assert.equal(TASK_INTERVAL_MS.scheduledUsDataCollection, 2 * 60 * 60 * 1000);
  assert.equal(
    chooseScheduledTask({
      enabledJobs: ["scheduledKrIndustrySync"],
      lastRunAt: {},
      now,
    }),
    "scheduledKrIndustrySync"
  );
  assert.equal(
    chooseScheduledTask({
      enabledJobs: ["scheduledUsDataCollection"],
      lastRunAt: { scheduledUsDataCollection: now },
      now,
    }),
    null
  );
});
