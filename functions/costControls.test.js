const test = require("node:test");
const assert = require("node:assert/strict");
const {
  DEFAULT_COST_CONTROLS,
  normalizeCostControls,
  scheduledJobDecision,
} = require("./costControls");

test("scheduled jobs are paused when no administrator configuration exists", () => {
  assert.equal(
    scheduledJobDecision(
      "scheduledUsDataCollection",
      DEFAULT_COST_CONTROLS
    ).allowed,
    false
  );
});

test("a job runs only when the global pause is off and it is allowlisted", () => {
  const controls = {
    pauseAllScheduled: false,
    enabledJobs: ["scheduledUsPriceCollection"],
  };
  assert.equal(
    scheduledJobDecision("scheduledUsPriceCollection", controls).allowed,
    true
  );
  assert.equal(
    scheduledJobDecision("scheduledUsFundamentalCollection", controls).allowed,
    false
  );
});

test("the environment kill switch overrides an administrator allowlist", () => {
  assert.equal(
    scheduledJobDecision(
      "scheduledUsPriceCollection",
      {
        pauseAllScheduled: false,
        enabledJobs: ["scheduledUsPriceCollection"],
      },
      true
    ).reason,
    "environment_kill_switch"
  );
});

test("unknown job names are removed from stored controls", () => {
  assert.deepEqual(
    normalizeCostControls({
      pauseAllScheduled: false,
      enabledJobs: ["scheduledDataCollection", "notARealJob"],
    }).enabledJobs,
    ["scheduledDataCollection"]
  );
});
