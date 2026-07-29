const TASK_INTERVAL_MS = Object.freeze({
  scheduledDataCollection: 24 * 60 * 60 * 1000,
  scheduledUsDataCollection: 2 * 60 * 60 * 1000,
  scheduledUsPriceCollection: 60 * 60 * 1000,
  scheduledUsFundamentalCollection: 3 * 60 * 60 * 1000,
  scheduledUsProfileCollection: 24 * 60 * 60 * 1000,
  scheduledUsTechnicalCollection: 2 * 60 * 60 * 1000,
  scheduledDowJonesConstituentSync: 7 * 24 * 60 * 60 * 1000,
  scheduledKrIndustrySync: 24 * 60 * 60 * 1000,
  scheduledKospi200UniverseRestore: 7 * 24 * 60 * 60 * 1000,
  scheduledPointInTimeSnapshots: 7 * 24 * 60 * 60 * 1000,
  scheduledKospi200DataBackfill: 24 * 60 * 60 * 1000,
  scheduledOfficialLifecycleSync: 7 * 24 * 60 * 60 * 1000,
  scheduledEconomicDashboardRefresh: 12 * 60 * 60 * 1000,
});

const TASK_PRIORITY = Object.freeze([
  "scheduledUsPriceCollection",
  "scheduledEconomicDashboardRefresh",
  "scheduledDataCollection",
  "scheduledUsFundamentalCollection",
  "scheduledUsProfileCollection",
  "scheduledUsTechnicalCollection",
  "scheduledKrIndustrySync",
  "scheduledPointInTimeSnapshots",
  "scheduledDowJonesConstituentSync",
  "scheduledOfficialLifecycleSync",
  "scheduledKospi200UniverseRestore",
  "scheduledKospi200DataBackfill",
  "scheduledUsDataCollection",
]);

function chooseScheduledTask({ enabledJobs = [], lastRunAt = {}, now = Date.now() }) {
  const enabled = new Set(enabledJobs);
  for (const taskName of TASK_PRIORITY) {
    if (!enabled.has(taskName)) continue;
    const previous = Number(lastRunAt[taskName]) || 0;
    if (now - previous >= TASK_INTERVAL_MS[taskName]) return taskName;
  }
  return null;
}

module.exports = { TASK_INTERVAL_MS, TASK_PRIORITY, chooseScheduledTask };
