const SCHEDULED_JOB_NAMES = Object.freeze([
  "scheduledDataCollection",
  "scheduledUsDataCollection",
  "scheduledUsPriceCollection",
  "scheduledUsFundamentalCollection",
  "scheduledUsProfileCollection",
  "scheduledUsTechnicalCollection",
  "scheduledDowJonesConstituentSync",
  "scheduledKrIndustrySync",
  "scheduledKospi200UniverseRestore",
  "scheduledPointInTimeSnapshots",
  "scheduledKospi200DataBackfill",
  "scheduledOfficialLifecycleSync",
  "scheduledEconomicDashboardRefresh",
]);

const DEFAULT_COST_CONTROLS = Object.freeze({
  pauseAllScheduled: true,
  enabledJobs: [],
  reason: "Safe default: scheduled jobs require an explicit administrator allowlist.",
});

function normalizeCostControls(value = {}) {
  const allowed = new Set(SCHEDULED_JOB_NAMES);
  const enabledJobs = Array.isArray(value.enabledJobs)
    ? [...new Set(value.enabledJobs.filter((name) => allowed.has(name)))]
    : [];
  return {
    pauseAllScheduled: value.pauseAllScheduled !== false,
    enabledJobs,
    reason: String(value.reason || DEFAULT_COST_CONTROLS.reason).slice(0, 300),
  };
}

function scheduledJobDecision(jobName, controls, hardPause = false) {
  if (!SCHEDULED_JOB_NAMES.includes(jobName)) {
    return { allowed: false, reason: "unknown_job" };
  }
  if (hardPause) return { allowed: false, reason: "environment_kill_switch" };
  const normalized = normalizeCostControls(controls);
  if (normalized.pauseAllScheduled) {
    return { allowed: false, reason: "all_scheduled_jobs_paused" };
  }
  if (!normalized.enabledJobs.includes(jobName)) {
    return { allowed: false, reason: "job_not_allowlisted" };
  }
  return { allowed: true, reason: "allowlisted" };
}

module.exports = {
  DEFAULT_COST_CONTROLS,
  SCHEDULED_JOB_NAMES,
  normalizeCostControls,
  scheduledJobDecision,
};
