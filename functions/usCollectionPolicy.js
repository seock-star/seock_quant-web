const TASK_CONFIG = {
  price: { batchSize: 40, cadence: "weekly" },
  fundamentals: { batchSize: 25, cadence: "monthly" },
  profile: { batchSize: 60, cadence: "quarterly" },
  technical: { batchSize: 20, cadence: "weekly" },
};

const INITIAL_POLICY = Object.freeze({
  batchSize: 10,
  maxBatchSize: 40,
  dailyLimit: 100,
  maxDailyLimit: 200,
});

function isoWeekId(date) {
  const current = new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate())
  );
  const day = current.getUTCDay() || 7;
  current.setUTCDate(current.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(current.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((current - yearStart) / 86400000 + 1) / 7);
  return `${current.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}

function cycleIdForTask(task, date = new Date()) {
  if (task === "price" || task === "technical") return isoWeekId(date);
  if (task === "fundamentals") return date.toISOString().slice(0, 7);
  if (task === "profile") {
    return `${date.getUTCFullYear()}-Q${Math.floor(date.getUTCMonth() / 3) + 1}`;
  }
  throw new Error(`Unknown US collection task: ${task}`);
}

function estimatedCallsPerMonth(universeSize) {
  const count = Math.max(0, Number(universeSize) || 0);
  return {
    split: count * (4.35 + 1 + 1 / 3),
    previousDailyBundle: count * 3 * 30,
  };
}

module.exports = {
  TASK_CONFIG,
  INITIAL_POLICY,
  cycleIdForTask,
  estimatedCallsPerMonth,
};
