"use strict";

function normalizeRequiredMarket(value) {
  const market = String(value || "").trim().toLowerCase();
  if (!["kr", "us"].includes(market)) {
    const error = new Error("시장 값은 kr 또는 us 중 하나여야 합니다.");
    error.code = "invalid-market";
    throw error;
  }
  return market;
}

module.exports = { normalizeRequiredMarket };
