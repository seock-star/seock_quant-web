"use strict";

const SUPPORTED_PORTFOLIO_STRATEGIES = new Set([
  "value",
  "quality",
  "value_quality",
  "magic_formula",
  "value_momentum",
]);

function average(values) {
  return values.length
    ? values.reduce((sum, value) => sum + value, 0) / values.length
    : 0;
}

function deviation(values) {
  if (values.length < 2) return 0;
  const mean = average(values);
  return Math.sqrt(
    values.reduce((sum, value) => sum + (value - mean) ** 2, 0) /
      (values.length - 1)
  );
}

function compound(returns) {
  return returns.reduce((wealth, value) => wealth * (1 + value), 1) - 1;
}

function percentileRanks(items, valueSelector, ascending = true) {
  const valid = items
    .map((item) => {
      const raw = valueSelector(item);
      return {
        item,
        value: raw == null || raw === "" ? Number.NaN : Number(raw),
      };
    })
    .filter(({ value }) => Number.isFinite(value))
    .sort((left, right) =>
      ascending ? left.value - right.value : right.value - left.value
    );
  const ranks = new Map();
  valid.forEach(({ item }, index) => {
    ranks.set(item.ticker, valid.length === 1 ? 100 : 100 * (1 - index / (valid.length - 1)));
  });
  return ranks;
}

function snapshotAt(asset, date) {
  let selected = null;
  for (const snapshot of asset.snapshots || []) {
    if (snapshot.availableFrom <= date) selected = snapshot;
    else break;
  }
  return selected;
}

function closeAtOrBefore(asset, date) {
  let selected = null;
  for (const row of asset.prices) {
    if (row.date <= date) selected = row;
    else break;
  }
  return selected?.close ?? null;
}

function momentumAt(asset, date, lookback = 252) {
  const index = asset.prices.findLastIndex((row) => row.date <= date);
  if (index < lookback) return null;
  const current = asset.prices[index]?.close;
  const past = asset.prices[index - lookback]?.close;
  return current > 0 && past > 0 ? current / past - 1 : null;
}

function isMemberOn(asset, date) {
  if (!asset.membershipRanges?.length) return true;
  return asset.membershipRanges.some(
    (range) => range.start <= date && range.end >= date
  );
}

function scoreUniverse(assets, date, strategy, weights = {}) {
  const candidates = assets
    .map((asset) => {
      if (!isMemberOn(asset, date)) return null;
      const snapshot = snapshotAt(asset, date);
      const price = closeAtOrBefore(asset, date);
      if (!snapshot || !price) return null;
      const metrics = snapshot.metrics || {};
      return {
        ticker: asset.ticker,
        name: asset.name || asset.ticker,
        snapshot,
        metrics,
        price,
        momentum: momentumAt(asset, date),
      };
    })
    .filter(Boolean);

  const factors = [
    { key: "per", selector: (item) => item.metrics.per, ascending: true, group: "value" },
    { key: "pbr", selector: (item) => item.metrics.pbr, ascending: true, group: "value" },
    { key: "pfcf", selector: (item) => item.metrics.pfcf, ascending: true, group: "value" },
    { key: "roe", selector: (item) => item.metrics.roe, ascending: false, group: "quality" },
    { key: "roic", selector: (item) => item.metrics.roic, ascending: false, group: "quality" },
    { key: "opMargin", selector: (item) => item.metrics.opMargin, ascending: false, group: "quality" },
    { key: "debtRatio", selector: (item) => item.metrics.debtRatio, ascending: true, group: "quality" },
    { key: "momentum", selector: (item) => item.momentum, ascending: false, group: "momentum" },
  ];
  const ranks = Object.fromEntries(
    factors.map((factor) => [
      factor.key,
      percentileRanks(candidates, factor.selector, factor.ascending),
    ])
  );

  return candidates
    .map((candidate) => {
      const factorScores = Object.fromEntries(
        factors.map((factor) => [
          factor.key,
          ranks[factor.key].get(candidate.ticker) ?? null,
        ])
      );
      let selectedFactors;
      if (strategy === "value") selectedFactors = ["per", "pbr", "pfcf"];
      else if (strategy === "quality") selectedFactors = ["roe", "roic", "opMargin", "debtRatio"];
      else if (strategy === "magic_formula") selectedFactors = ["per", "roic"];
      else if (strategy === "value_momentum") selectedFactors = ["per", "pbr", "pfcf", "momentum"];
      else selectedFactors = ["per", "pbr", "pfcf", "roe", "roic", "opMargin", "debtRatio"];

      const available = selectedFactors
        .map((key) => ({
          key,
          score: factorScores[key],
          weight: Math.max(0, Number(weights[key] ?? 1)),
        }))
        .filter((factor) => factor.score != null && factor.weight > 0);
      const totalWeight = available.reduce((sum, factor) => sum + factor.weight, 0);
      const score = totalWeight
        ? available.reduce((sum, factor) => sum + factor.score * factor.weight, 0) /
          totalWeight
        : null;
      return {
        ...candidate,
        score,
        factorScores,
        availableFactorCount: available.length,
      };
    })
    .filter((candidate) => candidate.score != null && candidate.availableFactorCount >= 2)
    .sort((left, right) => right.score - left.score || left.ticker.localeCompare(right.ticker));
}

function isRebalanceDate(previousDate, date, frequency) {
  if (!previousDate) return true;
  if (frequency === "monthly") return previousDate.slice(0, 7) !== date.slice(0, 7);
  if (frequency === "quarterly") {
    const previous = new Date(`${previousDate}T00:00:00Z`);
    const current = new Date(`${date}T00:00:00Z`);
    return (
      previous.getUTCFullYear() !== current.getUTCFullYear() ||
      Math.floor(previous.getUTCMonth() / 3) !== Math.floor(current.getUTCMonth() / 3)
    );
  }
  return previousDate.slice(0, 4) !== date.slice(0, 4);
}

function portfolioTurnover(current, target) {
  const tickers = new Set([...current.keys(), ...target.keys()]);
  let assetTurnover = 0;
  tickers.forEach((ticker) => {
    assetTurnover += Math.abs((target.get(ticker) || 0) - (current.get(ticker) || 0));
  });
  const currentCash = 1 - [...current.values()].reduce((sum, weight) => sum + weight, 0);
  const targetCash = 1 - [...target.values()].reduce((sum, weight) => sum + weight, 0);
  return 0.5 * (assetTurnover + Math.abs(targetCash - currentCash));
}

function summarize(daily, grossWealth, netWealth, benchmarkWealth, trades, rebalances) {
  const returns = daily.map((row) => row.dailyReturn);
  const benchmarkReturns = daily.map((row) => row.benchmarkDailyReturn);
  const years = daily.length / 252;
  const volatility = deviation(returns) * Math.sqrt(252);
  const downside = deviation(returns.filter((value) => value < 0)) * Math.sqrt(252);
  const mean = average(returns);
  const benchmarkMean = average(benchmarkReturns);
  const benchmarkVariance = deviation(benchmarkReturns) ** 2;
  const covariance =
    returns.length > 1
      ? returns.reduce(
          (sum, value, index) =>
            sum + (value - mean) * (benchmarkReturns[index] - benchmarkMean),
          0
        ) /
        (returns.length - 1)
      : 0;
  const beta = benchmarkVariance ? covariance / benchmarkVariance : 0;
  const mdd = Math.min(...daily.map((row) => row.drawdown)) / 100;
  const monthly = new Map();
  daily.forEach((row) => {
    const month = row.date.slice(0, 7);
    if (!monthly.has(month)) monthly.set(month, []);
    monthly.get(month).push(row.dailyReturn);
  });
  const monthlyReturns = [...monthly.entries()].map(([period, values]) => ({
    period,
    return: compound(values) * 100,
  }));
  return {
    metrics: {
      totalReturn: (netWealth - 1) * 100,
      grossTotalReturn: (grossWealth - 1) * 100,
      cagr: (netWealth ** (1 / years) - 1) * 100,
      mdd: mdd * 100,
      volatility: volatility * 100,
      sharpe: volatility ? (mean * 252) / volatility : 0,
      sortino: downside ? (mean * 252) / downside : 0,
      calmar: Math.abs(mdd) ? (netWealth ** (1 / years) - 1) / Math.abs(mdd) : 0,
      benchmarkReturn: (benchmarkWealth - 1) * 100,
      excessReturn: (netWealth - benchmarkWealth) * 100,
      alpha: (mean - beta * benchmarkMean) * 252 * 100,
      beta,
      tradeCount: trades.length,
      rebalanceCount: rebalances.length,
      averageTurnover:
        rebalances.length
          ? average(rebalances.map((rebalance) => rebalance.turnoverPct))
          : 0,
      totalCosts: trades.reduce((sum, trade) => sum + trade.cost, 0),
      winRate:
        monthlyReturns.length
          ? (monthlyReturns.filter((row) => row.return > 0).length /
              monthlyReturns.length) *
            100
          : 0,
      bestMonth: monthlyReturns.length
        ? Math.max(...monthlyReturns.map((row) => row.return))
        : 0,
      worstMonth: monthlyReturns.length
        ? Math.min(...monthlyReturns.map((row) => row.return))
        : 0,
    },
    monthlyReturns,
  };
}

function runPortfolioBacktest(input) {
  const { assets, benchmark, config } = input;
  if (!SUPPORTED_PORTFOLIO_STRATEGIES.has(config.strategy)) {
    throw new Error("지원하지 않는 포트폴리오 전략입니다.");
  }
  if (!assets?.length || !benchmark?.prices?.length) {
    throw new Error("포트폴리오 가격 또는 벤치마크 데이터가 없습니다.");
  }
  const calendar = benchmark.prices
    .map((row) => row.date)
    .filter((date) => date >= config.startDate && date <= config.endDate);
  if (calendar.length < 20) throw new Error("백테스트 거래일이 부족합니다.");
  const priceMaps = new Map(
    assets.map((asset) => [
      asset.ticker,
      new Map(asset.prices.map((row) => [row.date, row.close])),
    ])
  );
  const benchmarkMap = new Map(benchmark.prices.map((row) => [row.date, row.close]));
  const costRate = (config.commissionPct + config.slippagePct) / 100;
  let currentWeights = new Map();
  let grossWealth = 1;
  let netWealth = 1;
  let benchmarkWealth = 1;
  let peak = 1;
  let previousRebalanceDate = null;
  const trades = [];
  const rebalances = [];
  const daily = [];

  for (let index = 1; index < calendar.length; index += 1) {
    const date = calendar[index];
    const previousDate = calendar[index - 1];
    let portfolioReturn = 0;
    currentWeights.forEach((weight, ticker) => {
      const prices = priceMaps.get(ticker);
      const previous = prices?.get(previousDate);
      const current = prices?.get(date);
      if (previous > 0 && current > 0) portfolioReturn += weight * (current / previous - 1);
    });
    grossWealth *= 1 + portfolioReturn;
    netWealth *= 1 + portfolioReturn;

    if (isRebalanceDate(previousRebalanceDate, date, config.rebalanceFrequency)) {
      const ranked = scoreUniverse(
        assets,
        previousDate,
        config.strategy,
        config.factorWeights
      );
      const selected = ranked.slice(0, config.topN);
      if (selected.length < Math.min(config.topN, 2)) {
        throw new Error(
          `${date} 리밸런싱 시점에 사용 가능한 공시 스냅샷 종목이 부족합니다.`
        );
      }
      const targetWeight = 1 / selected.length;
      const targetWeights = new Map(
        selected.map((candidate) => [candidate.ticker, targetWeight])
      );
      const turnover = portfolioTurnover(currentWeights, targetWeights);
      const cost = turnover * costRate;
      netWealth *= 1 - cost;
      const tickers = new Set([...currentWeights.keys(), ...targetWeights.keys()]);
      tickers.forEach((ticker) => {
        const change = (targetWeights.get(ticker) || 0) - (currentWeights.get(ticker) || 0);
        if (Math.abs(change) > 1e-9) {
          trades.push({
            date,
            ticker,
            action: change > 0 ? "매수" : "매도",
            weightChangePct: change * 100,
            cost: config.initialCapital * netWealth * Math.abs(change) * costRate,
          });
        }
      });
      rebalances.push({
        date,
        signalDate: previousDate,
        turnoverPct: turnover * 100,
        selected: selected.map((candidate) => ({
          ticker: candidate.ticker,
          name: candidate.name,
          score: candidate.score,
          factorScores: candidate.factorScores,
          availableFrom: candidate.snapshot.availableFrom,
          weight: targetWeight,
        })),
        candidateCount: ranked.length,
      });
      currentWeights = targetWeights;
      previousRebalanceDate = date;
    }

    const benchmarkPrevious = benchmarkMap.get(previousDate);
    const benchmarkCurrent = benchmarkMap.get(date);
    const benchmarkReturn =
      benchmarkPrevious > 0 && benchmarkCurrent > 0
        ? benchmarkCurrent / benchmarkPrevious - 1
        : 0;
    benchmarkWealth *= 1 + benchmarkReturn;
    peak = Math.max(peak, netWealth);
    daily.push({
      date,
      strategy: (netWealth - 1) * 100,
      grossStrategy: (grossWealth - 1) * 100,
      benchmark: (benchmarkWealth - 1) * 100,
      drawdown: (netWealth / peak - 1) * 100,
      dailyReturn: portfolioReturn,
      benchmarkDailyReturn: benchmarkReturn,
      value: config.initialCapital * netWealth,
      holdings: currentWeights.size,
    });
  }
  const summary = summarize(
    daily,
    grossWealth,
    netWealth,
    benchmarkWealth,
    trades,
    rebalances
  );
  return {
    ...summary,
    equityCurve: daily,
    trades,
    rebalances,
  };
}

function rollingReturns(equityCurve, windowDays = 252) {
  const results = [];
  for (let index = windowDays; index < equityCurve.length; index += 1) {
    const currentWealth = 1 + equityCurve[index].strategy / 100;
    const previousWealth = 1 + equityCurve[index - windowDays].strategy / 100;
    if (previousWealth > 0) {
      results.push({
        date: equityCurve[index].date,
        return: (currentWealth / previousWealth - 1) * 100,
      });
    }
  }
  return results;
}

function runRobustnessAnalysis(input) {
  const { assets, benchmark, config, analysis = {} } = input;
  const splitDate = analysis.splitDate;
  if (!splitDate || splitDate <= config.startDate || splitDate >= config.endDate) {
    throw new Error("인샘플/아웃오브샘플 분할일이 전체 기간 안에 있어야 합니다.");
  }
  const nextDate = new Date(`${splitDate}T00:00:00Z`);
  nextDate.setUTCDate(nextDate.getUTCDate() + 1);
  const outOfSampleStart = nextDate.toISOString().slice(0, 10);
  const inSample = runPortfolioBacktest({
    assets,
    benchmark,
    config: { ...config, endDate: splitDate },
  });
  const outOfSample = runPortfolioBacktest({
    assets,
    benchmark,
    config: { ...config, startDate: outOfSampleStart },
  });
  const full = runPortfolioBacktest({ assets, benchmark, config });
  const topNs = [
    ...new Set(
      (analysis.topNs || [
        Math.max(2, config.topN - 2),
        config.topN,
        config.topN + 2,
      ]).map((value) => Math.max(2, Math.min(30, Number(value))))
    ),
  ].slice(0, 5);
  const frequencies = [
    ...new Set(
      (analysis.frequencies || ["monthly", "quarterly", "annual"]).filter(
        (value) => ["monthly", "quarterly", "annual"].includes(value)
      )
    ),
  ];
  const costMultipliers = [
    ...new Set((analysis.costMultipliers || [0.5, 1, 2]).map(Number)),
  ].filter((value) => value >= 0).slice(0, 5);
  const scenarios = [];
  topNs.forEach((topN) => {
    frequencies.forEach((rebalanceFrequency) => {
      costMultipliers.forEach((costMultiplier) => {
        const scenarioConfig = {
          ...config,
          topN,
          rebalanceFrequency,
          commissionPct: config.commissionPct * costMultiplier,
          slippagePct: config.slippagePct * costMultiplier,
        };
        try {
          const result = runPortfolioBacktest({
            assets,
            benchmark,
            config: scenarioConfig,
          });
          scenarios.push({
            topN,
            rebalanceFrequency,
            costMultiplier,
            totalReturn: result.metrics.totalReturn,
            cagr: result.metrics.cagr,
            mdd: result.metrics.mdd,
            sharpe: result.metrics.sharpe,
            turnover: result.metrics.averageTurnover,
          });
        } catch (error) {
          scenarios.push({
            topN,
            rebalanceFrequency,
            costMultiplier,
            error: error.message,
          });
        }
      });
    });
  });
  const validScenarios = scenarios.filter((scenario) => !scenario.error);
  const scenarioCagrs = validScenarios.map((scenario) => scenario.cagr);
  const strategyComparison = [
    ...(analysis.strategies || SUPPORTED_PORTFOLIO_STRATEGIES),
  ].map((strategy) => {
    try {
      const result = runPortfolioBacktest({
        assets,
        benchmark,
        config: { ...config, strategy },
      });
      return {
        strategy,
        totalReturn: result.metrics.totalReturn,
        cagr: result.metrics.cagr,
        mdd: result.metrics.mdd,
        sharpe: result.metrics.sharpe,
        excessReturn: result.metrics.excessReturn,
      };
    } catch (error) {
      return { strategy, error: error.message };
    }
  });
  const availableStartDates = benchmark.prices
    .map((row) => row.date)
    .filter((date) => date >= config.startDate && date < config.endDate);
  const yearlyStarts = [];
  availableStartDates.forEach((date) => {
    if (!yearlyStarts.some((existing) => existing.slice(0, 4) === date.slice(0, 4))) {
      yearlyStarts.push(date);
    }
  });
  const requestedStarts = analysis.startDates?.length
    ? analysis.startDates
    : yearlyStarts.slice(0, 6);
  const multipleStartAnalysis = requestedStarts.map((startDate) => {
    try {
      const result = runPortfolioBacktest({
        assets,
        benchmark,
        config: { ...config, startDate },
      });
      return {
        startDate,
        totalReturn: result.metrics.totalReturn,
        cagr: result.metrics.cagr,
        mdd: result.metrics.mdd,
        sharpe: result.metrics.sharpe,
        excessReturn: result.metrics.excessReturn,
      };
    } catch (error) {
      return { startDate, error: error.message };
    }
  });
  const warnings = [];
  if (inSample.metrics.sharpe > 0.5 && outOfSample.metrics.sharpe < 0) {
    warnings.push("인샘플 대비 아웃오브샘플 샤프지수가 크게 악화되었습니다.");
  }
  if (
    scenarioCagrs.length &&
    Math.max(...scenarioCagrs) - Math.min(...scenarioCagrs) > 15
  ) {
    warnings.push("종목 수·리밸런싱·비용 변화에 따른 CAGR 편차가 15%p를 초과합니다.");
  }
  if (outOfSample.metrics.totalReturn < outOfSample.metrics.benchmarkReturn) {
    warnings.push("아웃오브샘플에서 벤치마크를 이기지 못했습니다.");
  }
  const validStartCagrs = multipleStartAnalysis
    .filter((row) => !row.error)
    .map((row) => row.cagr);
  if (
    validStartCagrs.length > 1 &&
    Math.max(...validStartCagrs) - Math.min(...validStartCagrs) > 15
  ) {
    warnings.push("시작일 변화에 따른 CAGR 편차가 15%p를 초과합니다.");
  }
  return {
    full,
    inSample: {
      period: { startDate: config.startDate, endDate: splitDate },
      metrics: inSample.metrics,
    },
    outOfSample: {
      period: { startDate: outOfSampleStart, endDate: config.endDate },
      metrics: outOfSample.metrics,
    },
    rollingReturns: rollingReturns(full.equityCurve),
    sensitivity: {
      scenarios,
      cagrRange:
        scenarioCagrs.length
          ? {
              min: Math.min(...scenarioCagrs),
              max: Math.max(...scenarioCagrs),
              spread: Math.max(...scenarioCagrs) - Math.min(...scenarioCagrs),
            }
          : null,
    },
    strategyComparison,
    multipleStartAnalysis,
    warnings,
  };
}

module.exports = {
  SUPPORTED_PORTFOLIO_STRATEGIES,
  runPortfolioBacktest,
  runRobustnessAnalysis,
  scoreUniverse,
};
