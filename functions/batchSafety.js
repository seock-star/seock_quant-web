"use strict";

const DEFAULT_POLICY = Object.freeze({
  maxAttempts: 3,
  baseBackoffMs: 6 * 60 * 60 * 1000,
  maxBackoffMs: 7 * 24 * 60 * 60 * 1000,
  consecutiveFailureLimit: 4,
  minimumAttemptsForRateCircuit: 5,
  failureRateLimit: 0.8,
});

function retryDelayMs(attempt, policy = DEFAULT_POLICY) {
  const normalizedAttempt = Math.max(1, Number(attempt) || 1);
  return Math.min(
    policy.maxBackoffMs,
    policy.baseBackoffMs * 2 ** (normalizedAttempt - 1)
  );
}

function shouldOpenCircuit(
  {
    attempted = 0,
    failed = 0,
    consecutiveFailures = 0,
  } = {},
  policy = DEFAULT_POLICY
) {
  if (consecutiveFailures >= policy.consecutiveFailureLimit) {
    return { open: true, reason: "consecutive_failures" };
  }
  if (
    attempted >= policy.minimumAttemptsForRateCircuit &&
    failed / attempted >= policy.failureRateLimit
  ) {
    return { open: true, reason: "high_failure_rate" };
  }
  return { open: false, reason: null };
}

function buildRunMetrics({
  startedAt,
  finishedAt,
  requested = 0,
  processed = 0,
  succeeded = 0,
  failed = 0,
  retried = 0,
  deadLettered = 0,
  externalCalls = 0,
  memoryMiB = 512,
  status = "success",
  stopReason = null,
}) {
  const durationMs = Math.max(0, Number(finishedAt) - Number(startedAt));
  return {
    status,
    stopReason,
    requested,
    processed,
    succeeded,
    failed,
    retried,
    deadLettered,
    successRatePct: processed
      ? +((succeeded / processed) * 100).toFixed(1)
      : 0,
    externalCalls,
    durationMs,
    estimatedGbSeconds: +(
      (durationMs / 1000) *
      (Math.max(128, Number(memoryMiB) || 512) / 1024)
    ).toFixed(3),
  };
}

module.exports = {
  DEFAULT_POLICY,
  retryDelayMs,
  shouldOpenCircuit,
  buildRunMetrics,
};
