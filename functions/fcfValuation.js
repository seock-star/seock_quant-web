const DEFAULT_FCF_SCENARIOS = Object.freeze([
  Object.freeze({
    id: "conservative",
    label: "보수적",
    growthRate: -0.02,
    discountRate: 0.12,
    terminalGrowthRate: 0,
  }),
  Object.freeze({
    id: "base",
    label: "기준",
    growthRate: 0.03,
    discountRate: 0.1,
    terminalGrowthRate: 0.02,
  }),
  Object.freeze({
    id: "optimistic",
    label: "낙관적",
    growthRate: 0.07,
    discountRate: 0.09,
    terminalGrowthRate: 0.03,
  }),
]);

function finitePositive(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : null;
}

function round(value, digits = 2) {
  return +Number(value).toFixed(digits);
}

function clamp(value, minimum, maximum) {
  return Math.min(maximum, Math.max(minimum, value));
}

function median(values) {
  const sorted = values
    .filter(Number.isFinite)
    .sort((left, right) => left - right);
  if (!sorted.length) return null;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? sorted[middle]
    : (sorted[middle - 1] + sorted[middle]) / 2;
}

function calculateScenarioFairValue(fcfPerShare, scenario, projectionYears = 5) {
  const growthRate = Number(scenario.growthRate);
  const discountRate = Number(scenario.discountRate);
  const terminalGrowthRate = Number(scenario.terminalGrowthRate);
  if (
    !Number.isFinite(growthRate) ||
    !Number.isFinite(discountRate) ||
    !Number.isFinite(terminalGrowthRate) ||
    discountRate <= terminalGrowthRate
  ) {
    throw new Error("할인율은 영구성장률보다 높아야 합니다.");
  }

  let projectedFcf = fcfPerShare;
  let forecastPresentValue = 0;
  for (let year = 1; year <= projectionYears; year += 1) {
    projectedFcf *= 1 + growthRate;
    forecastPresentValue += projectedFcf / ((1 + discountRate) ** year);
  }
  const terminalValue =
    (projectedFcf * (1 + terminalGrowthRate)) /
    (discountRate - terminalGrowthRate);
  const terminalPresentValue =
    terminalValue / ((1 + discountRate) ** projectionYears);
  return forecastPresentValue + terminalPresentValue;
}

function calculateFcfValuation({
  currentPrice,
  fcfPerShare,
  currency = "KRW",
  source,
  sourceBasis,
  asOf = null,
  projectionYears = 5,
  scenarios = DEFAULT_FCF_SCENARIOS,
}) {
  const price = finitePositive(currentPrice);
  const normalizedFcfPerShare = finitePositive(fcfPerShare);
  if (!price) {
    return {
      available: false,
      reason: "현재 주가가 없어 적정가치를 계산할 수 없습니다.",
    };
  }
  if (!normalizedFcfPerShare) {
    return {
      available: false,
      reason: "양(+)의 잉여현금흐름 또는 P/FCF 데이터가 없어 적정가치를 계산하지 않았습니다.",
    };
  }

  return {
    available: true,
    model: "5-year per-share FCF discounted cash flow",
    currency,
    currentPrice: round(price),
    fcfPerShare: round(normalizedFcfPerShare, currency === "KRW" ? 0 : 4),
    projectionYears,
    source: source || "UNKNOWN",
    sourceBasis: sourceBasis || "reported-or-implied-fcf",
    asOf,
    caveat:
      "주당 FCF를 주주에게 귀속되는 현금흐름의 근사치로 사용한 교육용 평가입니다. 부채·현금과 자본구조를 별도로 추정하는 기업가치 DCF와 다를 수 있습니다.",
    scenarios: scenarios.map((scenario) => {
      const fairValue = calculateScenarioFairValue(
        normalizedFcfPerShare,
        scenario,
        projectionYears
      );
      return {
        ...scenario,
        fairValue: round(fairValue, currency === "KRW" ? 0 : 2),
        upsidePct: round(((fairValue / price) - 1) * 100, 1),
      };
    }),
  };
}

function buildFcfValuation({
  currentPrice,
  pfcf,
  rawFreeCashFlow,
  absoluteMarketCap,
  currency,
  source,
  sourceBasis,
  asOf,
}) {
  const price = finitePositive(currentPrice);
  const marketCap = finitePositive(absoluteMarketCap);
  const rawFcf = finitePositive(rawFreeCashFlow);
  const multiple = finitePositive(pfcf);
  let fcfPerShare = null;
  let basis = sourceBasis;

  if (price && marketCap && rawFcf) {
    const impliedShares = marketCap / price;
    fcfPerShare = impliedShares > 0 ? rawFcf / impliedShares : null;
    basis = basis || "reported FCF ÷ market-cap-implied shares";
  } else if (price && multiple) {
    fcfPerShare = price / multiple;
    basis = basis || "current price ÷ P/FCF";
  }

  return calculateFcfValuation({
    currentPrice: price,
    fcfPerShare,
    currency,
    source,
    sourceBasis: basis,
    asOf,
  });
}

function calculateGrowthProfile(history) {
  const rows = [...(history || [])]
    .filter((row) => Number.isFinite(Number(row.fcff)))
    .sort((left, right) => Number(left.year) - Number(right.year))
    .slice(-5);
  const growthRates = [];
  for (let index = 1; index < rows.length; index += 1) {
    const previous = Number(rows[index - 1].fcff);
    const current = Number(rows[index].fcff);
    if (previous > 0 && current > 0) {
      growthRates.push(clamp((current / previous) - 1, -0.75, 0.75));
    }
  }
  const first = Number(rows[0]?.fcff);
  const latest = Number(rows.at(-1)?.fcff);
  const yearSpan = Number(rows.at(-1)?.year) - Number(rows[0]?.year);
  const cagr =
    first > 0 && latest > 0 && yearSpan > 0
      ? (latest / first) ** (1 / yearSpan) - 1
      : null;
  const medianGrowth = median(growthRates);
  const center = medianGrowth ?? cagr ?? 0;
  const deviation = growthRates.length
    ? Math.sqrt(
        growthRates.reduce(
          (sum, value) => sum + ((value - center) ** 2),
          0
        ) / growthRates.length
      )
    : 0.5;
  const positiveYearRatio = rows.length
    ? rows.filter((row) => Number(row.fcff) > 0).length / rows.length
    : 0;
  const dispersionScore = clamp(1 - deviation / 0.5, 0, 1);
  const magnitudeScore = clamp(
    1 - Math.max(0, Math.abs(center) - 0.15) / 0.6,
    0,
    1
  );
  const stabilityScore = round(
    dispersionScore * positiveYearRatio * magnitudeScore * 100,
    0
  );
  const rawGrowth =
    cagr != null && medianGrowth != null
      ? cagr * 0.5 + medianGrowth * 0.5
      : cagr ?? medianGrowth ?? 0;
  const stabilityAdjustedGrowth =
    rawGrowth * (0.25 + (stabilityScore / 100) * 0.75);
  const positiveGrowthCap = 0.03 + (stabilityScore / 100) * 0.07;
  return {
    years: rows.length,
    positiveYears: rows.filter((row) => Number(row.fcff) > 0).length,
    cagr: cagr == null ? null : round(cagr, 4),
    medianGrowth: medianGrowth == null ? null : round(medianGrowth, 4),
    stabilityScore,
    baseGrowth: round(
      clamp(stabilityAdjustedGrowth, -0.03, positiveGrowthCap),
      4
    ),
  };
}

function calculateWacc({
  marketCap,
  totalDebt = 0,
  beta,
  riskFreeRate,
  equityRiskPremium,
  interestExpense,
  taxRate,
}) {
  const equityValue = finitePositive(marketCap);
  if (!equityValue) return null;
  const debtValue = Math.max(0, Number(totalDebt) || 0);
  const riskFree = clamp(Number(riskFreeRate) || 0.04, 0, 0.12);
  const premium = clamp(Number(equityRiskPremium) || 0.055, 0.03, 0.12);
  const normalizedBeta = clamp(Number(beta) || 1, 0.5, 2);
  const normalizedTaxRate = clamp(Number(taxRate) || 0.24, 0, 0.4);
  const observedDebtCost =
    debtValue > 0 && Number(interestExpense) > 0
      ? Math.abs(Number(interestExpense)) / debtValue
      : null;
  const preTaxCostOfDebt = clamp(
    observedDebtCost || riskFree + 0.02,
    0.02,
    0.15
  );
  const costOfEquity = riskFree + normalizedBeta * premium;
  const totalCapital = equityValue + debtValue;
  const equityWeight = equityValue / totalCapital;
  const debtWeight = debtValue / totalCapital;
  const wacc =
    costOfEquity * equityWeight +
    preTaxCostOfDebt * (1 - normalizedTaxRate) * debtWeight;
  return {
    wacc: round(clamp(wacc, 0.06, 0.18), 4),
    riskFreeRate: round(riskFree, 4),
    equityRiskPremium: round(premium, 4),
    beta: round(normalizedBeta, 2),
    costOfEquity: round(costOfEquity, 4),
    preTaxCostOfDebt: round(preTaxCostOfDebt, 4),
    taxRate: round(normalizedTaxRate, 4),
    equityWeight: round(equityWeight, 4),
    debtWeight: round(debtWeight, 4),
    debtCostBasis: observedDebtCost
      ? "reported interest expense ÷ debt"
      : "risk-free rate + 2% fallback spread",
  };
}

function calculateEnterpriseFcffScenario({
  baseFcff,
  growthRate,
  wacc,
  terminalGrowthRate,
  projectionYears,
  cash,
  totalDebt,
  sharesOutstanding,
}) {
  if (wacc <= terminalGrowthRate) {
    throw new Error("WACC는 영구성장률보다 높아야 합니다.");
  }
  let projectedFcff = baseFcff;
  let enterpriseValue = 0;
  for (let year = 1; year <= projectionYears; year += 1) {
    projectedFcff *= 1 + growthRate;
    enterpriseValue += projectedFcff / ((1 + wacc) ** year);
  }
  const terminalValue =
    (projectedFcff * (1 + terminalGrowthRate)) /
    (wacc - terminalGrowthRate);
  enterpriseValue += terminalValue / ((1 + wacc) ** projectionYears);
  const equityValue = enterpriseValue + cash - totalDebt;
  return {
    enterpriseValue,
    equityValue,
    fairValue: Math.max(0, equityValue / sharesOutstanding),
  };
}

function calculateEnterpriseFcffValuation({
  history,
  currentPrice,
  marketCap,
  cash,
  totalDebt,
  sharesOutstanding,
  beta,
  riskFreeRate,
  riskFreeAsOf,
  riskFreeSource,
  equityRiskPremium,
  equityRiskPremiumSource,
  interestExpense,
  taxRate,
  currency,
  source,
  asOf,
  projectionYears = 5,
  terminalGrowthRate,
}) {
  const price = finitePositive(currentPrice);
  const absoluteMarketCap = finitePositive(marketCap);
  const normalizedHistory = [...(history || [])]
    .filter((row) => Number.isFinite(Number(row.fcff)))
    .sort((left, right) => Number(left.year) - Number(right.year))
    .slice(-5);
  if (!price || !absoluteMarketCap) {
    return {
      available: false,
      modelLevel: "fcff",
      reason: "현재가 또는 시가총액이 없어 기업가치에서 주당가치로 변환할 수 없습니다.",
    };
  }
  if (normalizedHistory.length < 3) {
    return {
      available: false,
      modelLevel: "fcff",
      reason: "정식 FCFF 계산에 필요한 연간 현금흐름이 최소 3개년 이상 확보되지 않았습니다.",
      historyYears: normalizedHistory.length,
      history: normalizedHistory.map((row) => ({
        year: row.year,
        fcff: round(Number(row.fcff), 0),
        formula: row.formula,
      })),
    };
  }
  const growth = calculateGrowthProfile(normalizedHistory);
  const recentFcff = normalizedHistory.slice(-3).map((row) => Number(row.fcff));
  const baseFcff = median(recentFcff);
  if (!(baseFcff > 0)) {
    return {
      available: false,
      modelLevel: "fcff",
      reason: "최근 3개년 FCFF 중앙값이 양수가 아니어서 영구가치를 계산하지 않았습니다.",
      historyYears: normalizedHistory.length,
      history: normalizedHistory.map((row) => ({
        year: row.year,
        fcff: round(Number(row.fcff), 0),
        formula: row.formula,
      })),
      growth,
    };
  }
  const normalizedShares =
    finitePositive(sharesOutstanding) || absoluteMarketCap / price;
  const normalizedCash = Math.max(0, Number(cash) || 0);
  const normalizedDebt = Math.max(0, Number(totalDebt) || 0);
  const waccDetails = calculateWacc({
    marketCap: absoluteMarketCap,
    totalDebt: normalizedDebt,
    beta,
    riskFreeRate,
    equityRiskPremium,
    interestExpense,
    taxRate,
  });
  if (!waccDetails || !normalizedShares) {
    return {
      available: false,
      modelLevel: "fcff",
      reason: "WACC 또는 발행주식 수를 계산할 수 없습니다.",
    };
  }

  const stableGrowth = clamp(
    Number(terminalGrowthRate) || (currency === "KRW" ? 0.015 : 0.02),
    0,
    0.03
  );
  const scenarioInputs = [
    {
      id: "conservative",
      label: "보수적",
      growthRate: clamp(growth.baseGrowth - 0.04, -0.05, 0.06),
      wacc: clamp(waccDetails.wacc + 0.015, 0.06, 0.2),
      terminalGrowthRate: clamp(stableGrowth - 0.01, 0, 0.02),
    },
    {
      id: "base",
      label: "기준",
      growthRate: growth.baseGrowth,
      wacc: waccDetails.wacc,
      terminalGrowthRate: stableGrowth,
    },
    {
      id: "optimistic",
      label: "낙관적",
      growthRate: clamp(growth.baseGrowth + 0.04, 0, 0.14),
      wacc: clamp(waccDetails.wacc - 0.01, 0.06, 0.18),
      terminalGrowthRate: clamp(stableGrowth + 0.005, 0, 0.03),
    },
  ];
  const scenarios = scenarioInputs.map((scenario) => {
    const result = calculateEnterpriseFcffScenario({
      baseFcff,
      ...scenario,
      projectionYears,
      cash: normalizedCash,
      totalDebt: normalizedDebt,
      sharesOutstanding: normalizedShares,
    });
    return {
      ...scenario,
      fairValue: round(result.fairValue, currency === "KRW" ? 0 : 2),
      enterpriseValue: round(result.enterpriseValue, 0),
      equityValue: round(result.equityValue, 0),
      upsidePct: round(((result.fairValue / price) - 1) * 100, 1),
    };
  });
  return {
    available: true,
    modelLevel: "fcff",
    model: "5-year enterprise FCFF discounted cash flow",
    currency,
    currentPrice: round(price, currency === "KRW" ? 0 : 2),
    projectionYears,
    source,
    asOf,
    baseFcff: round(baseFcff, 0),
    baseFcffBasis: "최근 3개년 FCFF 중앙값",
    history: normalizedHistory.map((row) => ({
      year: row.year,
      fcff: round(Number(row.fcff), 0),
      formula: row.formula,
    })),
    growth,
    capitalAdjustment: {
      cash: round(normalizedCash, 0),
      totalDebt: round(normalizedDebt, 0),
      sharesOutstanding: round(normalizedShares, 0),
      formula: "equity value = enterprise value + cash - interest-bearing debt",
    },
    wacc: {
      ...waccDetails,
      riskFreeAsOf: riskFreeAsOf || null,
      riskFreeSource: riskFreeSource || null,
      equityRiskPremiumSource: equityRiskPremiumSource || null,
    },
    scenarios,
    caveat:
      "공시 계정으로 계산한 FCFF를 WACC로 할인한 기업가치 모형입니다. 최근 3개년 중앙값으로 일시적 현금흐름 왜곡을 완화하지만 미래 성장률과 자본비용 변화에는 여전히 민감합니다.",
  };
}

module.exports = {
  DEFAULT_FCF_SCENARIOS,
  buildFcfValuation,
  calculateEnterpriseFcffValuation,
  calculateFcfValuation,
  calculateScenarioFairValue,
  calculateGrowthProfile,
  calculateWacc,
};
