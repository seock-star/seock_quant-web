"use strict";

const WEATHER_DEFINITIONS = Object.freeze({
  us: Object.freeze([
    { key: "vix", label: "VIX", direction: "high", caution: 20, danger: 30, weight: 18 },
    { key: "highYieldSpread", label: "하이일드 스프레드", direction: "high", caution: 4, danger: 6, weight: 22 },
    { key: "yieldSpread", label: "미국 장단기 금리차", direction: "low", caution: 0.5, danger: 0, weight: 15 },
    { key: "nfci", label: "미국 금융상황지수", direction: "high", caution: 0, danger: 0.5, weight: 18 },
    { key: "mcclellan", label: "다우30 맥클레란", direction: "low", caution: -50, danger: -100, weight: 10 },
    { key: "totalPutCall", label: "Cboe 풋/콜 비율", direction: "high", caution: 1.05, danger: 1.25, weight: 7 },
    { key: "fearGreed", label: "CNN 공포·탐욕", direction: "low", caution: 45, danger: 25, weight: 5 },
    { key: "ismPmi", label: "ISM 제조업 PMI", direction: "low", caution: 50, danger: 45, weight: 5 },
  ]),
  kr: Object.freeze([
    { key: "kospiTrendGap", label: "KOSPI 200일 추세", direction: "low", caution: -5, danger: -12, weight: 45 },
    { key: "kospiVolatility20", label: "KOSPI 20일 실현변동성", direction: "high", caution: 20, danger: 30, weight: 35 },
    { key: "usdKrwChange20", label: "원/달러 20거래일 변화", direction: "high", caution: 3, danger: 7, weight: 20 },
  ]),
});

function statusFor(definition, value) {
  if (!Number.isFinite(Number(value))) return "unknown";
  const numeric = Number(value);
  if (definition.direction === "high") {
    if (numeric >= definition.danger) return "danger";
    if (numeric >= definition.caution) return "caution";
    return "safe";
  }
  if (numeric <= definition.danger) return "danger";
  if (numeric <= definition.caution) return "caution";
  return "safe";
}

function weatherForScore(score) {
  if (score < 20) return { level: "clear", label: "맑음", icon: "☀️" };
  if (score < 40) return { level: "partly-cloudy", label: "구름 조금", icon: "🌤️" };
  if (score < 60) return { level: "cloudy", label: "흐림", icon: "☁️" };
  if (score < 80) return { level: "rain", label: "비", icon: "🌧️" };
  return { level: "storm", label: "폭풍", icon: "⛈️" };
}

function calculateEconomicWeather({
  market,
  values = {},
  dates = {},
  staleKeys = [],
  previousScore = null,
  asOf = new Date().toISOString(),
}) {
  const definitions = WEATHER_DEFINITIONS[market];
  if (!definitions) throw new Error(`Unsupported economic-weather market: ${market}`);
  const scoreMap = { safe: 0, caution: 1, danger: 2 };
  const available = definitions
    .map((definition) => {
      const rawValue = values[definition.key];
      if (rawValue == null || rawValue === "") return null;
      const value = Number(rawValue);
      const status = statusFor(definition, value);
      if (status === "unknown") return null;
      return {
        key: definition.key,
        label: definition.label,
        value,
        date: dates[definition.key] || null,
        status,
        weight: definition.weight,
        contribution: scoreMap[status] * definition.weight,
        stale: staleKeys.includes(definition.key),
      };
    })
    .filter(Boolean);
  const totalWeight = definitions.reduce((sum, item) => sum + item.weight, 0);
  const availableWeight = available.reduce((sum, item) => sum + item.weight, 0);
  if (!availableWeight) {
    return {
      market,
      available: false,
      score: null,
      delta: null,
      coveragePct: 0,
      weather: { level: "unknown", label: "데이터 없음", icon: "—" },
      drivers: [],
      indicators: [],
      asOf,
      latestDataDate: null,
      delayed: true,
    };
  }
  const weightedAverage =
    available.reduce((sum, item) => sum + item.contribution, 0) /
    availableWeight;
  const score = +(weightedAverage * 50).toFixed(1);
  const coveragePct = +((availableWeight / totalWeight) * 100).toFixed(1);
  const latestDataDate = available
    .map((item) => item.date)
    .filter(Boolean)
    .sort()
    .at(-1) || null;
  const drivers = [...available]
    .sort((left, right) =>
      right.contribution - left.contribution || right.weight - left.weight
    )
    .slice(0, 3);
  return {
    market,
    available: true,
    score,
    delta: Number.isFinite(Number(previousScore))
      ? +(score - Number(previousScore)).toFixed(1)
      : null,
    coveragePct,
    weather: weatherForScore(score),
    drivers,
    indicators: available,
    asOf,
    latestDataDate,
    delayed: coveragePct < 70 || available.some((item) => item.stale),
    methodology: "관측 가능한 지표만 사용하고 가중치를 100%로 재정규화",
  };
}

module.exports = {
  WEATHER_DEFINITIONS,
  calculateEconomicWeather,
  statusFor,
  weatherForScore,
};
