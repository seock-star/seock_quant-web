const functions = require("firebase-functions");
const { onSchedule } = require("firebase-functions/scheduler");
const admin = require("firebase-admin");
const crypto = require("crypto");
const { RSI, MACD, ADX, CCI, OBV, BollingerBands } = require("technicalindicators");
const AdmZip = require("adm-zip");
const {
  SUPPORTED_PORTFOLIO_STRATEGIES,
  runPortfolioBacktest: calculatePortfolioBacktest,
  runRobustnessAnalysis,
} = require("./portfolioBacktest");
const {
  KOSPI200_INDEX_ID,
  KODEX200_FUND_ID,
  KODEX200_SOURCE_URL,
  diffMembers,
  fetchKodex200Snapshot,
  monthEndDates,
} = require("./kospi200Universe");
const {
  DIA_HOLDINGS_URL,
  DEFAULT_DJIA_SYMBOLS,
  diffSymbols: diffDowSymbols,
  parseDiaHoldingsXlsx,
  symbolsChecksum,
} = require("./dowJonesUniverse");
const {
  TASK_CONFIG: US_TASK_CONFIG,
  INITIAL_POLICY: US_INITIAL_POLICY,
  cycleIdForTask: usCycleIdForTask,
  estimatedCallsPerMonth,
} = require("./usCollectionPolicy");
const {
  DEFAULT_COST_CONTROLS,
  SCHEDULED_JOB_NAMES,
  normalizeCostControls,
} = require("./costControls");
const {
  createRecommendationFunctions,
} = require("./recommendationFunctions");
const {
  createPortfolioGroupFunctions,
} = require("./portfolioGroupFunctions");
const { createFunctionSecurity } = require("./functionSecurity");
const {
  chooseScheduledTask,
} = require("./scheduledDispatcherPolicy");
const { normalizeRequiredMarket } = require("./screenerRequest");
const {
  SCREENER_CACHE_TTL_MS,
  SCREENER_INDEX_MAX_AGE_MS,
  SCREENER_INDEX_PAGE_SIZE,
  SCREENER_INDEX_VERSION,
  compactScreenerStock,
  decodeCursor,
  encodeCursor,
  filterAndSortStocks,
  requestHash,
} = require("./screenerIndex");
const { calculateEconomicWeather } = require("./economicWeather");
const {
  US_RELEASES,
  createEvent,
  createOptionExpirations,
  mergeCalendarEvents,
  parseBokPolicyCalendar,
  parseBokStatisticsCalendar,
  parseFomcCalendar,
} = require("./economicCalendar");
const { calculateEnterpriseFcffValuation } = require("./fcfValuation");
const {
  deriveFcffHistory,
  normalizeDartAnnualReport,
  normalizeFinnhubAnnualReports,
} = require("./financialHistory");
const {
  DEFAULT_POLICY: BATCH_SAFETY_POLICY,
  retryDelayMs,
  shouldOpenCircuit,
  buildRunMetrics,
} = require("./batchSafety");
const FIREBASE_SECRET_NAMES = Object.freeze([
  "FRED_API_KEY",
  "FINNHUB_API_KEY",
  "DATA_GO_KR_API_KEY",
  "KIS_APP_KEY",
  "KIS_APP_SECRET",
  "DART_API_KEY",
]);
functions.setGlobalOptions({ secrets: FIREBASE_SECRET_NAMES });
admin.initializeApp();

const COST_CONTROLS_REF = ["system", "costControls"];
const DEFAULT_EXTERNAL_TIMEOUT_MS = 15000;

async function fetchWithTimeout(
  input,
  options = {},
  timeoutMs = DEFAULT_EXTERNAL_TIMEOUT_MS
) {
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(new Error(`External API timeout after ${timeoutMs}ms`)),
    timeoutMs
  );
  const upstreamSignal = options.signal;
  const abortFromUpstream = () => controller.abort(upstreamSignal.reason);
  if (upstreamSignal) {
    if (upstreamSignal.aborted) abortFromUpstream();
    else upstreamSignal.addEventListener("abort", abortFromUpstream, { once: true });
  }
  try {
    return await fetch(input, { ...options, signal: controller.signal });
  } catch (error) {
    if (controller.signal.aborted && !upstreamSignal?.aborted) {
      const timeoutError = new Error(
        `External API timeout after ${timeoutMs}ms: ${String(input).slice(0, 120)}`
      );
      timeoutError.code = "EXTERNAL_TIMEOUT";
      throw timeoutError;
    }
    throw error;
  } finally {
    clearTimeout(timer);
    upstreamSignal?.removeEventListener?.("abort", abortFromUpstream);
  }
}

async function loadCostControls() {
  if (process.env.PAUSE_SCHEDULED_JOBS === "true") {
    return {
      ...DEFAULT_COST_CONTROLS,
      source: "environment",
      environmentHardPause: true,
    };
  }
  try {
    const snapshot = await admin
      .firestore()
      .collection(COST_CONTROLS_REF[0])
      .doc(COST_CONTROLS_REF[1])
      .get();
    const bootstrapKrIndustry =
      !snapshot.exists && process.env.ENABLE_KR_INDUSTRY_SYNC === "true";
    return {
      ...normalizeCostControls(
        snapshot.exists
          ? snapshot.data()
          : bootstrapKrIndustry
            ? {
                pauseAllScheduled: false,
                enabledJobs: ["scheduledKrIndustrySync"],
                reason: "Environment bootstrap: KR industry sync only.",
              }
            : {}
      ),
      source: snapshot.exists
        ? "firestore"
        : bootstrapKrIndustry
          ? "environment_bootstrap"
          : "safe_default",
      environmentHardPause: false,
      updatedAt: snapshot.data()?.updatedAt?.toDate?.().toISOString() || null,
    };
  } catch (error) {
    console.error("Cost controls lookup failed; scheduled work is paused.", error);
    return {
      ...DEFAULT_COST_CONTROLS,
      source: "lookup_error",
      environmentHardPause: false,
      lookupError: error.message,
    };
  }
}

const {
  enforceQuota,
  requireConfiguredAppCheck,
  requireSignedIn,
  requireAdmin,
} = createFunctionSecurity({ functions, admin });

// ═══════════════════════════════════════════════════════════
// 1. 백테스트 함수 (아직 로직은 뼈대만 있는 상태)
// ═══════════════════════════════════════════════════════════
const BACKTEST_STRATEGIES = new Set([
  "buy_hold",
  "ma_trend",
  "absolute_momentum",
  "dual_momentum",
  "defensive_trend",
]);

function backtestDate(value) {
  const parsed = new Date(`${value}T00:00:00Z`);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function shiftUtcDays(date, amount) {
  const next = new Date(date);
  next.setUTCDate(next.getUTCDate() + amount);
  return next;
}

function compactUtcDate(date) {
  return date.toISOString().slice(0, 10).replace(/-/g, "");
}

async function fetchKisHistoryWindow(ticker, from, to) {
  const accessToken = await getKisAccessToken();
  const url =
    `${KIS_BASE_URL}/uapi/domestic-stock/v1/quotations/inquire-daily-itemchartprice` +
    `?FID_COND_MRKT_DIV_CODE=J&FID_INPUT_ISCD=${ticker}` +
    `&FID_INPUT_DATE_1=${compactUtcDate(from)}&FID_INPUT_DATE_2=${compactUtcDate(to)}` +
    `&FID_PERIOD_DIV_CODE=D&FID_ORG_ADJ_PRC=0`;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const response = await fetchWithTimeout(url, {
      headers: {
        "content-type": "application/json; charset=utf-8",
        authorization: `Bearer ${accessToken}`,
        appkey: process.env.KIS_APP_KEY,
        appsecret: process.env.KIS_APP_SECRET,
        tr_id: "FHKST03010100",
        custtype: "P",
      },
    });
    const detail = await response.text();
    let json;
    try {
      json = JSON.parse(detail);
    } catch {
      json = {};
    }
    if (
      response.status === 500 &&
      (json.msg_cd === "EGW00201" || detail.includes("EGW00201"))
    ) {
      await sleep(1200 * (attempt + 1));
      continue;
    }
    if (!response.ok) {
      throw new Error(
        `KIS 과거가격 조회 실패 (${response.status}): ${detail.slice(0, 180)}`
      );
    }
    if (json.rt_cd && json.rt_cd !== "0") {
      throw new Error(json.msg1 || "KIS 과거가격 조회 실패");
    }
    return (json.output2 || [])
      .map((row) => ({
        date: row.stck_bsop_date
          ? `${row.stck_bsop_date.slice(0, 4)}-${row.stck_bsop_date.slice(4, 6)}-${row.stck_bsop_date.slice(6, 8)}`
          : null,
        open: Number(row.stck_oprc),
        high: Number(row.stck_hgpr),
        low: Number(row.stck_lwpr),
        close: Number(row.stck_clpr),
        volume: Number(row.acml_vol),
      }))
      .filter((row) => row.date && row.close > 0);
  }
  throw new Error("KIS 호출 제한이 계속되고 있습니다. 잠시 후 다시 시도해주세요.");
}

async function fetchKisBacktestHistory(ticker, startDate, endDate, warmupDays = 400) {
  const requestedStart = backtestDate(startDate);
  const requestedEnd = backtestDate(endDate);
  const fetchStart = shiftUtcDays(requestedStart, -warmupDays);
  const rows = new Map();
  for (let cursor = fetchStart; cursor <= requestedEnd; cursor = shiftUtcDays(cursor, 91)) {
    const windowEnd = new Date(
      Math.min(shiftUtcDays(cursor, 90).getTime(), requestedEnd.getTime())
    );
    const window = await fetchKisHistoryWindow(ticker, cursor, windowEnd);
    window.forEach((row) => rows.set(row.date, row));
    if (windowEnd < requestedEnd) await sleep(1100);
  }
  return [...rows.values()].sort((a, b) => a.date.localeCompare(b.date));
}

function average(values) {
  return values.length
    ? values.reduce((sum, value) => sum + value, 0) / values.length
    : 0;
}

function sampleDeviation(values) {
  if (values.length < 2) return 0;
  const avg = average(values);
  return Math.sqrt(
    values.reduce((sum, value) => sum + (value - avg) ** 2, 0) /
      (values.length - 1)
  );
}

function movingAverageAt(rows, index, period) {
  if (index + 1 < period) return null;
  return average(
    rows.slice(index + 1 - period, index + 1).map((row) => row.close)
  );
}

function returnAt(rows, index, period) {
  if (index < period || !rows[index - period]?.close) return null;
  return rows[index].close / rows[index - period].close - 1;
}

function targetPosition(strategy, rows, benchmark, index, params) {
  if (strategy === "buy_hold") return 1;
  const trendDays = Math.max(20, Number(params.trendDays) || 200);
  const momentumDays = Math.max(20, Number(params.momentumDays) || 252);
  const trend = movingAverageAt(rows, index, trendDays);
  const momentum = returnAt(rows, index, momentumDays);
  if (strategy === "ma_trend") {
    return trend != null && rows[index].close > trend ? 1 : 0;
  }
  if (strategy === "absolute_momentum") {
    return momentum != null && momentum > 0 ? 1 : 0;
  }
  if (strategy === "defensive_trend") {
    return trend != null &&
      momentum != null &&
      rows[index].close > trend &&
      momentum > 0
      ? 1
      : 0;
  }
  if (strategy === "dual_momentum") {
    const benchmarkIndex = benchmark.index.get(rows[index].date);
    const benchmarkMomentum =
      benchmarkIndex == null
        ? null
        : returnAt(benchmark.rows, benchmarkIndex, momentumDays);
    return momentum != null &&
      benchmarkMomentum != null &&
      momentum > 0 &&
      momentum > benchmarkMomentum
      ? 1
      : 0;
  }
  return 0;
}

function compound(values) {
  return values.reduce((wealth, value) => wealth * (1 + value), 1) - 1;
}

function aggregateReturns(equityCurve, length) {
  const groups = new Map();
  equityCurve.forEach((row) => {
    const period = row.date.slice(0, length);
    if (!groups.has(period)) groups.set(period, []);
    groups.get(period).push(row.dailyReturn);
  });
  return [...groups.entries()].map(([period, returns]) => ({
    period,
    return: compound(returns) * 100,
  }));
}

function calculateBacktest(config, allPrices, benchmarkRows) {
  const endIndex = allPrices.findLastIndex((row) => row.date <= config.endDate);
  const prices = allPrices.slice(0, endIndex + 1);
  const startIndex = prices.findIndex((row) => row.date >= config.startDate);
  if (startIndex < 1) throw new Error("요청 기간의 가격 데이터가 없습니다.");
  const benchmark = {
    rows: benchmarkRows,
    index: new Map(benchmarkRows.map((row, index) => [row.date, index])),
  };
  const costRate = (config.commissionPct + config.slippagePct) / 100;
  let grossWealth = 1;
  let netWealth = 1;
  let benchmarkWealth = 1;
  let peak = 1;
  let position = targetPosition(
    config.strategy,
    prices,
    benchmark,
    startIndex,
    config.params
  );
  const trades = [];
  const dailyReturns = [];
  const benchmarkReturns = [];
  const equityCurve = [];
  if (position > 0) {
    netWealth *= 1 - position * costRate;
    trades.push({
      date: prices[startIndex].date,
      action: "매수",
      price: prices[startIndex].close,
      turnoverPct: position * 100,
      cost: config.initialCapital * position * costRate,
    });
  }

  for (let index = startIndex + 1; index < prices.length; index += 1) {
    const row = prices[index];
    const previous = prices[index - 1];
    const assetReturn = row.close / previous.close - 1;
    const grossReturn = position * assetReturn;
    const target = targetPosition(
      config.strategy,
      prices,
      benchmark,
      index,
      config.params
    );
    const turnover = Math.abs(target - position);
    const tradingCost = turnover * costRate;
    const netReturn = grossReturn - tradingCost;
    if (target !== position) {
      trades.push({
        date: row.date,
        action: target > position ? "매수" : "매도",
        price: row.close,
        turnoverPct: turnover * 100,
        cost: config.initialCapital * netWealth * tradingCost,
      });
    }
    grossWealth *= 1 + grossReturn;
    netWealth *= 1 + netReturn;
    const benchmarkToday = benchmark.index.get(row.date);
    let benchmarkReturn = 0;
    if (benchmarkToday > 0) {
      benchmarkReturn =
        benchmark.rows[benchmarkToday].close /
          benchmark.rows[benchmarkToday - 1].close -
        1;
      benchmarkWealth *= 1 + benchmarkReturn;
    }
    peak = Math.max(peak, netWealth);
    const drawdown = netWealth / peak - 1;
    dailyReturns.push(netReturn);
    benchmarkReturns.push(benchmarkReturn);
    equityCurve.push({
      date: row.date,
      strategy: (netWealth - 1) * 100,
      grossStrategy: (grossWealth - 1) * 100,
      benchmark: (benchmarkWealth - 1) * 100,
      drawdown: drawdown * 100,
      dailyReturn: netReturn,
      value: config.initialCapital * netWealth,
      position,
    });
    position = target;
  }
  if (equityCurve.length < 20) {
    throw new Error("성과를 계산하기에 거래일 데이터가 부족합니다.");
  }

  const years = equityCurve.length / 252;
  const totalReturn = netWealth - 1;
  const cagr = netWealth > 0 ? netWealth ** (1 / years) - 1 : -1;
  const volatility = sampleDeviation(dailyReturns) * Math.sqrt(252);
  const downside =
    sampleDeviation(dailyReturns.filter((value) => value < 0)) * Math.sqrt(252);
  const annualReturn = average(dailyReturns) * 252;
  const mdd = Math.min(...equityCurve.map((row) => row.drawdown)) / 100;
  const strategyMean = average(dailyReturns);
  const benchmarkMean = average(benchmarkReturns);
  const benchmarkVariance = sampleDeviation(benchmarkReturns) ** 2;
  const covariance =
    benchmarkReturns.length > 1
      ? dailyReturns.reduce(
          (sum, value, index) =>
            sum +
            (value - strategyMean) *
              (benchmarkReturns[index] - benchmarkMean),
          0
        ) /
        (dailyReturns.length - 1)
      : 0;
  const beta = benchmarkVariance ? covariance / benchmarkVariance : 0;
  const monthlyReturns = aggregateReturns(equityCurve, 7);
  const yearlyReturns = aggregateReturns(equityCurve, 4);

  return {
    metrics: {
      totalReturn: totalReturn * 100,
      grossTotalReturn: (grossWealth - 1) * 100,
      cagr: cagr * 100,
      mdd: mdd * 100,
      volatility: volatility * 100,
      sharpe: volatility ? annualReturn / volatility : 0,
      sortino: downside ? annualReturn / downside : 0,
      calmar: Math.abs(mdd) ? cagr / Math.abs(mdd) : 0,
      winRate: monthlyReturns.length
        ? (monthlyReturns.filter((row) => row.return > 0).length /
            monthlyReturns.length) *
          100
        : 0,
      bestMonth: Math.max(...monthlyReturns.map((row) => row.return)),
      worstMonth: Math.min(...monthlyReturns.map((row) => row.return)),
      benchmarkReturn: (benchmarkWealth - 1) * 100,
      excessReturn: (netWealth - benchmarkWealth) * 100,
      alpha: (strategyMean - beta * benchmarkMean) * 252 * 100,
      beta,
      tradeCount: trades.length,
      totalCosts: trades.reduce((sum, trade) => sum + trade.cost, 0),
    },
    equityCurve,
    monthlyReturns,
    yearlyReturns,
    trades,
  };
}

exports.runBacktest = functions.https.onCall(
  { timeoutSeconds: 300, memory: "512MiB" },
  async (data, context) => {
    requireConfiguredAppCheck(context);
    await enforceQuota(context, "single_backtest", 20, 60);
    const request = data?.data ?? data ?? {};
    const config = {
      ticker: String(request.ticker || "").trim().padStart(6, "0"),
      market: request.market || "kr",
      startDate: request.startDate,
      endDate: request.endDate,
      initialCapital: Number(request.initialCapital) || 10000000,
      strategy: request.strategy || "buy_hold",
      benchmark: request.benchmark || "069500",
      commissionPct: Math.max(0, Number(request.commissionPct) || 0),
      slippagePct: Math.max(0, Number(request.slippagePct) || 0),
      params: request.params || {},
    };
    const start = backtestDate(config.startDate);
    const end = backtestDate(config.endDate);
    if (config.market !== "kr") {
      throw new functions.https.HttpsError(
        "failed-precondition",
        "미국 과거가격 공급원이 연결되지 않아 미국 백테스트를 실행할 수 없습니다."
      );
    }
    if (!/^\d{6}$/.test(config.ticker) || !start || !end || start >= end) {
      throw new functions.https.HttpsError(
        "invalid-argument",
        "종목코드와 기간을 확인해주세요."
      );
    }
    if ((end - start) / 86400000 > 3653) {
      throw new functions.https.HttpsError(
        "invalid-argument",
        "현재 백테스트 기간은 최대 10년입니다."
      );
    }
    if (!BACKTEST_STRATEGIES.has(config.strategy)) {
      throw new functions.https.HttpsError(
        "failed-precondition",
        "이 전략은 과거 시점 재무 데이터가 구축된 뒤 사용할 수 있습니다."
      );
    }
    try {
      const prices = await fetchKisBacktestHistory(
        config.ticker,
        config.startDate,
        config.endDate
      );
      await sleep(300);
      const benchmarkPrices =
        config.benchmark === config.ticker
          ? prices
          : await fetchKisBacktestHistory(
              config.benchmark,
              config.startDate,
              config.endDate
            );
      const result = calculateBacktest(config, prices, benchmarkPrices);
      const stableConfig = JSON.stringify({
        ...config,
        params: Object.fromEntries(
          Object.entries(config.params).sort(([left], [right]) =>
            left.localeCompare(right)
          )
        ),
      });
      return {
        ...result,
        resultId: crypto
          .createHash("sha256")
          .update(stableConfig)
          .digest("hex")
          .slice(0, 12),
        config,
        data: {
          source: "KIS 국내주식 기간별 시세(수정주가)",
          adjustedPrices: true,
          priceStart: result.equityCurve[0]?.date,
          priceEnd: result.equityCurve.at(-1)?.date,
          tradingDays: result.equityCurve.length,
          generatedAt: new Date().toISOString(),
          pointInTimeFundamentals: false,
          survivorshipBiasControlled: false,
        },
        warnings: [
          ...(result.equityCurve.length < 252
            ? [
                "거래일 252일 미만의 짧은 기간이라 CAGR·샤프·알파 등 연환산 지표가 과장될 수 있습니다.",
              ]
            : []),
          "현재 상장 종목코드를 사용하므로 상장폐지 종목을 포함하지 못해 생존편향이 남습니다.",
          "재무 전략은 공시일 기준 과거 스냅샷이 없어 비활성화되어 있습니다.",
          "신호는 전 거래일 종가로 계산하고 다음 거래일 수익률부터 반영합니다.",
        ],
      };
    } catch (error) {
      console.error("runBacktest failed", error);
      throw new functions.https.HttpsError("internal", error.message);
    }
  }
);

// ═══════════════════════════════════════════════════════════
// 2. 시장 위기 지표 조회 (FRED에서 오늘 기준 최신값 가져오기)
// ═══════════════════════════════════════════════════════════

async function fetchFredSeries(seriesId, limit = 13) {
  const apiKey = process.env.FRED_API_KEY;
  const url = `https://api.stlouisfed.org/fred/series/observations?series_id=${seriesId}&api_key=${apiKey}&file_type=json&sort_order=desc&limit=${limit}`;
  const res = await fetchWithTimeout(url);
  const body = await res.text();
  if (!res.ok) throw new Error(`FRED ${seriesId} response ${res.status}`);
  let json;
  try {
    json = JSON.parse(body);
  } catch {
    throw new Error(
      `FRED ${seriesId} returned non-JSON content (${res.headers.get("content-type") || "unknown"})`
    );
  }
  return json.observations || [];
}

async function settleMarketMetric(label, operation, fallback) {
  try {
    return await operation();
  } catch (error) {
    console.warn(`${label} market metric unavailable:`, error.message);
    return fallback;
  }
}

function toNumber(v) {
  const n = parseFloat(v);
  return Number.isNaN(n) ? null : n;
}

async function getLatestRaw(seriesId) {
  const obs = await fetchFredSeries(seriesId, 1);
  if (!obs[0]) return { value: null, date: null };
  return { value: toNumber(obs[0].value), date: obs[0].date };
}

async function getYoY(seriesId) {
  try {
    const obs = await fetchFredSeries(seriesId, 13);
    if (obs.length < 2) return { value: null, date: null };
    const latest = toNumber(obs[0].value);
    const yearAgo = toNumber(obs[obs.length - 1].value);
    if (latest == null || yearAgo == null || yearAgo === 0) {
      return { value: null, date: obs[0].date };
    }
    return {
      value: +(((latest - yearAgo) / yearAgo) * 100).toFixed(2),
      date: obs[0].date,
    };
  } catch (error) {
    console.warn(`FRED ${seriesId} YoY unavailable:`, error.message);
    return { value: null, date: null };
  }
}

// 장단기 금리차(10Y-2Y) 재역전(Un-inversion) 감지
// 역사적으로 진짜 위험한 시점은 "역전된 상태"가 아니라
// "역전됐다가 다시 플러스로 정상화되는 순간"이라, 그 패턴을 같이 확인함.
async function getYieldSpreadWithUnInversion() {
  const obs = await fetchFredSeries("T10Y2Y", 130); // 최근 약 6개월치(영업일 기준)
  if (obs.length === 0) return { value: null, date: null, unInverted: false };

  const current = toNumber(obs[0].value);
  const windowValues = obs.map((o) => toNumber(o.value)).filter((v) => v != null);
  const minInWindow = Math.min(...windowValues);

  // 최근 6개월 내 한 번이라도 역전(마이너스)됐었고, 지금은 다시 플러스면 "재역전" 신호
  const wasInvertedRecently = minInWindow < 0;
  const unInverted = wasInvertedRecently && current != null && current > 0;

  return { value: current, date: obs[0].date, unInverted, minInWindow };
}
// NaN/Infinity가 섞여있으면 JSON 전송이 아예 실패하니, 안전하게 null로 치환
function sanitizeForJson(obj) {
  const clean = {};
  for (const [key, value] of Object.entries(obj)) {
    clean[key] = typeof value === "number" && !Number.isFinite(value) ? null : value;
  }
  return clean;
}
const MARKET_CACHE_COLLECTION = "externalMetricCache";

async function readExternalMetricCache(cacheKey, maxAgeMs) {
  const snapshot = await admin
    .firestore()
    .collection(MARKET_CACHE_COLLECTION)
    .doc(cacheKey)
    .get();
  if (!snapshot.exists) return null;
  const cached = snapshot.data();
  const fetchedAt = Number(cached.fetchedAt) || 0;
  return fetchedAt && Date.now() - fetchedAt <= maxAgeMs ? cached : null;
}

async function writeExternalMetricCache(cacheKey, payload) {
  await admin
    .firestore()
    .collection(MARKET_CACHE_COLLECTION)
    .doc(cacheKey)
    .set({ ...payload, fetchedAt: Date.now() }, { merge: true });
}

// CNN은 공개 문서화된 API가 없으므로 타임아웃과 stale-if-error 캐시를 사용한다.
async function getFearGreedIndex() {
  const cacheKey = "cnn_fear_greed";
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    const configuredUrl = String(process.env.CNN_FEAR_GREED_API_URL || "").trim();
    const endpoints = [
      configuredUrl,
      "https://production.dataviz.cnn.io/index/fearandgreed/graphdata",
    ].filter(Boolean);
    let lastError = null;
    for (const endpoint of endpoints) {
      try {
        const response = await fetchWithTimeout(endpoint, {
          headers: {
            Accept: "application/json,text/plain,*/*",
            "User-Agent": "Mozilla/5.0 (compatible; QuantStart/1.0)",
            Referer: "https://www.cnn.com/markets/fear-and-greed",
          },
          signal: controller.signal,
        });
        if (!response.ok) throw new Error(`CNN response ${response.status}`);
        const json = await response.json();
        const rawScore = Number(json?.fear_and_greed?.score);
        if (!Number.isFinite(rawScore)) throw new Error("CNN score missing");
        const payload = {
          value: Math.round(rawScore),
          date:
            String(json?.fear_and_greed?.timestamp || "").slice(0, 10) ||
            new Date().toISOString().slice(0, 10),
          source:
            configuredUrl && endpoint === configuredUrl
              ? "configured CNN data provider"
              : "CNN unofficial endpoint",
          stale: false,
        };
        await writeExternalMetricCache(cacheKey, payload);
        return payload;
      } catch (error) {
        lastError = error;
      }
    }
    throw lastError || new Error("CNN endpoint unavailable");
  } catch (error) {
    console.warn("Fear & Greed live fetch failed:", error.message);
    try {
      const cached = await readExternalMetricCache(
        cacheKey,
        7 * 24 * 60 * 60 * 1000
      );
      if (cached) {
        return {
          value: toNumber(cached.value),
          date: cached.date || null,
          source: cached.source || "CNN cached value",
          stale: true,
        };
      }
    } catch (cacheError) {
      console.warn("Fear & Greed cache read failed:", cacheError.message);
    }
    return { value: null, date: null, source: "manual fallback", stale: false };
  } finally {
    clearTimeout(timer);
  }
}

async function loadDowJonesSymbols() {
  const snapshot = await admin
    .firestore()
    .collection("system")
    .doc("dowJonesConstituents")
    .get();
  const symbols = snapshot.exists ? snapshot.data().symbols : null;
  return Array.isArray(symbols) && symbols.length === 30
    ? symbols
    : DEFAULT_DJIA_SYMBOLS;
}

async function fetchDiaHoldingsBuffer() {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  try {
    const response = await fetchWithTimeout(DIA_HOLDINGS_URL, {
      headers: {
        Accept:
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "User-Agent": "Mozilla/5.0 (compatible; QuantStart/1.0)",
      },
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`State Street DIA response ${response.status}`);
    return Buffer.from(await response.arrayBuffer());
  } finally {
    clearTimeout(timer);
  }
}

async function syncDowJonesConstituents() {
  const db = admin.firestore();
  const ref = db.collection("system").doc("dowJonesConstituents");
  const snapshot = await ref.get();
  const previous =
    snapshot.exists &&
    Array.isArray(snapshot.data().symbols) &&
    snapshot.data().symbols.length === 30
      ? snapshot.data().symbols
      : DEFAULT_DJIA_SYMBOLS;
  const holdings = parseDiaHoldingsXlsx(await fetchDiaHoldingsBuffer());
  const symbols = holdings.map((row) => row.ticker).sort();
  const changes = diffDowSymbols(previous, symbols);
  const changeCount = changes.added.length + changes.removed.length;
  const now = Date.now();
  const checksum = symbolsChecksum(symbols);
  if (changeCount > 4) {
    await ref.set(
      {
        lastCheckedAt: now,
        status: "review-required",
        candidateSymbols: symbols,
        candidateChecksum: checksum,
        candidateChanges: changes,
        source: "State Street DIA daily holdings",
        sourceUrl: DIA_HOLDINGS_URL,
      },
      { merge: true }
    );
    throw new Error(`DJIA safety check blocked ${changeCount} simultaneous changes`);
  }
  const changed = changeCount > 0;
  const payload = {
    symbols,
    holdings,
    checksum,
    source: "State Street DIA daily holdings",
    sourceUrl: DIA_HOLDINGS_URL,
    status: "active",
    lastCheckedAt: now,
    ...(changed ? { lastChangedAt: now, lastChanges: changes } : {}),
  };
  await ref.set(payload, { merge: true });
  if (changed) {
    await db
      .collection("dowJonesConstituentHistory")
      .doc(`${new Date(now).toISOString().slice(0, 10)}_${checksum}`)
      .set({
        ...payload,
        previousSymbols: previous,
        detectedAt: now,
      });
    await db
      .collection(MARKET_CACHE_COLLECTION)
      .doc("dow30_mcclellan")
      .set({ fetchedAt: 0, invalidatedAt: now }, { merge: true });
  }
  console.log(
    `DJIA constituents checked: ${symbols.length}, changed=${changed}, ` +
      `added=${changes.added.join(",") || "-"}, removed=${changes.removed.join(",") || "-"}`
  );
  return { changed, symbols, checksum, ...changes, checkedAt: now };
}

async function fetchYahooDailyCloses(symbol, range = "6mo") {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    const url =
      `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}` +
      `?range=${encodeURIComponent(range)}&interval=1d&events=div%2Csplits`;
    const response = await fetchWithTimeout(url, {
      headers: {
        Accept: "application/json",
        "User-Agent": "Mozilla/5.0 (compatible; QuantStart/1.0)",
      },
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`Yahoo chart ${response.status}`);
    const result = (await response.json())?.chart?.result?.[0];
    const timestamps = result?.timestamp || [];
    const closes =
      result?.indicators?.adjclose?.[0]?.adjclose ||
      result?.indicators?.quote?.[0]?.close ||
      [];
    return timestamps
      .map((timestamp, index) => ({
        date: new Date(timestamp * 1000).toISOString().slice(0, 10),
        close: toNumber(closes[index]),
      }))
      .filter((row) => row.close != null && row.close > 0);
  } finally {
    clearTimeout(timer);
  }
}

async function fetchYahooDailyOhlcv(symbol, range = "1y") {
  const url =
    `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}` +
    `?range=${encodeURIComponent(range)}&interval=1d&events=div%2Csplits`;
  const response = await fetchWithTimeout(
    url,
    {
      headers: {
        Accept: "application/json",
        "User-Agent": "Mozilla/5.0 (compatible; QuantStart/1.0)",
      },
    },
    15000
  );
  if (!response.ok) throw new Error(`Yahoo OHLCV ${response.status}`);
  const result = (await response.json())?.chart?.result?.[0];
  const timestamps = result?.timestamp || [];
  const quote = result?.indicators?.quote?.[0] || {};
  const adjusted = result?.indicators?.adjclose?.[0]?.adjclose || [];
  return timestamps
    .map((timestamp, index) => {
      const close = toNumber(adjusted[index] ?? quote.close?.[index]);
      const rawClose = toNumber(quote.close?.[index]);
      const adjustment =
        close != null && rawClose > 0 ? close / rawClose : 1;
      return {
        date: new Date(timestamp * 1000).toISOString().slice(0, 10),
        open: toNumber(quote.open?.[index]) * adjustment,
        high: toNumber(quote.high?.[index]) * adjustment,
        low: toNumber(quote.low?.[index]) * adjustment,
        close,
        volume: toNumber(quote.volume?.[index]),
      };
    })
    .filter(
      (row) =>
        row.close > 0 &&
        row.open > 0 &&
        row.high > 0 &&
        row.low > 0 &&
        row.volume != null
    );
}

function calculateEma(values, period) {
  const multiplier = 2 / (period + 1);
  let ema = values[0];
  return values.map((value, index) => {
    if (index === 0) return ema;
    ema = value * multiplier + ema * (1 - multiplier);
    return ema;
  });
}

async function getDowMcClellanOscillator() {
  const cacheKey = "dow30_mcclellan";
  const fresh = await readExternalMetricCache(cacheKey, 24 * 60 * 60 * 1000);
  if (fresh) return { ...fresh, stale: false };
  try {
    const dowSymbols = await loadDowJonesSymbols();
    const histories = await Promise.all(
      dowSymbols.map(async (symbol) => {
        try {
          return { symbol, rows: await fetchYahooDailyCloses(symbol) };
        } catch (error) {
          console.warn(`DJIA breadth ${symbol} failed:`, error.message);
          return { symbol, rows: [] };
        }
      })
    );
    const changesByDate = new Map();
    histories.forEach((history) => {
      for (let index = 1; index < history.rows.length; index += 1) {
        const previous = history.rows[index - 1];
        const current = history.rows[index];
        const bucket = changesByDate.get(current.date) || [];
        bucket.push(Math.sign(current.close - previous.close));
        changesByDate.set(current.date, bucket);
      }
    });
    const breadth = [...changesByDate.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .filter(([, changes]) => changes.length >= 20)
      .map(([date, changes]) => ({
        date,
        value:
          (changes.reduce((sum, change) => sum + change, 0) / changes.length) *
          1000,
        count: changes.length,
      }));
    if (breadth.length < 50) throw new Error("insufficient DJIA price history");
    const ema19 = calculateEma(breadth.map((row) => row.value), 19);
    const ema39 = calculateEma(breadth.map((row) => row.value), 39);
    const latestIndex = breadth.length - 1;
    const payload = {
      value: +(ema19[latestIndex] - ema39[latestIndex]).toFixed(2),
      date: breadth[latestIndex].date,
      source: "Yahoo Finance daily closes / S&P DJI constituents",
      constituentCount: breadth[latestIndex].count,
      methodology: "DJIA 30 normalized net advances: EMA(19) - EMA(39)",
      constituentChecksum: symbolsChecksum(dowSymbols),
      stale: false,
    };
    await writeExternalMetricCache(cacheKey, payload);
    return payload;
  } catch (error) {
    console.error("Dow McClellan calculation failed:", error.message);
    const cached = await readExternalMetricCache(
      cacheKey,
      3 * 24 * 60 * 60 * 1000
    );
    if (cached) return { ...cached, stale: true };
    return {
      value: null,
      date: null,
      source: "Yahoo Finance calculation unavailable",
      stale: false,
    };
  }
}

async function getIsmManufacturingPmi() {
  const cacheKey = "ism_manufacturing_pmi";
  const cached = await readExternalMetricCache(cacheKey, 12 * 60 * 60 * 1000);
  if (cached) return { ...cached, stale: false };
  if (
    process.env.FINNHUB_ECONOMIC_ENABLED !== "true" ||
    !process.env.FINNHUB_API_KEY
  ) {
    return {
      value: null,
      date: null,
      source: "manual (Finnhub Economic Data subscription required)",
      stale: false,
    };
  }
  try {
    const url =
      "https://finnhub.io/api/v1/economic?code=MA-USA-6667797870" +
      `&token=${encodeURIComponent(process.env.FINNHUB_API_KEY)}`;
    const response = await fetchWithTimeout(url, {
      headers: { Accept: "application/json" },
    });
    if (!response.ok) throw new Error(`Finnhub economic data ${response.status}`);
    const json = await response.json();
    const latest = [...(json?.data || [])]
      .filter((row) => row?.date && Number.isFinite(Number(row.value)))
      .sort((left, right) => String(right.date).localeCompare(String(left.date)))[0];
    if (!latest) throw new Error("ISM PMI row missing");
    const payload = {
      value: +Number(latest.value).toFixed(1),
      date: latest.date,
      source: "Finnhub Economic Data / ISM Purchasing Managers Index",
      stale: false,
    };
    await writeExternalMetricCache(cacheKey, payload);
    return payload;
  } catch (error) {
    console.error("ISM PMI automatic fetch failed:", error.message);
    const stale = await readExternalMetricCache(cacheKey, 45 * 24 * 60 * 60 * 1000);
    if (stale) return { ...stale, stale: true };
    return {
      value: null,
      date: null,
      source: "manual fallback (Finnhub fetch failed)",
      stale: false,
    };
  }
}

async function getCboePutCallRatios() {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    const response = await fetchWithTimeout("https://www.cboe.com/data/mktstat.aspx", {
      headers: { "User-Agent": "Mozilla/5.0 QuantStart/1.0" },
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`Cboe response ${response.status}`);
    const html = await response.text();
    const extract = (label) => {
      const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const match = html.match(
        new RegExp(`${escaped}[\\s\\S]{0,350}?([0-9]+\\.[0-9]+)`, "i")
      );
      return match ? Number(match[1]) : null;
    };
    return {
      totalPutCall: extract("TOTAL PUT/CALL RATIO"),
      equityPutCall: extract("EQUITY PUT/CALL RATIO"),
      spxPutCall: extract("SPX + SPXW PUT/CALL RATIO"),
      date: new Date().toISOString().slice(0, 10),
    };
  } catch (error) {
    console.error("Cboe put/call fetch failed:", error.message);
    return {
      totalPutCall: null,
      equityPutCall: null,
      spxPutCall: null,
      date: null,
    };
  } finally {
    clearTimeout(timer);
  }
}

async function collectUsMarketIndicators() {
    const keys = [
      "vix",
      "yieldSpread",
      "highYieldSpread",
      "unemployment",
      "cardDelinquency",
      "m2Growth",
      "cpi",
      "pce",
      "ppi",
      "fearGreed",
      "mcclellan",
      "ismPmi",
    ];

    const empty = { value: null, date: null };
    const results = await Promise.all([
      settleMarketMetric("VIX", () => getLatestRaw("VIXCLS"), empty),
      settleMarketMetric(
        "yield spread",
        getYieldSpreadWithUnInversion,
        { ...empty, unInverted: false }
      ),
      settleMarketMetric(
        "high yield spread",
        () => getLatestRaw("BAMLH0A0HYM2"),
        empty
      ),
      settleMarketMetric("unemployment", () => getLatestRaw("UNRATE"), empty),
      settleMarketMetric(
        "card delinquency",
        () => getLatestRaw("DRCCLACBS"),
        empty
      ),
      settleMarketMetric("M2 growth", () => getYoY("M2SL"), empty),
      settleMarketMetric("CPI", () => getYoY("CPIAUCSL"), empty),
      settleMarketMetric("PCE", () => getYoY("PCEPI"), empty),
      getYoY("PPIFID"), // PPI (최종수요 기준 - 뉴스에서 흔히 보는 헤드라인 PPI)
      settleMarketMetric("Fear & Greed", getFearGreedIndex, {
        ...empty,
        source: "unavailable",
        stale: false,
      }),
      settleMarketMetric("McClellan", getDowMcClellanOscillator, {
        ...empty,
        source: "unavailable",
        stale: false,
      }),
      settleMarketMetric("ISM PMI", getIsmManufacturingPmi, {
        ...empty,
        source: "unavailable",
        stale: false,
      }),
      settleMarketMetric("put/call", getCboePutCallRatios, {
        totalPutCall: null,
        equityPutCall: null,
        spxPutCall: null,
        date: null,
      }),
      settleMarketMetric("NFCI", () => getLatestRaw("NFCI"), empty),
      settleMarketMetric(
        "financial stress",
        () => getLatestRaw("STLFSI4"),
        empty
      ),
    ]);

    const values = {};
    const dates = {};
    keys.forEach((key, i) => {
      values[key] = results[i].value;
      dates[key] = results[i].date;
    });

    const cboe = results[12];
    values.totalPutCall = cboe.totalPutCall;
    values.equityPutCall = cboe.equityPutCall;
    values.spxPutCall = cboe.spxPutCall;
    dates.totalPutCall = cboe.date;
    dates.equityPutCall = cboe.date;
    dates.spxPutCall = cboe.date;
    values.nfci = results[13].value;
    dates.nfci = results[13].date;
    values.financialStress = results[14].value;
    dates.financialStress = results[14].date;

    // 장단기 금리차 재역전 감지 플래그 (results[1] = yieldSpread)
    const yieldSpreadUnInverted = results[1].unInverted || false;

    return {
      ...values,
      dates, // 각 지표가 몇 년/몇 월 기준 데이터인지
      sources: {
        fearGreed: results[9].source,
        mcclellan: results[10].source,
        ismPmi: results[11].source,
      },
      stale: {
        fearGreed: results[9].stale === true,
        mcclellan: results[10].stale === true,
        ismPmi: results[11].stale === true,
      },
      automation: {
        mcclellan: "automatic",
        fearGreed: results[9].value == null ? "manual-fallback" : "automatic",
        ismPmi: results[11].value == null ? "manual-license-required" : "automatic",
      },
      yieldSpreadUnInverted,
      asOf: new Date().toISOString(),
    };
}

exports.getMarketIndicators = functions.https.onCall(async (data, context) => {
  requireConfiguredAppCheck(context);
  await enforceQuota(context, "market_indicators", 30, 60);
  try {
    return await collectUsMarketIndicators();
  } catch (e) {
    throw new functions.https.HttpsError(
      "internal",
      "시장 데이터를 가져오는 중 오류가 발생했어요: " + e.message
    );
  }
});

const MARKET_HISTORY_SERIES = {
  vix: { seriesId: "VIXCLS", transform: "raw" },
  yieldSpread: { seriesId: "T10Y2Y", transform: "raw" },
  highYieldSpread: { seriesId: "BAMLH0A0HYM2", transform: "raw" },
  unemployment: { seriesId: "UNRATE", transform: "raw" },
  cardDelinquency: { seriesId: "DRCCLACBS", transform: "raw" },
  m2Growth: { seriesId: "M2SL", transform: "yoy" },
  cpi: { seriesId: "CPIAUCSL", transform: "yoy" },
  pce: { seriesId: "PCEPI", transform: "yoy" },
  ppi: { seriesId: "PPIFID", transform: "yoy" },
  nfci: { seriesId: "NFCI", transform: "raw" },
  financialStress: { seriesId: "STLFSI4", transform: "raw" },
};

function monthOffset(dateText, amount) {
  const date = new Date(`${dateText}T00:00:00Z`);
  date.setUTCMonth(date.getUTCMonth() + amount);
  return date.toISOString().slice(0, 10);
}

function transformMarketHistory(observations, transform) {
  const rows = observations
    .map((observation) => ({
      date: observation.date,
      value: toNumber(observation.value),
    }))
    .filter((row) => row.value != null)
    .sort((left, right) => left.date.localeCompare(right.date));
  if (transform !== "yoy") return rows;
  return rows.map((row, index) => {
    if (index < 12 || rows[index - 12].value === 0) return { ...row, value: null };
    return {
      ...row,
      value: +(((row.value / rows[index - 12].value) - 1) * 100).toFixed(2),
    };
  }).filter((row) => row.value != null);
}

function closestHistoryValue(rows, targetDate) {
  if (!rows.length) return null;
  const target = new Date(`${targetDate}T00:00:00Z`).getTime();
  return rows.reduce((closest, row) => {
    const distance = Math.abs(new Date(`${row.date}T00:00:00Z`).getTime() - target);
    return !closest || distance < closest.distance ? { ...row, distance } : closest;
  }, null);
}

exports.getMarketIndicatorHistory = functions.https.onCall(
  { timeoutSeconds: 60, memory: "512MiB" },
  async (data, context) => {
    requireConfiguredAppCheck(context);
    await enforceQuota(context, "market_indicator_history", 60, 60);
    const request = data?.data ?? data ?? {};
    const key = String(request.key || "vix");
    const definition = MARKET_HISTORY_SERIES[key];
    if (!definition) {
      return {
        key,
        supported: false,
        supportedKeys: Object.keys(MARKET_HISTORY_SERIES),
        message: "공식 과거 시계열을 안정적으로 제공할 수 없는 지표입니다.",
      };
    }
    const startDate = "2007-01-01";
    const observationStart = definition.transform === "yoy"
      ? monthOffset(startDate, -12)
      : startDate;
    const url =
      "https://api.stlouisfed.org/fred/series/observations" +
      `?series_id=${definition.seriesId}&api_key=${process.env.FRED_API_KEY}` +
      `&file_type=json&sort_order=asc&observation_start=${observationStart}`;
    const response = await fetchWithTimeout(url);
    if (!response.ok) {
      throw new functions.https.HttpsError("unavailable", "FRED 과거 데이터를 불러오지 못했습니다.");
    }
    const json = await response.json();
    const allRows = transformMarketHistory(json.observations || [], definition.transform)
      .filter((row) => row.date >= startDate);
    const chartStart = new Date();
    chartStart.setUTCFullYear(chartStart.getUTCFullYear() - 5);
    const chartRows = allRows.filter((row) => row.date >= chartStart.toISOString().slice(0, 10));
    const step = Math.max(1, Math.ceil(chartRows.length / 260));
    const sampled = chartRows.filter((_, index) => index % step === 0);
    if (chartRows.length && sampled.at(-1)?.date !== chartRows.at(-1)?.date) {
      sampled.push(chartRows.at(-1));
    }
    const events = [
      { id: "gfc2008", label: "2008 금융위기", date: "2008-09-15" },
      { id: "covid2020", label: "2020 코로나 충격", date: "2020-03-16" },
      { id: "tightening2022", label: "2022 긴축 충격", date: "2022-06-13" },
    ].map((event) => {
      const closest = closestHistoryValue(allRows, event.date);
      return {
        ...event,
        value: closest?.value ?? null,
        observationDate: closest?.date || null,
      };
    });
    return {
      key,
      supported: true,
      seriesId: definition.seriesId,
      source: "FRED",
      supportedKeys: Object.keys(MARKET_HISTORY_SERIES),
      history: sampled,
      events,
      current: allRows.at(-1) || null,
    };
  }
);

// ═══════════════════════════════════════════════════════════
// 3. 전체 종목 리스트 수집 (스크리너용 - 1단계: 종목 목록만)
// ═══════════════════════════════════════════════════════════

// ─── 미국 종목 리스트 (Finnhub) ─────────────────────────────
async function fetchUSStockList() {
  const apiKey = process.env.FINNHUB_API_KEY;
  const supportedMics = new Set(["XNAS", "XNYS", "XASE", "BATS"]);
  const url = `https://finnhub.io/api/v1/stock/symbol?exchange=US&token=${apiKey}`;
  const res = await fetchWithTimeout(url);
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Finnhub 응답 오류 (${res.status}): ${text.slice(0, 200)}`);
  }
  const json = await res.json();
  // 보통주(Common Stock)만 남기고, 필요한 필드만 정리
  return json
    .filter((s) => s.type === "Common Stock" && supportedMics.has(s.mic))
    .map((s) => ({
      ticker: s.symbol,
      name: s.description,
      market: "us",
      exchangeMic: s.mic,
    }));
}

// ─── 한국 종목 리스트 (공공데이터포털 - 한국거래소 상장종목정보) ──
async function fetchKRStockList() {
  const apiKey = process.env.DATA_GO_KR_API_KEY;

  // 주말/공휴일엔 그날 데이터가 없을 수 있어서, 최근 7일 안에서 데이터 있는 날을 찾음
  for (let i = 0; i < 7; i++) {
    const d = new Date();
    d.setDate(d.getDate() - i);
    const basDt = d.toISOString().slice(0, 10).replace(/-/g, "");

    const url =
      `https://apis.data.go.kr/1160100/service/GetKrxListedInfoService/getItemInfo` +
      `?serviceKey=${encodeURIComponent(apiKey)}&numOfRows=3000&pageNo=1&resultType=json&basDt=${basDt}`;

    const res = await fetchWithTimeout(url);
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`공공데이터포털 응답 오류 (${res.status}): ${text.slice(0, 200)}`);
    }
    const json = await res.json();
    const items = json?.response?.body?.items?.item;

    if (items && items.length > 0) {
      return items.map((s) => ({
        ticker: s.srtnCd.replace(/^A/, ""), // 앞에 붙는 "A" 제거 (A005930 → 005930)
        name: s.itmsNm, // 종목명
        market: "kr",
        marketCategory: s.mrktCtg, // KOSPI / KOSDAQ
      }));
    }
  }
  return []; // 7일 내내 못 찾으면 빈 배열
}

// ─── 두 리스트를 합쳐서 Cloud Storage에 저장 ────────────────
async function saveUniverseToStorage(us, kr) {
  const bucket = admin.storage().bucket();

  await bucket.file("stock-universe/us.json").save(JSON.stringify(us), {
    contentType: "application/json",
  });
  await bucket.file("stock-universe/kr.json").save(JSON.stringify(kr), {
    contentType: "application/json",
  });
}

// ─── 수동 실행용 (테스트할 때 웹에서 버튼으로 바로 호출) ────
exports.refreshStockUniverse = functions.https.onCall(
  { timeoutSeconds: 180, memory: "512MiB", maxInstances: 1 },
  async (data, context) => {
  requireConfiguredAppCheck(context);
  requireAdmin(context);
  await enforceQuota(context, "refresh_stock_universe", 4, 60);
  const results = await Promise.allSettled([fetchUSStockList(), fetchKRStockList()]);
  const [usResult, krResult] = results;

  const summary = {
    us: usResult.status === "fulfilled"
      ? { success: true, count: usResult.value.length }
      : { success: false, error: usResult.reason.message },
    kr: krResult.status === "fulfilled"
      ? { success: true, count: krResult.value.length }
      : { success: false, error: krResult.reason.message },
  };

  if (usResult.status === "fulfilled" || krResult.status === "fulfilled") {
    await saveUniverseToStorage(
      usResult.status === "fulfilled" ? usResult.value : [],
      krResult.status === "fulfilled" ? krResult.value : []
    );
  }

  if (usResult.status === "fulfilled") {
    const progressRef = admin
      .firestore()
      .collection("system")
      .doc("collectionProgressUs");
    const progressSnapshot = await progressRef.get();
    if (progressSnapshot.exists) {
      // 유니버스 갱신이 완료된 초기 백필을 다시 0부터 돌리지 않게 한다.
      await progressRef.set(
        {
          total: usResult.value.length,
          universeUpdatedAt: Date.now(),
        },
        { merge: true }
      );
    } else {
      await progressRef.set({
        date: new Date().toISOString().slice(0, 10),
        cursor: 0,
        done: false,
        successCount: 0,
        failureCount: 0,
        isRunning: false,
        total: usResult.value.length,
        universeUpdatedAt: Date.now(),
      });
    }
  }

    return { ...summary, updatedAt: new Date().toISOString() };
  }
);

// ═══════════════════════════════════════════════════════════
// 4. 한투(KIS) API - 한국 종목 시세/재무정보
// ═══════════════════════════════════════════════════════════

const KIS_BASE_URL =
  process.env.KIS_ENV === "real"
    ? "https://openapi.koreainvestment.com:9443"
    : "https://openapivts.koreainvestment.com:29443";

// 토큰은 발급 후 24시간 유효 + 발급 자체에 횟수 제한이 있어서,
// Firestore에 캐싱해두고 만료 임박했을 때만 새로 발급받음
async function getKisAccessToken() {
  const db = admin.firestore();
  const tokenRef = db.collection("system").doc("kisToken");
  const cached = await tokenRef.get();

  if (cached.exists) {
    const { accessToken, expiresAt } = cached.data();
    // 만료 10분 전까지는 캐시된 토큰 재사용
    if (expiresAt > Date.now() + 10 * 60 * 1000) {
      return accessToken;
    }
  }

  const res = await fetchWithTimeout(`${KIS_BASE_URL}/oauth2/tokenP`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      grant_type: "client_credentials",
      appkey: process.env.KIS_APP_KEY,
      appsecret: process.env.KIS_APP_SECRET,
    }),
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`KIS 토큰 발급 실패 (${res.status}): ${text.slice(0, 200)}`);
  }

  const json = await res.json();
  const expiresAt = Date.now() + json.expires_in * 1000;

  await tokenRef.set({ accessToken: json.access_token, expiresAt });
  return json.access_token;
}

// 종목 하나의 현재가 + 재무정보 조회 (PER, PBR, EPS, BPS, 시가총액, 52주 고저가 등)
async function getKisStockQuote(ticker) {
  const accessToken = await getKisAccessToken();

  const url =
    `${KIS_BASE_URL}/uapi/domestic-stock/v1/quotations/inquire-price` +
    `?FID_COND_MRKT_DIV_CODE=J&FID_INPUT_ISCD=${ticker}`;

  const res = await fetchWithTimeout(url, {
    headers: {
      "content-type": "application/json; charset=utf-8",
      authorization: `Bearer ${accessToken}`,
      appkey: process.env.KIS_APP_KEY,
      appsecret: process.env.KIS_APP_SECRET,
      tr_id: "FHKST01010100",
      custtype: "P",
    },
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`KIS 시세조회 실패 (${res.status}): ${text.slice(0, 200)}`);
  }

  const json = await res.json();
  if (json.rt_cd !== "0") {
    throw new Error(`KIS 응답 오류: ${json.msg1}`);
  }

  const o = json.output;
  const industry = String(o.bstp_kor_isnm || "").trim() || null;
  return {
    ticker,
    industry,
    sector: classifyKrSector(industry),
    price: Number(o.stck_prpr), // 현재가
    per: Number(o.per) || null,
    pbr: Number(o.pbr) || null,
    eps: Number(o.eps) || null,
    bps: Number(o.bps) || null,
    marketCap: Number(o.hts_avls) || null, // 시가총액 (억원)
    high52w: Number(o.w52_hgpr) || null,
    low52w: Number(o.w52_lwpr) || null,
    volume: Number(o.acml_vol) || null,
  };
}

// ─── 테스트용 (화면에서 버튼으로 호출해서 확인) ────────────
exports.testKisStockQuote = functions.https.onCall(async (data, context) => {
  requireConfiguredAppCheck(context);
  requireAdmin(context);
  await enforceQuota(context, "test_kis_quote", 20, 60);
  const ticker = data?.ticker || "005930"; // 기본값: 삼성전자
  try {
    const result = await getKisStockQuote(ticker);
    return result;
  } catch (e) {
    throw new functions.https.HttpsError("internal", e.message);
  }
});

// ═══════════════════════════════════════════════════════════
// 5. 전체 시장 데이터 수집 (커서 기반 배치 처리)
// ═══════════════════════════════════════════════════════════

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function withKisWorkloadLease(workload, operation) {
  const ref = admin.firestore().collection("system").doc("kisWorkloadLease");
  const owner = `${workload}_${crypto.randomUUID()}`;
  const now = Date.now();
  const acquired = await admin.firestore().runTransaction(async (transaction) => {
    const snapshot = await transaction.get(ref);
    const current = snapshot.exists ? snapshot.data() : {};
    if (Number(current.lockedUntil || 0) > now) return false;
    transaction.set(
      ref,
      {
        owner,
        workload,
        lockedAt: now,
        lockedUntil: now + 10 * 60 * 1000,
      },
      { merge: true }
    );
    return true;
  });
  if (!acquired) {
    console.log(`KIS workload skipped (${workload}): another KIS job is active`);
    return { skipped: true, reason: "kis_workload_active" };
  }
  try {
    return await operation();
  } finally {
    await admin.firestore().runTransaction(async (transaction) => {
      const snapshot = await transaction.get(ref);
      if (snapshot.exists && snapshot.data().owner === owner) {
        transaction.set(
          ref,
          {
            owner: null,
            workload: null,
            lockedUntil: 0,
            releasedAt: Date.now(),
          },
          { merge: true }
        );
      }
    });
  }
}

// ─── 한국 종목 일봉(과거 가격) 조회 - 기술적지표 계산용 ────
async function getKisDailyHistory(ticker) {
  const accessToken = await getKisAccessToken();
  const today = new Date();
  const past = new Date();
  past.setDate(past.getDate() - 200); // 넉넉히 200일치 (지표 계산에 충분)

  const fmt = (d) => d.toISOString().slice(0, 10).replace(/-/g, "");

  const url =
    `${KIS_BASE_URL}/uapi/domestic-stock/v1/quotations/inquire-daily-itemchartprice` +
    `?FID_COND_MRKT_DIV_CODE=J&FID_INPUT_ISCD=${ticker}` +
    `&FID_INPUT_DATE_1=${fmt(past)}&FID_INPUT_DATE_2=${fmt(today)}` +
    `&FID_PERIOD_DIV_CODE=D&FID_ORG_ADJ_PRC=0`;

  const res = await fetchWithTimeout(url, {
    headers: {
      "content-type": "application/json; charset=utf-8",
      authorization: `Bearer ${accessToken}`,
      appkey: process.env.KIS_APP_KEY,
      appsecret: process.env.KIS_APP_SECRET,
      tr_id: "FHKST03010100",
      custtype: "P",
    },
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`KIS 일봉조회 실패 (${res.status}): ${text.slice(0, 200)}`);
  }
  const json = await res.json();
  const rows = json.output2 || [];
  // 과거→최근 순으로 정렬 (지표 계산 라이브러리는 시간순 배열을 기대함)
  return rows
    .map((r) => ({
      date: r.stck_bsop_date
        ? `${r.stck_bsop_date.slice(0, 4)}-${r.stck_bsop_date.slice(4, 6)}-${r.stck_bsop_date.slice(6, 8)}`
        : null,
      open: Number(r.stck_oprc),
      close: Number(r.stck_clpr),
      high: Number(r.stck_hgpr),
      low: Number(r.stck_lwpr),
      volume: Number(r.acml_vol),
    }))
    .filter((row) => row.date && row.close > 0)
    .reverse();
}

// ─── 미국 종목 재무정보 조회 - Finnhub ──────────────────────
async function getFinnhubFundamentals(ticker) {
  const apiKey = process.env.FINNHUB_API_KEY;
  const url = `https://finnhub.io/api/v1/stock/metric?symbol=${ticker}&metric=all&token=${apiKey}`;
  const res = await fetchWithTimeout(url);
  if (!res.ok) throw new Error(`Finnhub 재무정보 조회 실패 (${res.status})`);
  const json = await res.json();
  const m = json.metric || {};
  return {
    per: m.peBasicExclExtraTTM ?? null,
    forwardPer: m.forwardPE ?? null,
    peg: m.pegTTM ?? m.forwardPEG ?? null,
    pbr: m.pbAnnual ?? null,
    roe: m.roeTTM ?? null,
    roic: m.roicTTM ?? m.roiTTM ?? null,
    gpm: m.grossMarginTTM ?? null,
    opMargin: m.operatingMarginTTM ?? null,
    niMargin: m.netProfitMarginTTM ?? null,
    debtRatio: m["totalDebt/totalEquityAnnual"] ?? null,
    pfcf: m.pfcfShareTTM ?? m.pfcfShareAnnual ?? null,
    beta: m.beta ?? null,
    marketCap: m.marketCapitalization ?? null,
    high52w: m["52WeekHigh"] ?? null,
    low52w: m["52WeekLow"] ?? null,
  };
}

const FALLBACK_FINANCIAL_KEYS = [
  "peg", "currentRatio", "quickRatio", "roe", "roic", "gpm",
  "opMargin", "niMargin", "debtRatio", "pfcf", "beta",
];
const YAHOO_CACHE_MS = 30 * 60 * 1000;
const YAHOO_CACHE_VERSION = 2;

function yahooSymbolForStock(ticker, market, marketCategory) {
  if (market !== "kr") return String(ticker).toUpperCase();
  return `${String(ticker).padStart(6, "0")}.${marketCategory === "KOSDAQ" ? "KQ" : "KS"}`;
}

function yahooRaw(value) {
  const number = Number(value?.raw ?? value);
  return Number.isFinite(number) ? number : null;
}

async function getYahooFinanceMetrics(ticker, market, marketCategory) {
  const symbol = yahooSymbolForStock(ticker, market, marketCategory);
  const db = admin.firestore();
  const cacheRef = db.collection("externalMetricCache").doc(`yahoo_${symbol.replace(".", "_")}`);
  const cached = await cacheRef.get();
  const cachedData = cached.exists ? cached.data() : null;
  if (
    cachedData?.fetchedAt &&
    cachedData?.cacheVersion === YAHOO_CACHE_VERSION &&
    Date.now() - Number(cachedData.fetchedAt) < YAHOO_CACHE_MS
  ) {
    return { ...cachedData, cacheHit: true };
  }

  const url =
    `https://query2.finance.yahoo.com/v10/finance/quoteSummary/${encodeURIComponent(symbol)}` +
    "?modules=financialData,defaultKeyStatistics,summaryDetail";
  const response = await fetchWithTimeout(url, {
    headers: {
      "user-agent": "Mozilla/5.0 QuantStart/1.0",
      accept: "application/json",
    },
  });
  const json = response.ok ? await response.json() : null;
  const result = json?.quoteSummary?.result?.[0] || null;
  const f = result?.financialData || {};
  const k = result?.defaultKeyStatistics || {};
  const s = result?.summaryDetail || {};
  const percent = (value) => {
    const raw = yahooRaw(value);
    return raw == null ? null : +(raw * 100).toFixed(2);
  };
  const debtToEquity = yahooRaw(f.debtToEquity);
  let metrics = {
    peg: yahooRaw(k.pegRatio),
    currentRatio: yahooRaw(f.currentRatio) != null ? +(yahooRaw(f.currentRatio) * 100).toFixed(1) : null,
    quickRatio: yahooRaw(f.quickRatio) != null ? +(yahooRaw(f.quickRatio) * 100).toFixed(1) : null,
    roe: percent(f.returnOnEquity),
    roic: null,
    gpm: percent(f.grossMargins),
    opMargin: percent(f.operatingMargins),
    niMargin: percent(f.profitMargins),
    debtRatio: debtToEquity == null ? null : +(debtToEquity / 100).toFixed(4),
    pfcf: yahooRaw(k.priceToFreeCashflows),
    beta: yahooRaw(k.beta) ?? yahooRaw(s.beta),
  };
  // quoteSummary commonly requires a Yahoo session crumb. The fundamentals
  // timeseries endpoint is the read-only fallback and supplies auditable raw
  // balance-sheet values without exposing Yahoo calls to the browser.
  if (!result) {
    const period2 = Math.floor(Date.now() / 1000);
    const period1 = period2 - 800 * 24 * 60 * 60;
    const types = [
      "trailingPegRatio",
      "quarterlyCurrentAssets",
      "quarterlyCurrentLiabilities",
      "quarterlyInventory",
    ].join(",");
    const timeseriesUrl =
      `https://query1.finance.yahoo.com/ws/fundamentals-timeseries/v1/finance/timeseries/` +
      `${encodeURIComponent(symbol)}?symbol=${encodeURIComponent(symbol)}` +
      `&type=${types}&period1=${period1}&period2=${period2}`;
    const timeseriesResponse = await fetchWithTimeout(timeseriesUrl, {
      headers: { "user-agent": "Mozilla/5.0 QuantStart/1.0", accept: "application/json" },
    });
    if (!timeseriesResponse.ok) {
      throw new Error(`Yahoo Finance 조회 실패 (${timeseriesResponse.status})`);
    }
    const timeseriesJson = await timeseriesResponse.json();
    const series = timeseriesJson?.timeseries?.result || [];
    const latest = (type) => {
      const row = series.find((item) => {
        const metaTypes = Array.isArray(item?.meta?.type)
          ? item.meta.type
          : [item?.meta?.type];
        return metaTypes.includes(type);
      });
      const values = Array.isArray(row?.[type]) ? row[type] : [];
      return values.length ? yahooRaw(values.at(-1)?.reportedValue) : null;
    };
    const currentAssets = latest("quarterlyCurrentAssets");
    const currentLiabilities = latest("quarterlyCurrentLiabilities");
    const inventory = latest("quarterlyInventory") || 0;
    metrics = {
      ...metrics,
      peg: latest("trailingPegRatio"),
      currentRatio:
        currentAssets != null && currentLiabilities > 0
          ? +((currentAssets / currentLiabilities) * 100).toFixed(1)
          : null,
      quickRatio:
        currentAssets != null && currentLiabilities > 0
          ? +(((currentAssets - inventory) / currentLiabilities) * 100).toFixed(1)
          : null,
    };
  }
  const payload = {
    symbol,
    metrics,
    fetchedAt: Date.now(),
    asOf: new Date().toISOString(),
    source: "YAHOO",
    cacheVersion: YAHOO_CACHE_VERSION,
  };
  await cacheRef.set(payload, { merge: true });
  return payload;
}

function mergeMetricFallback(primary, fallback, primarySource, primaryBasis, fallbackAsOf) {
  const values = { ...(primary || {}) };
  const metricMetadata = {};
  for (const key of FALLBACK_FINANCIAL_KEYS) {
    if (values[key] != null) {
      metricMetadata[key] = {
        source: primarySource,
        metricBasis: primaryBasis[key] || "historical",
        asOf: primary?.year ? `${primary.year}-12-31` : null,
      };
    } else if (fallback?.[key] != null) {
      values[key] = fallback[key];
      metricMetadata[key] = {
        source: "YAHOO",
        metricBasis: key === "peg" ? "forward" : "ttm",
        asOf: fallbackAsOf,
      };
    }
  }
  return { values, metricMetadata };
}

const FCFF_HISTORY_CACHE_MS = 7 * 24 * 60 * 60 * 1000;
const FCFF_HISTORY_CACHE_VERSION = 3;
const VALUATION_RATE_CACHE_MS = 24 * 60 * 60 * 1000;

async function saveFcffHistory(market, ticker, payload) {
  await admin
    .firestore()
    .collection("fcffHistories")
    .doc(`${market}_${ticker}`)
    .set(
      {
        ...payload,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      },
      { merge: true }
    );
}

async function fetchDartAnnualReport(corpCode, year, fsDiv = "CFS") {
  const apiKey = process.env.DART_API_KEY;
  const url =
    `${DART_BASE}/fnlttSinglAcntAll.json?crtfc_key=${apiKey}` +
    `&corp_code=${corpCode}&bsns_year=${year}&reprt_code=11011&fs_div=${fsDiv}`;
  const response = await fetchWithTimeout(url);
  if (!response.ok) return null;
  const json = await response.json();
  return json.status === "000" && Array.isArray(json.list) ? json.list : null;
}

async function getDartFcffPackage(corpCode, ticker) {
  const cacheKey = `fcff_kr_${corpCode}`;
  const cached = await readExternalMetricCache(cacheKey, FCFF_HISTORY_CACHE_MS);
  if (
    cached?.history &&
    cached.cacheVersion === FCFF_HISTORY_CACHE_VERSION
  ) {
    return cached;
  }
  const currentYear = new Date().getFullYear();
  // Six balance-sheet observations produce five annual ΔNWC/FCFF points.
  const years = Array.from({ length: 6 }, (_item, index) => currentYear - 1 - index);
  const reports = await Promise.all(
    years.map(async (year) => {
      const consolidated = await fetchDartAnnualReport(corpCode, year, "CFS");
      const rows =
        consolidated || (await fetchDartAnnualReport(corpCode, year, "OFS"));
      return rows?.length ? normalizeDartAnnualReport(rows, year) : null;
    })
  );
  const normalized = reports
    .filter(Boolean)
    .sort((left, right) => left.year - right.year);
  const history = deriveFcffHistory(normalized);
  const payload = {
    market: "kr",
    ticker,
    source: "DART annual CFS (OFS fallback)",
    history,
    latestBalance: normalized.at(-1) || null,
    latestFcff: history.at(-1) || null,
    yearsRequested: years,
    cacheVersion: FCFF_HISTORY_CACHE_VERSION,
  };
  await writeExternalMetricCache(cacheKey, payload);
  await saveFcffHistory("kr", ticker, payload);
  return payload;
}

async function getFinnhubFcffPackage(ticker) {
  const normalizedTicker = String(ticker).toUpperCase();
  const cacheKey = `fcff_us_${normalizedTicker}`;
  const cached = await readExternalMetricCache(cacheKey, FCFF_HISTORY_CACHE_MS);
  if (
    cached?.history &&
    cached.cacheVersion === FCFF_HISTORY_CACHE_VERSION
  ) {
    return cached;
  }
  const apiKey = process.env.FINNHUB_API_KEY;
  const currentYear = new Date().getFullYear();
  const from = `${currentYear - 8}-01-01`;
  const to = `${currentYear}-12-31`;
  const url =
    "https://finnhub.io/api/v1/stock/financials-reported" +
    `?symbol=${encodeURIComponent(normalizedTicker)}&freq=annual` +
    `&from=${from}&to=${to}&token=${encodeURIComponent(apiKey)}`;
  const response = await fetchWithTimeout(url);
  if (!response.ok) {
    throw new Error(`Finnhub reported financials failed (${response.status})`);
  }
  const json = await response.json();
  const normalized = normalizeFinnhubAnnualReports(json?.data || []);
  const history = deriveFcffHistory(normalized);
  const payload = {
    market: "us",
    ticker: normalizedTicker,
    source: "FINNHUB / SEC annual filings",
    history,
    latestBalance: normalized.at(-1) || null,
    latestFcff: history.at(-1) || null,
    cacheVersion: FCFF_HISTORY_CACHE_VERSION,
  };
  await writeExternalMetricCache(cacheKey, payload);
  await saveFcffHistory("us", normalizedTicker, payload);
  return payload;
}

async function getValuationRiskInputs(market) {
  const normalizedMarket = market === "kr" ? "kr" : "us";
  const cacheKey = `valuation_rates_${normalizedMarket}`;
  const cached = await readExternalMetricCache(
    cacheKey,
    VALUATION_RATE_CACHE_MS
  );
  if (cached?.riskFreeRate != null) return cached;
  const seriesId =
    normalizedMarket === "kr" ? "IRLTLT01KRM156N" : "DGS10";
  const observation = await getLatestRaw(seriesId);
  if (!(Number(observation.value) > 0)) {
    throw new Error(`${seriesId} risk-free rate is unavailable`);
  }
  const configuredPremium =
    normalizedMarket === "kr"
      ? Number(process.env.KR_EQUITY_RISK_PREMIUM)
      : Number(process.env.US_EQUITY_RISK_PREMIUM);
  const payload = {
    market: normalizedMarket,
    riskFreeRate: Number(observation.value) / 100,
    riskFreeAsOf: observation.date,
    riskFreeSource: `FRED ${seriesId}`,
    equityRiskPremium:
      configuredPremium > 0
        ? configuredPremium
        : normalizedMarket === "kr"
          ? 0.06
          : 0.05,
    equityRiskPremiumSource:
      configuredPremium > 0
        ? "server configuration"
        : "conservative model default",
  };
  await writeExternalMetricCache(cacheKey, payload);
  return payload;
}

function isFinancialBusiness(stock = {}) {
  const classification = `${stock.industry || ""} ${stock.sector || ""}`;
  return /(은행|보험|증권|금융|카드|캐피탈|bank|insurance|financial services|capital markets|credit services)/i.test(
    classification
  );
}

async function getFinnhubQuote(ticker) {
  const apiKey = process.env.FINNHUB_API_KEY;
  const url = `https://finnhub.io/api/v1/quote?symbol=${ticker}&token=${apiKey}`;
  const res = await fetchWithTimeout(url);
  if (!res.ok) throw new Error(`Finnhub 시세조회 실패 (${res.status})`);
  const q = await res.json();
  return {
    price: q.c || null,
    dayHigh: q.h || null,
    dayLow: q.l || null,
    previousClose: q.pc || null,
  };
}

async function getFinnhubProfile(ticker) {
  const apiKey = process.env.FINNHUB_API_KEY;
  const url = `https://finnhub.io/api/v1/stock/profile2?symbol=${ticker}&token=${apiKey}`;
  const res = await fetchWithTimeout(url);
  if (!res.ok) throw new Error(`Finnhub 기업정보 조회 실패 (${res.status})`);
  const profile = await res.json();
  return {
    currency: profile.currency || "USD",
    exchange: profile.exchange || null,
    industry: profile.finnhubIndustry || null,
    marketCap: profile.marketCapitalization || null,
  };
}

// ─── CMF(Chaikin Money Flow) 직접 계산 ──────────────────────
// 라이브러리에 없어서 공식대로 직접 구현 (기간 20일 기준)
function calcCMF(history, period = 20) {
  if (history.length < period) return null;
  const recent = history.slice(-period);

  let sumMFV = 0;
  let sumVolume = 0;

  for (const h of recent) {
    const range = h.high - h.low;
    if (range === 0) continue;
    const moneyFlowMultiplier = ((h.close - h.low) - (h.high - h.close)) / range;
    const moneyFlowVolume = moneyFlowMultiplier * h.volume;
    sumMFV += moneyFlowVolume;
    sumVolume += h.volume;
  }

  if (sumVolume === 0) return null;
  return +(sumMFV / sumVolume).toFixed(3);
}

function calcVolumeAccumulationOscillator(history, shortPeriod = 5, longPeriod = 20) {
  if (history.length < longPeriod) return null;
  const values = history.map((row) => {
    const range = row.high - row.low;
    return range > 0
      ? (((row.close - row.low) - (row.high - row.close)) / range) * row.volume
      : 0;
  });
  const ema = (items, period) => {
    const alpha = 2 / (period + 1);
    return items.reduce((value, item, index) =>
      index === 0 ? item : item * alpha + value * (1 - alpha), 0);
  };
  const averageVolume =
    history.slice(-longPeriod).reduce((sum, row) => sum + row.volume, 0) / longPeriod;
  if (!averageVolume) return null;
  return +(((ema(values, shortPeriod) - ema(values, longPeriod)) / averageVolume) * 100).toFixed(2);
}

function calcFibonacciPosition(history) {
  if (history.length < 30) return {};
  const window = history.slice(-Math.min(252, history.length));
  const swingHigh = Math.max(...window.map((row) => row.high));
  const swingLow = Math.min(...window.map((row) => row.low));
  const range = swingHigh - swingLow;
  if (range <= 0) return {};
  const price = window.at(-1).close;
  const levels = {
    fib236: swingHigh - range * 0.236,
    fib382: swingHigh - range * 0.382,
    fib500: swingHigh - range * 0.5,
    fib618: swingHigh - range * 0.618,
  };
  const nearest = Object.entries(levels).sort(
    (a, b) => Math.abs(price - a[1]) - Math.abs(price - b[1])
  )[0];
  return {
    ...Object.fromEntries(Object.entries(levels).map(([key, value]) => [key, +value.toFixed(2)])),
    fibSwingHigh: swingHigh,
    fibSwingLow: swingLow,
    fibNearestLevel: nearest[0].replace("fib", ""),
    fibDistancePct: +((price / nearest[1] - 1) * 100).toFixed(2),
  };
}

// ─── 가격이력으로 기술적지표 계산 (공통) ────────────────────
function calcTechnicalIndicators(history) {
  if (!history || history.length < 30) return {}; // 데이터 너무 적으면 계산 skip

  const closes = history.map((h) => h.close);
  const highs = history.map((h) => h.high);
  const lows = history.map((h) => h.low);
  const volumes = history.map((h) => h.volume);

  const rsiArr = RSI.calculate({ values: closes, period: 14 });
  const macdArr = MACD.calculate({
    values: closes,
    fastPeriod: 12,
    slowPeriod: 26,
    signalPeriod: 9,
    SimpleMAOscillator: false,
    SimpleMASignal: false,
  });
  const adxArr = ADX.calculate({ high: highs, low: lows, close: closes, period: 14 });
  const cciArr = CCI.calculate({ high: highs, low: lows, close: closes, period: 20 });
  const obvArr = OBV.calculate({ close: closes, volume: volumes });
  const cmf = calcCMF(history, 20);
  const vaOscillator = calcVolumeAccumulationOscillator(history);
  const fibonacci = calcFibonacciPosition(history);
  const bbArr = BollingerBands.calculate({ values: closes, period: 20, stdDev: 2 });

  const last = (arr) => (arr.length ? arr[arr.length - 1] : null);
  const macdLast = last(macdArr);
  const adxLast = last(adxArr);

  // MACD 신호: 최근 2개 지점 비교해서 골든/데드크로스 판별
  let macdSignal = "중립";
  if (macdArr.length >= 2) {
    const prev = macdArr[macdArr.length - 2];
    const cur = macdArr[macdArr.length - 1];
    if (prev.MACD < prev.signal && cur.MACD > cur.signal) macdSignal = "골든크로스";
    else if (prev.MACD > prev.signal && cur.MACD < cur.signal) macdSignal = "데드크로스";
  }

  // OBV 추세: 최근 10개 기울기로 상승/횡보/하락 판단
  let obvTrend = "횡보";
  if (obvArr.length >= 10) {
    const recentSlice = obvArr.slice(-10);
    const diff = recentSlice[recentSlice.length - 1] - recentSlice[0];
    const scale = Math.abs(recentSlice[0]) || 1;
    if (diff / scale > 0.05) obvTrend = "상승";
    else if (diff / scale < -0.05) obvTrend = "하락";
  }

  const currentPrice = closes[closes.length - 1];
  const previousPrice = closes.at(-2);
  const sma20 =
    closes.slice(-20).reduce((sum, value) => sum + value, 0) /
    Math.min(20, closes.length);
  const sma60 =
    closes.slice(-60).reduce((sum, value) => sum + value, 0) /
    Math.min(60, closes.length);
  const averageVolume20 =
    volumes.slice(-20).reduce((sum, value) => sum + value, 0) /
    Math.min(20, volumes.length);
  const high52w = Math.max(...highs.slice(-252));
  const high52wGap = +(((currentPrice - high52w) / high52w) * 100).toFixed(2);

  // 볼린저밴드: 현재가가 밴드 안에서 어디쯤 있는지 0~1 사이로 표현 (0=하단, 1=상단, 0.5=중앙)
  const bbLast = last(bbArr);
 let bbPercentB = null;
  if (bbLast && bbLast.upper !== bbLast.lower) { // 0으로 나누기 방지 (변동성 0인 종목 있음)
    bbPercentB = +(((currentPrice - bbLast.lower) / (bbLast.upper - bbLast.lower)).toFixed(2));
  }

  return {
    rsi: last(rsiArr) != null ? +last(rsiArr).toFixed(1) : null,
    priceChangePct:
      previousPrice > 0
        ? +((currentPrice / previousPrice - 1) * 100).toFixed(2)
        : null,
    adx: adxLast ? +adxLast.adx.toFixed(1) : null,
    cci: last(cciArr) != null ? +last(cciArr).toFixed(1) : null,
    macd: macdLast?.MACD != null ? +macdLast.MACD.toFixed(4) : null,
    macdHistogram:
      macdLast?.histogram != null ? +macdLast.histogram.toFixed(4) : null,
    macdSignal,
    obvTrend,
    high52wGap,
    sma20Gap:
      sma20 > 0 ? +((currentPrice / sma20 - 1) * 100).toFixed(2) : null,
    sma60Gap:
      sma60 > 0 ? +((currentPrice / sma60 - 1) * 100).toFixed(2) : null,
    volumeRatio20:
      averageVolume20 > 0
        ? +(volumes.at(-1) / averageVolume20).toFixed(2)
        : null,
    cmf,
    vaOscillator,
    ...fibonacci,
    bbUpper: bbLast ? +bbLast.upper.toFixed(2) : null,
    bbLower: bbLast ? +bbLast.lower.toFixed(2) : null,
    bbPercentB, // 0 미만이면 하단 이탈(-2시그마 이탈에 해당), 1 초과면 상단 돌파
  };
}

// ─── 한국 종목 하나 전체 처리 (시세+지표+DART재무비율) ───────
async function collectOneKrStock(ticker, name, marketCategory = null) {
  const quote = await getKisStockQuote(ticker);
  await sleep(700); // KIS 시세와 일봉 호출 사이를 벌려 계정 단위 초당 제한을 지킨다.
  const history = await getKisDailyHistory(ticker);
  const technical = calcTechnicalIndicators(history);

  // DART 재무비율은 실패해도 KIS 데이터는 그대로 저장되게 별도로 격리
  let financials = {};
  try {
    const corp = await getDartCorpCode(ticker);
    if (corp) {
        const dartResult = await getDartFinancialRatios(corp.corpCode, quote.marketCap);
      if (dartResult) {
        financials = {
          gpm: dartResult.gpm,
          opMargin: dartResult.opMargin,
          niMargin: dartResult.niMargin,
            roe: dartResult.roe,
            debtRatio: dartResult.debtRatio,
            pfcf: dartResult.pfcf,
        };
      }
    }
  } catch (e) {
    console.error(`DART ${ticker} 재무비율 실패:`, e.message);
  }

  return {
    ticker, name, market: "kr", marketCategory,
    ...quote, ...technical, ...financials,
    pricePreview: history.slice(-120).map((row) => ({
      date: row.date,
      close: row.close,
      volume: row.volume,
    })),
    _history: history.slice(-1),
    updatedAt: Date.now(),
  };
}

// ─── 미국 종목 하나 전체 처리 (시세+재무+지표) ──────────────
async function collectOneUsStock(ticker, name, exchangeMic) {
  // 무료 Finnhub 키는 candle endpoint 접근이 제한되므로, 무료로 제공되는
  // 현재가와 기본 재무지표부터 수집한다.
  // Keep free-tier calls sequential to avoid a three-request burst per stock.
  const quote = await getFinnhubQuote(ticker);
  await sleep(1100);
  const fundamentals = await getFinnhubFundamentals(ticker);
  await sleep(1100);
  const profile = await getFinnhubProfile(ticker);
  const now = Date.now();
  return {
    ticker,
    name,
    market: "us",
    exchangeMic,
    ...fundamentals,
    ...profile,
    ...quote,
    priceUpdatedAt: now,
    fundamentalsUpdatedAt: now,
    profileUpdatedAt: now,
    updatedAt: now,
  };
}

// ─── 배치 하나 처리 + 진행 커서 관리 ────────────────────────
const KR_BATCH_SIZE = 10;
const US_BATCH_SIZE = 5; // Retained only for the inactive legacy implementation.

async function processNextBatchUnlocked() {
  const db = admin.firestore();
  const progressRef = db.collection("system").doc("collectionProgress");
  const progressSnap = await progressRef.get();

  const today = new Date().toISOString().slice(0, 10);
  let progress = progressSnap.exists ? progressSnap.data() : {};

  // 날짜가 바뀌었으면 처음부터 다시 시작
  if (progress.date !== today) {
    progress = { date: today, krCursor: 0, krDone: false };
  }

  // ─── 잠금장치: 이미 돌고 있으면 이번 실행은 건너뜀 ───
  const now = Date.now();
  if (progress.isRunning && now - (progress.lockedAt || 0) < 8 * 60 * 1000) {
    console.log("이전 배치가 아직 실행 중이라 이번 회차는 건너뜀");
    return progress;
  }
  progress.isRunning = true;
  progress.lockedAt = now;
  await progressRef.set(progress);

  const bucket = admin.storage().bucket();

  if (!progress.krDone) {
    const [file] = await bucket.file("stock-universe/kr.json").download();
    const krList = JSON.parse(file.toString());
    const batch = krList.slice(progress.krCursor, progress.krCursor + KR_BATCH_SIZE);

    for (const stock of batch) {
      try {
        const result = await collectOneKrStock(
          stock.ticker,
          stock.name,
          stock.marketCategory
        );
        const { _history, ...stockData } = result;
        await db.collection("stockData").doc(`kr_${stock.ticker}`).set(stockData);
        if (_history?.length) {
          await persistHistoricalPrices(
            "kr",
            stock.ticker,
            _history,
            "KIS",
            { incremental: true }
          );
        }
      } catch (e) {
        console.error(`KR ${stock.ticker} 실패:`, e.message);
      }
      await sleep(900);
    }

    progress.krCursor += batch.length;
    if (progress.krCursor >= krList.length) progress.krDone = true;
  }

  progress.isRunning = false; // 잠금 해제
  await progressRef.set(progress);
  return progress;
}

async function processNextBatch() {
  return withKisWorkloadLease("kr_stock_batch", processNextBatchUnlocked);
}

async function processUsBatchLegacy() {
  const db = admin.firestore();
  const progressRef = db.collection("system").doc("collectionProgressUs");
  const progressSnap = await progressRef.get();
  const today = new Date().toISOString().slice(0, 10);
  let progress = progressSnap.exists ? progressSnap.data() : {};

  if (!progress.date) {
    progress = {
      date: today,
      cursor: 0,
      done: false,
      successCount: 0,
      failureCount: 0,
    };
  }

  // 최초 전체 백필은 한 번만 수행한다. 완료 후에는 아래의 가격/재무/프로필
  // 독립 주기 수집기가 갱신하므로 날짜가 바뀌어도 전체를 다시 초기화하지 않는다.
  if (progress.done === true) {
    return { ...progress, mode: "maintenance" };
  }

  const now = Date.now();
  if (progress.isRunning && now - (progress.lockedAt || 0) < 8 * 60 * 1000) {
    return progress;
  }

  progress.isRunning = true;
  progress.lockedAt = now;
  await progressRef.set(progress);

  try {
    const bucket = admin.storage().bucket();
    const [file] = await bucket.file("stock-universe/us.json").download();
    const usList = JSON.parse(file.toString());
    const batch = usList.slice(progress.cursor, progress.cursor + US_BATCH_SIZE);

    for (const stock of batch) {
      try {
        const result = await collectOneUsStock(stock.ticker, stock.name, stock.exchangeMic);
        await db.collection("stockData").doc(`us_${stock.ticker}`).set(result);
        progress.successCount = (progress.successCount || 0) + 1;
      } catch (e) {
        progress.failureCount = (progress.failureCount || 0) + 1;
        console.error(`US ${stock.ticker} 실패:`, e.message);
      }
      progress.cursor += 1;
      await sleep(1100);
    }

    progress.total = usList.length;
    progress.done = progress.cursor >= usList.length;
    progress.lastRunAt = Date.now();
    console.log(
      `US batch progress ${progress.cursor}/${progress.total} ` +
      `(success=${progress.successCount || 0}, failure=${progress.failureCount || 0})`
    );
    return progress;
  } finally {
    progress.isRunning = false;
    await progressRef.set(progress);
  }
}

// Kept temporarily for rollout comparison only; it is not registered as a job.
void processUsBatchLegacy;

async function withFirestoreBatchLease(name, operation, leaseMs = 10 * 60 * 1000) {
  const db = admin.firestore();
  const ref = db.collection("system").doc(`batchLease_${name}`);
  const owner = `${name}_${crypto.randomUUID()}`;
  const now = Date.now();
  const acquired = await db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(ref);
    if (Number(snapshot.data()?.lockedUntil || 0) > now) return false;
    transaction.set(
      ref,
      {
        owner,
        name,
        lockedAt: now,
        lockedUntil: now + leaseMs,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      },
      { merge: true }
    );
    return true;
  });
  if (!acquired) return { skipped: true, reason: "batch_lease_active", name };
  try {
    return await operation();
  } finally {
    await db.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(ref);
      if (snapshot.data()?.owner === owner) {
        transaction.set(
          ref,
          {
            owner: null,
            lockedUntil: 0,
            releasedAt: Date.now(),
            updatedAt: admin.firestore.FieldValue.serverTimestamp(),
          },
          { merge: true }
        );
      }
    });
  }
}

function usInitialJobRef(db) {
  return db.collection("batchJobs").doc("usInitial");
}

async function loadDueUsInitialRetries(db, now, limit = 3) {
  const snapshot = await usInitialJobRef(db)
    .collection("retries")
    .where("status", "==", "pending")
    .limit(20)
    .get();
  return snapshot.docs
    .map((document) => ({ id: document.id, ...document.data() }))
    .filter((item) => Number(item.availableAtMs || 0) <= now)
    .sort(
      (left, right) =>
        Number(left.availableAtMs || 0) - Number(right.availableAtMs || 0)
    )
    .slice(0, limit);
}

async function enqueueUsInitialFailure(db, stock, error, previousAttempts = 0) {
  const retryRef = usInitialJobRef(db)
    .collection("retries")
    .doc(String(stock.ticker));
  const attempt = Math.max(0, Number(previousAttempts) || 0) + 1;
  const now = Date.now();
  const payload = {
    ticker: String(stock.ticker),
    name: stock.name || null,
    exchangeMic: stock.exchangeMic || null,
    attempts: attempt,
    lastError: String(error?.message || error).slice(0, 500),
  };
  if (attempt >= BATCH_SAFETY_POLICY.maxAttempts) {
    await db.runTransaction(async (transaction) => {
      transaction.set(
        usInitialJobRef(db).collection("deadLetters").doc(String(stock.ticker)),
        {
          ...payload,
          status: "dead_letter",
          failedAt: admin.firestore.FieldValue.serverTimestamp(),
          expiresAt: admin.firestore.Timestamp.fromMillis(
            now + 180 * 24 * 60 * 60 * 1000
          ),
        },
        { merge: true }
      );
      transaction.delete(retryRef);
    });
    return { retried: false, deadLettered: true };
  }
  const availableAtMs = now + retryDelayMs(attempt);
  await retryRef.set(
    {
      ...payload,
      status: "pending",
      availableAtMs,
      availableAt: admin.firestore.Timestamp.fromMillis(availableAtMs),
      lastAttemptAt: admin.firestore.FieldValue.serverTimestamp(),
      expiresAt: admin.firestore.Timestamp.fromMillis(
        now + 60 * 24 * 60 * 60 * 1000
      ),
    },
    { merge: true }
  );
  return { retried: true, deadLettered: false };
}

async function transitionUsInitialToMaintenance() {
  const db = admin.firestore();
  const ref = db.collection(COST_CONTROLS_REF[0]).doc(COST_CONTROLS_REF[1]);
  const maintenanceJobs = [
    "scheduledUsPriceCollection",
    "scheduledUsFundamentalCollection",
    "scheduledUsProfileCollection",
    "scheduledUsTechnicalCollection",
  ];
  return db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(ref);
    const current = normalizeCostControls(snapshot.exists ? snapshot.data() : {});
    if (!current.enabledJobs.includes("scheduledUsDataCollection")) {
      return { transitioned: false, reason: "initial_job_not_allowlisted" };
    }
    const enabledJobs = [
      ...new Set([
        ...current.enabledJobs.filter(
          (name) => name !== "scheduledUsDataCollection"
        ),
        ...maintenanceJobs,
      ]),
    ];
    transaction.set(
      ref,
      {
        pauseAllScheduled: false,
        enabledJobs,
        reason: "US initial backfill complete; maintenance cadence activated.",
        transitionedAt: admin.firestore.FieldValue.serverTimestamp(),
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      },
      { merge: true }
    );
    return { transitioned: true, enabledJobs };
  });
}

async function processUsBatchUnlocked() {
  const startedAt = Date.now();
  const db = admin.firestore();
  const progressRef = db.collection("system").doc("collectionProgressUs");
  const progressSnapshot = await progressRef.get();
  const today = new Date().toISOString().slice(0, 10);
  const progress = progressSnapshot.exists ? progressSnapshot.data() : {};
  if (progress.done === true) return { ...progress, mode: "maintenance" };
  if (progress.dailyDate !== today) {
    progress.dailyDate = today;
    progress.dailyProcessed = 0;
  }

  const batchSize = Math.max(
    1,
    Math.min(
      US_INITIAL_POLICY.maxBatchSize,
      Number(progress.batchSize) || US_INITIAL_POLICY.batchSize
    )
  );
  const dailyLimit = Math.max(
    batchSize,
    Math.min(
      US_INITIAL_POLICY.maxDailyLimit,
      Number(progress.dailyLimit) || US_INITIAL_POLICY.dailyLimit
    )
  );
  const dailyCapacity = dailyLimit - Number(progress.dailyProcessed || 0);
  if (dailyCapacity <= 0) {
    return { ...progress, status: "daily_limit_reached", dailyLimit };
  }

  const [file] = await admin
    .storage()
    .bucket()
    .file("stock-universe/us.json")
    .download();
  const universe = JSON.parse(file.toString("utf8"));
  const universeByTicker = new Map(
    universe.map((stock) => [String(stock.ticker), stock])
  );
  const effectiveSize = Math.min(batchSize, dailyCapacity);
  const retryItems = await loadDueUsInitialRetries(
    db,
    startedAt,
    Math.min(3, effectiveSize)
  );
  const retryStocks = retryItems
    .map((item) => ({
      ...(universeByTicker.get(String(item.ticker)) || item),
      isRetry: true,
      retryAttempts: Number(item.attempts) || 0,
    }))
    .filter((stock) => stock.ticker);
  const cursorStart = Number(progress.cursor) || 0;
  const regularStocks = universe
    .slice(cursorStart, cursorStart + effectiveSize - retryStocks.length)
    .map((stock) => ({ ...stock, isRetry: false, retryAttempts: 0 }));
  const workItems = [...retryStocks, ...regularStocks];
  const stats = {
    attempted: 0,
    succeeded: 0,
    failed: 0,
    consecutiveFailures: 0,
    retried: 0,
    deadLettered: 0,
    regularProcessed: 0,
  };
  let stopReason = null;

  for (const stock of workItems) {
    if (
      stats.attempted % 5 === 0 &&
      !(await scheduledJobIsEnabled("scheduledUsDataCollection"))
    ) {
      stopReason = "administrator_kill_switch";
      break;
    }
    stats.attempted += 1;
    if (!stock.isRetry) stats.regularProcessed += 1;
    try {
      const result = await collectOneUsStock(
        stock.ticker,
        stock.name,
        stock.exchangeMic
      );
      await db
        .collection("stockData")
        .doc(`us_${stock.ticker}`)
        .set(result, { merge: true });
      if (stock.isRetry) {
        await usInitialJobRef(db)
          .collection("retries")
          .doc(String(stock.ticker))
          .delete();
      }
      stats.succeeded += 1;
      stats.consecutiveFailures = 0;
    } catch (error) {
      stats.failed += 1;
      stats.consecutiveFailures += 1;
      const queued = await enqueueUsInitialFailure(
        db,
        stock,
        error,
        stock.retryAttempts
      );
      if (queued.retried) stats.retried += 1;
      if (queued.deadLettered) stats.deadLettered += 1;
      console.error(`US ${stock.ticker} failed:`, error.message);
    }
    const circuit = shouldOpenCircuit(stats);
    if (circuit.open) {
      stopReason = circuit.reason;
      await disableScheduledJob("scheduledUsDataCollection", circuit.reason);
      break;
    }
    await sleep(1100);
  }

  progress.cursor = cursorStart + stats.regularProcessed;
  progress.dailyProcessed =
    Number(progress.dailyProcessed || 0) + stats.attempted;
  progress.successCount = Number(progress.successCount || 0) + stats.succeeded;
  progress.failureCount = Number(progress.failureCount || 0) + stats.failed;
  progress.total = universe.length;
  progress.batchSize = batchSize;
  progress.dailyLimit = dailyLimit;
  progress.lastRunAt = Date.now();
  const pendingRetries = await usInitialJobRef(db)
    .collection("retries")
    .count()
    .get();
  progress.done =
    progress.cursor >= universe.length && pendingRetries.data().count === 0;
  const finishedAt = Date.now();
  const metrics = buildRunMetrics({
    startedAt,
    finishedAt,
    requested: workItems.length,
    processed: stats.attempted,
    succeeded: stats.succeeded,
    failed: stats.failed,
    retried: stats.retried,
    deadLettered: stats.deadLettered,
    externalCalls: stats.attempted * 3,
    memoryMiB: 512,
    status: stopReason ? "stopped" : "success",
    stopReason,
  });
  const jobRef = usInitialJobRef(db);
  const runRef = jobRef.collection("runs").doc();
  await db.runTransaction(async (transaction) => {
    transaction.set(
      progressRef,
      {
        ...progress,
        isRunning: false,
        lockedAt: null,
        lastRunMetrics: metrics,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      },
      { merge: true }
    );
    transaction.set(
      jobRef,
      {
        status: progress.done ? "complete" : stopReason ? "stopped" : "healthy",
        lastRunMetrics: metrics,
        retryQueueCount: pendingRetries.data().count,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      },
      { merge: true }
    );
    transaction.set(runRef, {
      ...metrics,
      cursorStart,
      cursorEnd: progress.cursor,
      dailyProcessed: progress.dailyProcessed,
      startedAt: admin.firestore.Timestamp.fromMillis(startedAt),
      finishedAt: admin.firestore.Timestamp.fromMillis(finishedAt),
      expiresAt: admin.firestore.Timestamp.fromMillis(
        finishedAt + 90 * 24 * 60 * 60 * 1000
      ),
    });
  });
  const transition = progress.done
    ? await transitionUsInitialToMaintenance()
    : null;
  return {
    ...progress,
    ...metrics,
    retryQueueCount: pendingRetries.data().count,
    transition,
  };
}

async function processUsBatch() {
  return withFirestoreBatchLease("us_initial", processUsBatchUnlocked);
}

async function callFinnhubWithRetry(operation, attempts = 2) {
  let lastError;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      lastError = error;
      if (attempt + 1 < attempts) await sleep(1500 * (attempt + 1));
    }
  }
  throw lastError;
}

async function processUsMaintenanceBatch(task) {
  const config = US_TASK_CONFIG[task];
  if (!config) throw new Error(`Unknown US maintenance task: ${task}`);
  const db = admin.firestore();
  const initialSnapshot = await db
    .collection("system")
    .doc("collectionProgressUs")
    .get();
  if (initialSnapshot.data()?.done !== true) {
    return {
      task,
      waitingForInitialBackfill: true,
      initialCursor: Number(initialSnapshot.data()?.cursor) || 0,
      initialTotal: Number(initialSnapshot.data()?.total) || 0,
    };
  }

  const progressRef = db
    .collection("system")
    .doc(`collectionProgressUs_${task}`);
  const progressSnapshot = await progressRef.get();
  const cycleId = usCycleIdForTask(task);
  let progress = progressSnapshot.exists ? progressSnapshot.data() : {};
  if (progress.cycleId !== cycleId) {
    progress = {
      task,
      cadence: config.cadence,
      cycleId,
      cursor: 0,
      done: false,
      successCount: 0,
      failureCount: 0,
      failedTickers: [],
    };
  }
  if (progress.done === true) return progress;
  const now = Date.now();
  if (progress.isRunning && now - Number(progress.lockedAt || 0) < 8 * 60 * 1000) {
    return progress;
  }
  progress.isRunning = true;
  progress.lockedAt = now;
  await progressRef.set(progress);

  try {
    const [file] = await admin
      .storage()
      .bucket()
      .file("stock-universe/us.json")
      .download();
    const universe = JSON.parse(file.toString("utf8"));
    const batch = universe.slice(
      progress.cursor,
      progress.cursor + config.batchSize
    );
    for (const stock of batch) {
      try {
        let update;
        const updatedAt = Date.now();
        if (task === "price") {
          update = {
            ...(await callFinnhubWithRetry(() => getFinnhubQuote(stock.ticker))),
            priceUpdatedAt: updatedAt,
            updatedAt,
          };
        } else if (task === "fundamentals") {
          update = {
            ...(await callFinnhubWithRetry(() =>
              getFinnhubFundamentals(stock.ticker)
            )),
            fundamentalsUpdatedAt: updatedAt,
            updatedAt,
          };
        } else {
          update = {
            ...(await callFinnhubWithRetry(() => getFinnhubProfile(stock.ticker))),
            profileUpdatedAt: updatedAt,
            updatedAt,
          };
        }
        await db
          .collection("stockData")
          .doc(`us_${stock.ticker}`)
          .set(
            {
              ticker: stock.ticker,
              name: stock.name,
              market: "us",
              exchangeMic: stock.exchangeMic,
              ...update,
            },
            { merge: true }
          );
        progress.successCount = Number(progress.successCount || 0) + 1;
      } catch (error) {
        progress.failureCount = Number(progress.failureCount || 0) + 1;
        progress.failedTickers = [
          ...(progress.failedTickers || []).slice(-49),
          stock.ticker,
        ];
        console.error(`US ${task} ${stock.ticker} failed:`, error.message);
      }
      progress.cursor += 1;
      await sleep(1100);
    }
    progress.total = universe.length;
    progress.done = progress.cursor >= universe.length;
    progress.lastRunAt = Date.now();
    console.log(
      `US ${task} progress ${progress.cursor}/${progress.total} ` +
        `(cycle=${cycleId}, success=${progress.successCount || 0}, ` +
        `failure=${progress.failureCount || 0})`
    );
    return progress;
  } finally {
    progress.isRunning = false;
    await progressRef.set(progress);
  }
}

async function processUsTechnicalBatchUnlocked() {
  const db = admin.firestore();
  const initialSnapshot = await db
    .collection("system")
    .doc("collectionProgressUs")
    .get();
  if (initialSnapshot.data()?.done !== true) {
    return {
      task: "technical",
      waitingForInitialBackfill: true,
      initialCursor: Number(initialSnapshot.data()?.cursor) || 0,
      initialTotal: Number(initialSnapshot.data()?.total) || 0,
    };
  }
  const config = US_TASK_CONFIG.technical;
  const cycleId = usCycleIdForTask("technical");
  const progressRef = db
    .collection("system")
    .doc("collectionProgressUs_technical");
  const snapshot = await progressRef.get();
  let progress = snapshot.exists ? snapshot.data() : {};
  if (progress.cycleId !== cycleId) {
    progress = {
      task: "technical",
      cadence: config.cadence,
      cycleId,
      cursor: 0,
      done: false,
      successCount: 0,
      failureCount: 0,
      failedTickers: [],
    };
  }
  if (progress.done === true) return progress;

  const [file] = await admin
    .storage()
    .bucket()
    .file("stock-universe/us.json")
    .download();
  const universe = JSON.parse(file.toString("utf8"));
  const batch = universe.slice(
    Number(progress.cursor) || 0,
    (Number(progress.cursor) || 0) + config.batchSize
  );
  for (const stock of batch) {
    if (!(await scheduledJobIsEnabled("scheduledUsTechnicalCollection"))) {
      return { ...progress, stopped: true, reason: "administrator_kill_switch" };
    }
    try {
      const rows = await fetchYahooDailyOhlcv(stock.ticker, "1y");
      if (rows.length < 60) {
        throw new Error(`Insufficient Yahoo OHLCV history (${rows.length})`);
      }
      const technical = calcTechnicalIndicators(rows);
      await db
        .collection("stockData")
        .doc(`us_${stock.ticker}`)
        .set(
          {
            ...technical,
            pricePreview: rows.slice(-120).map((row) => ({
              date: row.date,
              close: row.close,
              volume: row.volume,
            })),
            technicalSource: "Yahoo Finance chart (server-side)",
            technicalBasis: "adjusted daily OHLCV",
            technicalUpdatedAt: admin.firestore.FieldValue.serverTimestamp(),
            updatedAt: Date.now(),
          },
          { merge: true }
        );
      progress.successCount = Number(progress.successCount || 0) + 1;
    } catch (error) {
      progress.failureCount = Number(progress.failureCount || 0) + 1;
      progress.failedTickers = [
        ...(progress.failedTickers || []).slice(-99),
        { ticker: stock.ticker, error: error.message.slice(0, 180) },
      ];
      console.warn(`US technical ${stock.ticker} failed:`, error.message);
    }
    progress.cursor = Number(progress.cursor || 0) + 1;
    await sleep(900);
  }
  progress.total = universe.length;
  progress.done = progress.cursor >= universe.length;
  progress.lastRunAt = Date.now();
  await progressRef.set(
    {
      ...progress,
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    },
    { merge: true }
  );
  await db.collection("system").doc("screenerMetadata").set(
    { metadataVersion: 0, generatedAtMs: 0 },
    { merge: true }
  );
  return progress;
}

async function processUsTechnicalBatch() {
  return withFirestoreBatchLease(
    "us_technical",
    processUsTechnicalBatchUnlocked
  );
}

function standardDeviation(values) {
  if (values.length < 2) return null;
  const average = values.reduce((sum, value) => sum + value, 0) / values.length;
  return Math.sqrt(
    values.reduce((sum, value) => sum + (value - average) ** 2, 0) /
      (values.length - 1)
  );
}

async function collectKrWeatherInputs() {
  const [kospiRows, usdKrwRows] = await Promise.all([
    fetchYahooDailyCloses("^KS11", "1y"),
    fetchYahooDailyCloses("KRW=X", "3mo"),
  ]);
  if (kospiRows.length < 200) {
    throw new Error("KOSPI 200거래일 가격 이력이 부족합니다.");
  }
  const kospiLatest = kospiRows.at(-1);
  const movingAverage200 =
    kospiRows.slice(-200).reduce((sum, row) => sum + row.close, 0) / 200;
  const returns20 = kospiRows.slice(-21).slice(1).map((row, index) =>
    row.close / kospiRows.slice(-21)[index].close - 1
  );
  const volatility = standardDeviation(returns20);
  const fxLatest = usdKrwRows.at(-1);
  const fxPrevious = usdKrwRows.at(-21);
  return {
    values: {
      kospiTrendGap: +((kospiLatest.close / movingAverage200 - 1) * 100).toFixed(2),
      kospiVolatility20:
        volatility == null ? null : +(volatility * Math.sqrt(252) * 100).toFixed(2),
      usdKrwChange20:
        fxLatest && fxPrevious
          ? +((fxLatest.close / fxPrevious.close - 1) * 100).toFixed(2)
          : null,
    },
    dates: {
      kospiTrendGap: kospiLatest.date,
      kospiVolatility20: kospiLatest.date,
      usdKrwChange20: fxLatest?.date || null,
    },
    sources: {
      kospiTrendGap: "Yahoo Finance ^KS11 일봉 / 200일 이동평균",
      kospiVolatility20: "Yahoo Finance ^KS11 일봉 / 20일 연환산 실현변동성",
      usdKrwChange20: "Yahoo Finance KRW=X / 20거래일 변화율",
    },
    asOf: new Date().toISOString(),
  };
}

function koreaDateText(date = new Date()) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Seoul",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

async function fetchTextWithTimeout(url, timeoutMs = 15000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchWithTimeout(url, {
      headers: {
        Accept: "text/html,application/json",
        "User-Agent": "Mozilla/5.0 (compatible; QuantStart/1.0)",
      },
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`${response.status} ${response.statusText}`);
    return response.text();
  } finally {
    clearTimeout(timer);
  }
}

async function fetchFredReleaseEvents(fromDate, toDate, now) {
  if (!process.env.FRED_API_KEY) throw new Error("FRED_API_KEY is missing");
  const groups = await Promise.all(
    US_RELEASES.map(async (release) => {
      const url =
        "https://api.stlouisfed.org/fred/release/dates" +
        `?release_id=${release.releaseId}` +
        `&api_key=${encodeURIComponent(process.env.FRED_API_KEY)}` +
        "&file_type=json&include_release_dates_with_no_data=true" +
        `&realtime_start=${fromDate}&realtime_end=${toDate}` +
        "&sort_order=asc";
      const response = await fetchWithTimeout(url);
      if (!response.ok) {
        throw new Error(`FRED release ${release.releaseId}: ${response.status}`);
      }
      const json = await response.json();
      return (json.release_dates || []).map((row) =>
        createEvent({
          id: `fred-${release.releaseId}-${row.date}`,
          country: "US",
          name: release.name,
          date: row.date,
          time: release.time,
          timeZone: "America/New_York",
          importance: release.importance,
          source: "FRED 공식 경제지표 발표일정",
          sourceUrl: `https://fred.stlouisfed.org/releases/${release.releaseId}`,
          timePrecision: "standard",
          now,
        })
      );
    })
  );
  return groups.flat();
}

async function collectEconomicCalendar(now = Date.now()) {
  const today = koreaDateText(new Date(now));
  const from = new Date(`${today}T00:00:00+09:00`);
  const to = new Date(from);
  to.setUTCDate(to.getUTCDate() + 8);
  const toDate = koreaDateText(to);
  const currentMonth = today.slice(0, 7);
  const nextMonthDate = new Date(`${currentMonth}-15T00:00:00+09:00`);
  nextMonthDate.setUTCMonth(nextMonthDate.getUTCMonth() + 1);
  const nextMonth = koreaDateText(nextMonthDate).slice(0, 7);
  const year = Number(today.slice(0, 4));
  const requests = await Promise.allSettled([
    fetchFredReleaseEvents(today, toDate, now),
    Promise.all(
      [...new Set([currentMonth, nextMonth])].map((month) =>
        fetchTextWithTimeout(
          `https://www.bok.or.kr/portal/stats/statsPublictSchdul/listCldr.do?date=${month}&menuNo=200775`
        )
      )
    ).then((pages) => pages.flatMap((html) => parseBokStatisticsCalendar(html, now))),
    fetchTextWithTimeout(
      "https://www.bok.or.kr/portal/singl/crncyPolicyDrcMtg/listYear.do?menuNo=200755&mtgSe=A"
    ).then((html) => parseBokPolicyCalendar(html, year, now)),
    fetchTextWithTimeout(
      "https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm"
    ).then((html) => parseFomcCalendar(html, year, now)),
  ]);
  const sourceNames = ["FRED", "BOK_STATS", "BOK_RATE", "FED_FOMC"];
  const sourceStatus = Object.fromEntries(
    requests.map((result, index) => [
      sourceNames[index],
      result.status === "fulfilled"
        ? { ok: true, count: result.value.length }
        : { ok: false, error: result.reason?.message || "unknown error" },
    ])
  );
  const succeeded = requests.filter((result) => result.status === "fulfilled");
  if (!succeeded.length) {
    throw new Error("모든 경제 일정 소스 조회에 실패했습니다.");
  }
  const events = mergeCalendarEvents(
    [
      ...succeeded.map((result) => result.value),
      createOptionExpirations(today, 2, now),
    ],
    from.toISOString(),
    to.toISOString()
  );
  return {
    events,
    window: { from: from.toISOString(), to: to.toISOString() },
    sourceStatus,
    refreshedAt: new Date(now).toISOString(),
  };
}

async function refreshEconomicDashboardCache() {
  const db = admin.firestore();
  const ref = db.collection("publicDashboard").doc("economic");
  const previousSnapshot = await ref.get();
  const previous = previousSnapshot.exists ? previousSnapshot.data() : {};
  const now = Date.now();
  const [usResult, krResult, calendarResult] = await Promise.allSettled([
    collectUsMarketIndicators(),
    collectKrWeatherInputs(),
    collectEconomicCalendar(now),
  ]);
  const update = {
    refreshedAt: new Date(now).toISOString(),
    updatedAt: admin.firestore.FieldValue.serverTimestamp(),
  };
  if (usResult.status === "fulfilled") {
    const data = usResult.value;
    update.usWeather = calculateEconomicWeather({
      market: "us",
      values: data,
      dates: data.dates,
      staleKeys: Object.entries(data.stale || {})
        .filter(([, stale]) => stale)
        .map(([key]) => key),
      previousScore: previous.usWeather?.score,
      asOf: data.asOf,
    });
  }
  if (krResult.status === "fulfilled") {
    update.krWeather = {
      ...calculateEconomicWeather({
        market: "kr",
        values: krResult.value.values,
        dates: krResult.value.dates,
        previousScore: previous.krWeather?.score,
        asOf: krResult.value.asOf,
      }),
      sources: krResult.value.sources,
    };
  }
  if (calendarResult.status === "fulfilled") {
    update.calendar = calendarResult.value;
  }
  const successfulSections = [
    usResult.status === "fulfilled" && "usWeather",
    krResult.status === "fulfilled" && "krWeather",
    calendarResult.status === "fulfilled" && "calendar",
  ].filter(Boolean);
  if (!successfulSections.length) {
    throw new Error("경제 대시보드의 모든 데이터 소스가 실패했습니다.");
  }
  update.refreshStatus = {
    successfulSections,
    failedSections: [
      usResult.status === "rejected" && {
        section: "usWeather",
        error: usResult.reason?.message,
      },
      krResult.status === "rejected" && {
        section: "krWeather",
        error: krResult.reason?.message,
      },
      calendarResult.status === "rejected" && {
        section: "calendar",
        error: calendarResult.reason?.message,
      },
    ].filter(Boolean),
  };
  await ref.set(update, { merge: true });
  return { status: "updated", ...update.refreshStatus };
}

exports.getEconomicDashboard = functions.https.onCall(
  { timeoutSeconds: 20, memory: "256MiB", maxInstances: 5 },
  async (_data, context) => {
    requireConfiguredAppCheck(context);
    await enforceQuota(context, "economic_dashboard", 60, 60);
    const snapshot = await admin
      .firestore()
      .collection("publicDashboard")
      .doc("economic")
      .get();
    if (!snapshot.exists) {
      return {
        available: false,
        message: "경제 날씨 캐시를 준비 중입니다.",
        usWeather: null,
        krWeather: null,
        calendar: { events: [] },
      };
    }
    const data = sanitizeForJson(snapshot.data());
    const now = Date.now();
    return {
      available: Boolean(data.usWeather || data.krWeather),
      ...data,
      calendar: {
        ...(data.calendar || {}),
        events: (data.calendar?.events || []).map((event) => ({
          ...event,
          status:
            new Date(event.scheduledAt).getTime() <= now
              ? "released"
              : "upcoming",
        })),
      },
    };
  }
);

const SCHEDULED_TASK_RUNNERS = {
  scheduledDataCollection: () => processNextBatch(),
  scheduledUsDataCollection: () => processUsBatch(),
  scheduledUsPriceCollection: () => processUsMaintenanceBatch("price"),
  scheduledUsFundamentalCollection: () =>
    processUsMaintenanceBatch("fundamentals"),
  scheduledUsProfileCollection: () => processUsMaintenanceBatch("profile"),
  scheduledUsTechnicalCollection: () => processUsTechnicalBatch(),
  scheduledDowJonesConstituentSync: () => syncDowJonesConstituents(),
  scheduledKrIndustrySync: () => syncKrIndustryUniverseBatch(20),
  scheduledKospi200UniverseRestore: () => processKospi200UniverseChunk(3),
  scheduledPointInTimeSnapshots: () => captureCurrentPointInTimeState(),
  scheduledKospi200DataBackfill: () => processNextKospi200DataBackfill(),
  scheduledOfficialLifecycleSync: () => syncOfficialKospi200Lifecycles(5),
  scheduledEconomicDashboardRefresh: () => refreshEconomicDashboardCache(),
};

async function recordScheduledRun({
  taskName,
  leaseId,
  startedAt,
  finishedAt,
  status,
  result = null,
  error = null,
}) {
  const db = admin.firestore();
  const durationMs = Math.max(0, finishedAt - startedAt);
  await db.collection("batchRuns").add({
    taskName,
    leaseId,
    status,
    startedAt: admin.firestore.Timestamp.fromMillis(startedAt),
    finishedAt: admin.firestore.Timestamp.fromMillis(finishedAt),
    durationMs,
    estimatedGbSeconds: +((durationMs / 1000) * 1).toFixed(3),
    result: result ? sanitizeForJson(result) : null,
    error: error ? String(error).slice(0, 500) : null,
    expiresAt: admin.firestore.Timestamp.fromMillis(
      finishedAt + 30 * 24 * 60 * 60 * 1000
    ),
    createdAt: admin.firestore.FieldValue.serverTimestamp(),
  });
}

async function finishDispatcherLease({
  stateRef,
  leaseId,
  taskName,
  status,
  finishedAt,
  message = null,
}) {
  await admin.firestore().runTransaction(async (transaction) => {
    const snapshot = await transaction.get(stateRef);
    if (!snapshot.exists || snapshot.data().leaseId !== leaseId) return;
    const update = {
      running: null,
      leaseId: null,
      lockedAt: null,
      lastResult: { taskName, status, message, at: finishedAt },
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    };
    if (status === "success") {
      update[`lastRunAt.${taskName}`] = finishedAt;
    }
    transaction.set(stateRef, update, { merge: true });
  });
}

async function dispatchScheduledMaintenance() {
  const controls = await loadCostControls();
  if (
    controls.environmentHardPause === true ||
    controls.pauseAllScheduled !== false
  ) {
    return { status: "paused", source: controls.source };
  }
  const db = admin.firestore();
  const stateRef = db.collection("system").doc("scheduledDispatcher");
  const now = Date.now();
  const leaseId = crypto.randomUUID();
  const acquisition = await db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(stateRef);
    const state = snapshot.exists ? snapshot.data() : {};
    if (state.running && now - Number(state.lockedAt || 0) < 10 * 60 * 1000) {
      return { status: "busy", taskName: state.running };
    }
    const taskName = chooseScheduledTask({
      enabledJobs: controls.enabledJobs,
      lastRunAt: state.lastRunAt || {},
      now,
    });
    if (!taskName) return { status: "nothing_due" };
    transaction.set(
      stateRef,
      {
        running: taskName,
        leaseId,
        lockedAt: now,
        [`lastAttemptAt.${taskName}`]: now,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      },
      { merge: true }
    );
    return { status: "acquired", taskName };
  });
  if (acquisition.status !== "acquired") return acquisition;
  const { taskName } = acquisition;

  const latestControls = await loadCostControls();
  if (
    latestControls.environmentHardPause === true ||
    latestControls.pauseAllScheduled !== false ||
    !latestControls.enabledJobs.includes(taskName)
  ) {
    await finishDispatcherLease({
      stateRef,
      leaseId,
      taskName,
      status: "cancelled",
      finishedAt: Date.now(),
      message: "cost_controls_changed",
    });
    return { status: "cancelled", taskName, reason: "cost_controls_changed" };
  }

  try {
    const result = await SCHEDULED_TASK_RUNNERS[taskName]();
    const completedAt = Date.now();
    await finishDispatcherLease({
      stateRef,
      leaseId,
      taskName,
      status: "success",
      finishedAt: completedAt,
    });
    await recordScheduledRun({
      taskName,
      leaseId,
      startedAt: now,
      finishedAt: completedAt,
      status: "success",
      result,
    });
    return { status: "success", taskName, result };
  } catch (error) {
    const failedAt = Date.now();
    await finishDispatcherLease({
      stateRef,
      leaseId,
      taskName,
      status: "failed",
      finishedAt: failedAt,
      message: error.message,
    });
    await recordScheduledRun({
      taskName,
      leaseId,
      startedAt: now,
      finishedAt: failedAt,
      status: "failed",
      error: error.message,
    });
    throw error;
  }
}

exports.scheduledMaintenanceDispatcher = onSchedule(
  {
    schedule: "17 * * * *",
    timeZone: "UTC",
    timeoutSeconds: 300,
    memory: "1GiB",
    maxInstances: 1,
  },
  async () => {
    const result = await dispatchScheduledMaintenance();
    console.log("scheduledMaintenanceDispatcher", result);
    return result;
  }
);

exports.getUsCollectionStatus = functions.https.onCall(
  { timeoutSeconds: 30, memory: "256MiB" },
  async (_data, context) => {
    requireConfiguredAppCheck(context);
    await enforceQuota(context, "us_collection_status", 20, 60);
    const db = admin.firestore();
    const [
      progressSnapshot,
      priceSnapshot,
      fundamentalsSnapshot,
      profileSnapshot,
      technicalSnapshot,
      dowSnapshot,
      stockCountSnapshot,
      initialRetryCount,
      initialDeadLetterCount,
    ] = await Promise.all([
      db.collection("system").doc("collectionProgressUs").get(),
      db.collection("system").doc("collectionProgressUs_price").get(),
      db.collection("system").doc("collectionProgressUs_fundamentals").get(),
      db.collection("system").doc("collectionProgressUs_profile").get(),
      db.collection("system").doc("collectionProgressUs_technical").get(),
      db.collection("system").doc("dowJonesConstituents").get(),
      db.collection("stockData").where("market", "==", "us").count().get(),
      db
        .collection("batchJobs")
        .doc("usInitial")
        .collection("retries")
        .count()
        .get(),
      db
        .collection("batchJobs")
        .doc("usInitial")
        .collection("deadLetters")
        .count()
        .get(),
    ]);
    const progress = progressSnapshot.exists ? progressSnapshot.data() : {};
    const cursor = Number(progress.cursor) || 0;
    const total = Number(progress.total) || 0;
    const maintenanceStatus = (snapshot, task) => {
      const value = snapshot.exists ? snapshot.data() : {};
      const taskTotal = Number(value.total) || total;
      const taskCursor = Number(value.cursor) || 0;
      return {
        task,
        cadence: US_TASK_CONFIG[task].cadence,
        cycleId: value.cycleId || null,
        cursor: taskCursor,
        total: taskTotal,
        percent: taskTotal
          ? +((taskCursor / taskTotal) * 100).toFixed(1)
          : 0,
        done: value.done === true,
        successCount: Number(value.successCount) || 0,
        failureCount: Number(value.failureCount) || 0,
        lastRunAt: value.lastRunAt
          ? new Date(Number(value.lastRunAt)).toISOString()
          : null,
      };
    };
    const callEstimate = estimatedCallsPerMonth(total || 4956);
    return {
      deployed: true,
      schedule: progress.done
        ? "price weekly / fundamentals monthly / profile quarterly / technical weekly"
        : "initial backfill paused by default; administrator allowlist required",
      date: progress.date || null,
      cursor,
      total,
      percent: total ? +((cursor / total) * 100).toFixed(1) : 0,
      done: progress.done === true,
      isRunning: progress.isRunning === true,
      successCount: Number(progress.successCount) || 0,
      failureCount: Number(progress.failureCount) || 0,
      retryQueueCount: initialRetryCount.data().count,
      deadLetterCount: initialDeadLetterCount.data().count,
      initialPolicy: {
        batchSize: Number(progress.batchSize) || US_INITIAL_POLICY.batchSize,
        dailyLimit: Number(progress.dailyLimit) || US_INITIAL_POLICY.dailyLimit,
        dailyProcessed: Number(progress.dailyProcessed) || 0,
        dailyDate: progress.dailyDate || null,
        schedulerIntervalHours: 2,
      },
      firestoreUsDocuments: Number(stockCountSnapshot.data().count) || 0,
      maintenance: {
        price: maintenanceStatus(priceSnapshot, "price"),
        fundamentals: maintenanceStatus(fundamentalsSnapshot, "fundamentals"),
        profile: maintenanceStatus(profileSnapshot, "profile"),
        technical: maintenanceStatus(technicalSnapshot, "technical"),
      },
      estimatedMonthlyFinnhubCalls: {
        split: Math.round(callEstimate.split),
        previousDailyBundle: Math.round(callEstimate.previousDailyBundle),
        reductionPct: callEstimate.previousDailyBundle
          ? +(
              (1 - callEstimate.split / callEstimate.previousDailyBundle) *
              100
            ).toFixed(1)
          : 0,
      },
      dowJones: dowSnapshot.exists
        ? {
            status: dowSnapshot.data().status || null,
            checksum: dowSnapshot.data().checksum || null,
            constituentCount: Array.isArray(dowSnapshot.data().symbols)
              ? dowSnapshot.data().symbols.length
              : 0,
            lastCheckedAt: dowSnapshot.data().lastCheckedAt
              ? new Date(Number(dowSnapshot.data().lastCheckedAt)).toISOString()
              : null,
            lastChanges: dowSnapshot.data().lastChanges || null,
          }
        : {
            status: "using-code-fallback",
            checksum: symbolsChecksum(DEFAULT_DJIA_SYMBOLS),
            constituentCount: DEFAULT_DJIA_SYMBOLS.length,
            lastCheckedAt: null,
            lastChanges: null,
          },
      lastRunAt: progress.lastRunAt
        ? new Date(Number(progress.lastRunAt)).toISOString()
        : null,
    };
  }
);

// ─── 수동 테스트용 (화면에서 버튼으로 한 배치만 즉시 실행) ──
const KR_INDUSTRY_JOB = "scheduledKrIndustrySync";
const KR_INDUSTRY_RETRY_LIMIT = 5;

async function disableScheduledJob(jobName, reason) {
  const db = admin.firestore();
  const ref = db
    .collection(COST_CONTROLS_REF[0])
    .doc(COST_CONTROLS_REF[1]);
  return db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(ref);
    const current = normalizeCostControls(snapshot.exists ? snapshot.data() : {});
    const enabledJobs = current.enabledJobs.filter((name) => name !== jobName);
    const update = {
      pauseAllScheduled: enabledJobs.length === 0,
      enabledJobs,
      reason: `Automatic stop (${jobName}): ${reason}`.slice(0, 300),
      autoStoppedJob: jobName,
      autoStoppedAt: admin.firestore.FieldValue.serverTimestamp(),
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    };
    transaction.set(ref, update, { merge: true });
    return update;
  });
}

async function scheduledJobIsEnabled(jobName) {
  const controls = await loadCostControls();
  return (
    controls.environmentHardPause !== true &&
    controls.pauseAllScheduled === false &&
    controls.enabledJobs.includes(jobName)
  );
}

function krIndustryJobRef(db) {
  return db.collection("batchJobs").doc("krIndustry");
}

async function loadDueKrIndustryRetries(db, now, limit) {
  const snapshot = await krIndustryJobRef(db)
    .collection("retries")
    .where("status", "==", "pending")
    .limit(25)
    .get();
  return snapshot.docs
    .map((document) => ({ id: document.id, ...document.data() }))
    .filter((item) => Number(item.availableAtMs || 0) <= now)
    .sort(
      (left, right) =>
        Number(left.availableAtMs || 0) - Number(right.availableAtMs || 0)
    )
    .slice(0, limit);
}

async function enqueueKrIndustryFailure(db, stock, error, previousAttempts = 0) {
  const retryRef = krIndustryJobRef(db)
    .collection("retries")
    .doc(String(stock.ticker));
  const attempt = Math.max(0, Number(previousAttempts) || 0) + 1;
  const now = Date.now();
  if (attempt >= BATCH_SAFETY_POLICY.maxAttempts) {
    const deadLetterRef = krIndustryJobRef(db)
      .collection("deadLetters")
      .doc(String(stock.ticker));
    await db.runTransaction(async (transaction) => {
      transaction.set(
        deadLetterRef,
        {
          ticker: String(stock.ticker),
          name: stock.name || null,
          marketCategory: stock.marketCategory || null,
          attempts: attempt,
          status: "dead_letter",
          lastError: String(error?.message || error).slice(0, 500),
          failedAt: admin.firestore.FieldValue.serverTimestamp(),
          expiresAt: admin.firestore.Timestamp.fromMillis(
            now + 180 * 24 * 60 * 60 * 1000
          ),
        },
        { merge: true }
      );
      transaction.delete(retryRef);
    });
    return { retried: false, deadLettered: true, attempt };
  }
  const availableAtMs = now + retryDelayMs(attempt);
  await retryRef.set(
    {
      ticker: String(stock.ticker),
      name: stock.name || null,
      marketCategory: stock.marketCategory || null,
      attempts: attempt,
      status: "pending",
      lastError: String(error?.message || error).slice(0, 500),
      availableAtMs,
      availableAt: admin.firestore.Timestamp.fromMillis(availableAtMs),
      lastAttemptAt: admin.firestore.FieldValue.serverTimestamp(),
      expiresAt: admin.firestore.Timestamp.fromMillis(
        now + 60 * 24 * 60 * 60 * 1000
      ),
    },
    { merge: true }
  );
  return { retried: true, deadLettered: false, attempt };
}

async function syncKrIndustryUniverseBatchUnlocked(batchSize = 20) {
  const startedAt = Date.now();
  const db = admin.firestore();
  const bucket = admin.storage().bucket();
  const [universeFile] = await bucket.file("stock-universe/kr.json").download();
  const universe = JSON.parse(universeFile.toString("utf8"));
  const universeByTicker = new Map(
    universe.map((stock) => [String(stock.ticker), stock])
  );
  const progressRef = db.collection("system").doc("krIndustrySync");
  const progressSnapshot = await progressRef.get();
  const cursor = Number(progressSnapshot.data()?.cursor) || 0;
  const start = cursor >= universe.length ? 0 : cursor;
  const cappedBatchSize = Math.max(1, Math.min(40, Number(batchSize) || 20));
  const retryItems = await loadDueKrIndustryRetries(
    db,
    startedAt,
    Math.min(KR_INDUSTRY_RETRY_LIMIT, cappedBatchSize)
  );
  const retryStocks = retryItems
    .map((item) => ({
      ...(universeByTicker.get(String(item.ticker)) || item),
      retryAttempts: Number(item.attempts) || 0,
      isRetry: true,
    }))
    .filter((stock) => stock.ticker);
  const regularBatch = universe
    .slice(start, start + Math.max(0, cappedBatchSize - retryStocks.length))
    .map((stock) => ({ ...stock, isRetry: false, retryAttempts: 0 }));
  const workItems = [...retryStocks, ...regularBatch];
  const classifications = await loadKrIndustryMap();
  const stats = {
    attempted: 0,
    succeeded: 0,
    failed: 0,
    consecutiveFailures: 0,
    retried: 0,
    deadLettered: 0,
    externalCalls: 0,
    regularProcessed: 0,
  };
  let stopReason = null;

  for (const stock of workItems) {
    if (stats.attempted % 5 === 0 && !(await scheduledJobIsEnabled(KR_INDUSTRY_JOB))) {
      stopReason = "administrator_kill_switch";
      break;
    }
    stats.attempted += 1;
    stats.externalCalls += 1;
    if (!stock.isRetry) stats.regularProcessed += 1;
    try {
      const quote = await getKisStockQuote(stock.ticker);
      if (!quote.industry) {
        const missingError = new Error("KIS response did not include an industry");
        missingError.code = "MISSING_INDUSTRY";
        throw missingError;
      }
      const classification = {
        industry: quote.industry,
        sector: quote.sector || classifyKrSector(quote.industry),
      };
      classifications.set(String(stock.ticker), classification);
      await db.collection("stockData").doc(`kr_${stock.ticker}`).set(
        {
          ...classification,
          industrySource: "KIS FHKST01010100 / KRX classification",
          industryUpdatedAt: admin.firestore.FieldValue.serverTimestamp(),
        },
        { merge: true }
      );
      if (stock.isRetry) {
        await krIndustryJobRef(db)
          .collection("retries")
          .doc(String(stock.ticker))
          .delete();
      }
      stats.succeeded += 1;
      stats.consecutiveFailures = 0;
    } catch (error) {
      stats.failed += 1;
      stats.consecutiveFailures += 1;
      const queued = await enqueueKrIndustryFailure(
        db,
        stock,
        error,
        stock.retryAttempts
      );
      if (queued.retried) stats.retried += 1;
      if (queued.deadLettered) stats.deadLettered += 1;
      console.warn(`KR industry sync failed (${stock.ticker}):`, error.message);
    }

    const circuit = shouldOpenCircuit(stats);
    if (circuit.open) {
      stopReason = circuit.reason;
      await disableScheduledJob(KR_INDUSTRY_JOB, circuit.reason);
      break;
    }
    await sleep(700);
  }

  const records = [...classifications.entries()].map(([ticker, value]) => ({
    ticker,
    industry: value.industry,
    sector: value.sector,
  }));
  await bucket.file("stock-universe/kr-industries.json").save(
    JSON.stringify(records),
    { contentType: "application/json", resumable: false }
  );
  krIndustryCache = classifications;
  krIndustryCacheAt = Date.now();
  const rawNextCursor = start + stats.regularProcessed;
  const nextCursor = rawNextCursor >= universe.length ? 0 : rawNextCursor;
  const finishedAt = Date.now();
  const metrics = buildRunMetrics({
    startedAt,
    finishedAt,
    requested: workItems.length,
    processed: stats.attempted,
    succeeded: stats.succeeded,
    failed: stats.failed,
    retried: stats.retried,
    deadLettered: stats.deadLettered,
    externalCalls: stats.externalCalls,
    memoryMiB: 512,
    status: stopReason ? "stopped" : "success",
    stopReason,
  });

  const jobRef = krIndustryJobRef(db);
  const healthSnapshot = await jobRef.get();
  const previousFailureRuns =
    Number(healthSnapshot.data()?.consecutiveFailureRuns) || 0;
  const consecutiveFailureRuns =
    stats.failed > 0 && stats.succeeded === 0 ? previousFailureRuns + 1 : 0;
  if (consecutiveFailureRuns >= 2 && !stopReason) {
    stopReason = "consecutive_failed_runs";
    metrics.status = "stopped";
    metrics.stopReason = stopReason;
    await disableScheduledJob(KR_INDUSTRY_JOB, stopReason);
  }

  const runRef = jobRef.collection("runs").doc();
  const progressUpdate = {
    cursor: nextCursor,
    total: universe.length,
    classified: records.length,
    processed: stats.regularProcessed,
    updated: stats.succeeded,
    retryProcessed: retryStocks.length,
    completedCycle: nextCursor === 0 && stats.regularProcessed > 0,
    lastRunId: runRef.id,
    lastRunMetrics: metrics,
    updatedAt: admin.firestore.FieldValue.serverTimestamp(),
  };
  await db.runTransaction(async (transaction) => {
    transaction.set(progressRef, progressUpdate, { merge: true });
    transaction.set(
      jobRef,
      {
        status: stopReason ? "stopped" : "healthy",
        consecutiveFailureRuns,
        lastRunId: runRef.id,
        lastRunMetrics: metrics,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      },
      { merge: true }
    );
    transaction.set(runRef, {
      ...metrics,
      cursorStart: start,
      cursorEnd: nextCursor,
      classified: records.length,
      startedAt: admin.firestore.Timestamp.fromMillis(startedAt),
      finishedAt: admin.firestore.Timestamp.fromMillis(finishedAt),
      expiresAt: admin.firestore.Timestamp.fromMillis(
        finishedAt + 90 * 24 * 60 * 60 * 1000
      ),
    });
  });
  await db.collection("system").doc("screenerMetadata").set(
    { metadataVersion: 0, generatedAtMs: 0 },
    { merge: true }
  );
  return {
    ...metrics,
    classified: records.length,
    nextCursor,
    retryQueueProcessed: retryStocks.length,
  };
}

async function syncKrIndustryUniverseBatch(batchSize = 80) {
  return withKisWorkloadLease(
    "kr_industry_sync",
    () => syncKrIndustryUniverseBatchUnlocked(batchSize)
  );
}

exports.testProcessBatch = functions.https.onCall(
  { timeoutSeconds: 180, memory: "512MiB", maxInstances: 1 },
  async (data, context) => {
    requireConfiguredAppCheck(context);
    requireAdmin(context);
    await enforceQuota(context, "manual_kr_batch", 2, 60);
    try {
      const progress = await processNextBatch();
      return progress;
    } catch (e) {
      throw new functions.https.HttpsError("internal", e.message);
    }
  }
);

exports.testProcessUsBatch = functions.https.onCall(
  { timeoutSeconds: 120, memory: "512MiB", maxInstances: 1 },
  async (_data, context) => {
    requireConfiguredAppCheck(context);
    requireAdmin(context);
    await enforceQuota(context, "manual_us_batch", 2, 60);
    try {
      return await processUsBatch();
    } catch (e) {
      throw new functions.https.HttpsError("internal", e.message);
    }
  }
);

// ═══════════════════════════════════════════════════════════
// 6. 스크리너 검색 (서버에서 필터링해서 결과만 반환)
// ═══════════════════════════════════════════════════════════

const searchStocksLegacy = functions.https.onCall(
  { timeoutSeconds: 60, memory: "512MiB" },
  async (data, context) => {
  requireConfiguredAppCheck(context);
  await enforceQuota(context, "stock_screener", 60, 60);
  // Gen 2 callable은 payload를 data.data에 전달한다. Gen 1 형식도 호환한다.
  const requestData = data?.data ?? data;
  let market;
  try {
    market = normalizeRequiredMarket(requestData?.market);
  } catch (error) {
    throw new functions.https.HttpsError(
      "invalid-argument",
      error.message
    );
  }
  const filters = requestData?.filters || {};
  const descriptive = requestData?.descriptive || {};
  const pageSize = Math.max(10, Math.min(100, Number(requestData?.pageSize) || 50));
  const requestedPage = Math.max(1, Number(requestData?.page) || 1);
  const allowedSorts = new Set([
    "ticker", "name", "industry", "price", "marketCap", "volume", "per", "pbr",
    "pfcf", "roe", "roic", "opMargin", "rsi", "adx", "high52wGap",
    "priceChangePct", "sma20Gap", "sma60Gap", "volumeRatio20",
  ]);
  const sortBy = allowedSorts.has(requestData?.sortBy)
    ? requestData.sortBy
    : "marketCap";
  const sortDirection = requestData?.sortDirection === "asc" ? "asc" : "desc";
  const db = admin.firestore();

  try {
    const query = db.collection("stockData").where("market", "==", market);

    const snap = await query.get();
    const [krMarketCategories, krIndustries] =
      market === "us"
        ? [new Map(), new Map()]
        : await Promise.all([loadKrMarketCategoryMap(), loadKrIndustryMap()]);
    const all = snap.docs
      .map((d) => {
        const stock = sanitizeForJson(d.data());
        if (stock.market === "kr" && !stock.marketCategory) {
          stock.marketCategory = krMarketCategories.get(stock.ticker) || null;
        }
        if (stock.market === "kr" && !stock.industry) {
          const classification = krIndustries.get(stock.ticker);
          stock.industry = classification?.industry || null;
          stock.sector = classification?.sector || null;
        }
        return stock;
      })
      .filter((stock) => stock.market !== "us" || Boolean(stock.exchangeMic));

    const filtered = all.filter((s) => {
      const stockExchange =
        s.market === "kr"
          ? s.marketCategory
          : s.exchangeMic || s.exchange;
      if (descriptive.exchange && stockExchange !== descriptive.exchange) {
        return false;
      }
      if (descriptive.industry && s.industry !== descriptive.industry) {
        return false;
      }
      if (descriptive.sector && s.sector !== descriptive.sector) {
        return false;
      }
      return Object.entries(filters || {}).every(([key, f]) => {
        // select 타입 필터 (예: MACD 신호, OBV 추세)
        if (typeof f === "string") {
          return f === "전체" || s[key] === f;
        }
        // number 타입 필터 (min/max 범위)
        if (s[key] == null) return false; // 아직 그 필드 데이터가 없는 종목은 제외
        if (f.min != null && s[key] < f.min) return false;
        if (f.max != null && s[key] > f.max) return false;
        return true;
      });
    });
    filtered.sort((left, right) => {
      const a = left[sortBy];
      const b = right[sortBy];
      if (a == null && b == null) return 0;
      if (a == null) return 1;
      if (b == null) return -1;
      const direction = sortDirection === "asc" ? 1 : -1;
      if (typeof a === "string" || typeof b === "string") {
        return String(a).localeCompare(String(b)) * direction;
      }
      return (Number(a) - Number(b)) * direction;
    });
    const pageCount = Math.max(1, Math.ceil(filtered.length / pageSize));
    const page = Math.min(requestedPage, pageCount);
    const offset = (page - 1) * pageSize;

    return {
      results: filtered.slice(offset, offset + pageSize),
      total: filtered.length,
      scannedCount: all.length,
      page,
      pageSize,
      pageCount,
      sortBy,
      sortDirection,
      market,
    };
  } catch (e) {
    throw new functions.https.HttpsError("internal", "검색 중 오류: " + e.message);
  }
  }
);

// Retained only during rollout for parity checks; it is not exported.
void searchStocksLegacy;

const screenerIndexBuilds = new Map();
const screenerResultMemoryCache = new Map();

function screenerManifestRef(db, market) {
  return db.collection("system").doc(`screenerIndex_${market}`);
}

function screenerPagesRef(db, market) {
  return db.collection("screenerIndexes").doc(market).collection("pages");
}

async function rebuildScreenerIndexUnlocked(market) {
  const db = admin.firestore();
  const [snapshot, existingPages, krMarketCategories, krIndustries] =
    await Promise.all([
      db.collection("stockData").where("market", "==", market).get(),
      screenerPagesRef(db, market).get(),
      market === "kr" ? loadKrMarketCategoryMap() : Promise.resolve(new Map()),
      market === "kr" ? loadKrIndustryMap() : Promise.resolve(new Map()),
    ]);
  const stocks = snapshot.docs
    .map((document) => {
      const stock = sanitizeForJson(document.data());
      if (market === "kr" && !stock.marketCategory) {
        stock.marketCategory = krMarketCategories.get(stock.ticker) || null;
      }
      if (market === "kr" && !stock.industry) {
        const classification = krIndustries.get(stock.ticker);
        stock.industry = classification?.industry || null;
        stock.sector = classification?.sector || null;
      }
      return compactScreenerStock(stock);
    })
    .filter((stock) => market !== "us" || Boolean(stock.exchangeMic))
    .sort((left, right) => String(left.ticker).localeCompare(String(right.ticker)));
  const generatedAtMs = Date.now();
  const pages = [];
  for (let offset = 0; offset < stocks.length; offset += SCREENER_INDEX_PAGE_SIZE) {
    pages.push(stocks.slice(offset, offset + SCREENER_INDEX_PAGE_SIZE));
  }
  const operations = [
    ...existingPages.docs.map((document) => ({ type: "delete", ref: document.ref })),
    ...pages.map((items, pageNumber) => ({
      type: "set",
      ref: screenerPagesRef(db, market).doc(String(pageNumber).padStart(5, "0")),
      data: {
        market,
        pageNumber,
        indexVersion: SCREENER_INDEX_VERSION,
        stocks: items,
        generatedAtMs,
      },
    })),
  ];
  for (let offset = 0; offset < operations.length; offset += 400) {
    const batch = db.batch();
    operations.slice(offset, offset + 400).forEach((operation) => {
      if (operation.type === "delete") batch.delete(operation.ref);
      else batch.set(operation.ref, operation.data);
    });
    await batch.commit();
  }
  const manifest = {
    market,
    indexVersion: SCREENER_INDEX_VERSION,
    sourceCount: stocks.length,
    pageCount: pages.length,
    pageSize: SCREENER_INDEX_PAGE_SIZE,
    generatedAtMs,
    expiresAtMs: generatedAtMs + SCREENER_INDEX_MAX_AGE_MS,
  };
  await screenerManifestRef(db, market).set({
    ...manifest,
    generatedAt: admin.firestore.FieldValue.serverTimestamp(),
  });
  return manifest;
}

async function rebuildScreenerIndex(market) {
  if (screenerIndexBuilds.has(market)) return screenerIndexBuilds.get(market);
  const promise = withFirestoreBatchLease(
    `screener_index_${market}`,
    () => rebuildScreenerIndexUnlocked(market),
    5 * 60 * 1000
  )
    .then(async (result) => {
      if (!result?.skipped) return result;
      for (let attempt = 0; attempt < 10; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 500));
        const snapshot = await screenerManifestRef(admin.firestore(), market).get();
        if (
          snapshot.exists &&
          snapshot.data().indexVersion === SCREENER_INDEX_VERSION &&
          Number(snapshot.data().generatedAtMs || 0) >
            Date.now() - 5 * 60 * 1000
        ) {
          return snapshot.data();
        }
      }
      throw new Error("Screener index is currently being rebuilt. Please retry.");
    })
    .finally(() => screenerIndexBuilds.delete(market));
  screenerIndexBuilds.set(market, promise);
  return promise;
}

async function ensureScreenerIndex(market) {
  const db = admin.firestore();
  const snapshot = await screenerManifestRef(db, market).get();
  if (
    snapshot.exists &&
    snapshot.data().indexVersion === SCREENER_INDEX_VERSION &&
    Date.now() - Number(snapshot.data().generatedAtMs || 0) <
      SCREENER_INDEX_MAX_AGE_MS
  ) {
    return snapshot.data();
  }
  return rebuildScreenerIndex(market);
}

async function loadScreenerIndexStocks(market) {
  const db = admin.firestore();
  const manifest = await ensureScreenerIndex(market);
  const stocks = [];
  let lastDocument = null;
  while (stocks.length < Number(manifest.sourceCount || 0)) {
    let query = screenerPagesRef(db, market)
      .orderBy(admin.firestore.FieldPath.documentId())
      .limit(10);
    if (lastDocument) query = query.startAfter(lastDocument);
    const snapshot = await query.get();
    if (snapshot.empty) break;
    snapshot.docs.forEach((document) => {
      const page = document.data();
      if (
        page.indexVersion === SCREENER_INDEX_VERSION &&
        Array.isArray(page.stocks)
      ) {
        stocks.push(...page.stocks);
      }
    });
    lastDocument = snapshot.docs.at(-1);
    if (snapshot.size < 10) break;
  }
  return { manifest, stocks };
}

async function readSharedScreenerCache(db, cacheKey) {
  const memory = screenerResultMemoryCache.get(cacheKey);
  if (memory?.expiresAtMs > Date.now()) {
    return { ...memory.response, cache: "memory" };
  }
  const snapshot = await db.collection("screenerQueryCache").doc(cacheKey).get();
  if (
    !snapshot.exists ||
    Number(snapshot.data().expiresAtMs || 0) <= Date.now()
  ) {
    return null;
  }
  const response = snapshot.data().response;
  screenerResultMemoryCache.set(cacheKey, {
    response,
    expiresAtMs: Number(snapshot.data().expiresAtMs),
  });
  return { ...response, cache: "firestore" };
}

async function writeSharedScreenerCache(db, cacheKey, response) {
  const expiresAtMs = Date.now() + SCREENER_CACHE_TTL_MS;
  screenerResultMemoryCache.set(cacheKey, { response, expiresAtMs });
  await db.collection("screenerQueryCache").doc(cacheKey).set({
    response,
    expiresAtMs,
    expiresAt: admin.firestore.Timestamp.fromMillis(expiresAtMs),
    createdAt: admin.firestore.FieldValue.serverTimestamp(),
  });
}

exports.searchStocks = functions.https.onCall(
  { timeoutSeconds: 60, memory: "512MiB", maxInstances: 4 },
  async (data, context) => {
    requireConfiguredAppCheck(context);
    await enforceQuota(context, "stock_screener", 60, 60);
    const requestData = data?.data ?? data;
    let market;
    try {
      market = normalizeRequiredMarket(requestData?.market);
    } catch (error) {
      throw new functions.https.HttpsError("invalid-argument", error.message);
    }
    const filters = requestData?.filters || {};
    const descriptive = requestData?.descriptive || {};
    const pageSize = Math.max(
      10,
      Math.min(100, Number(requestData?.pageSize) || 50)
    );
    const requestedPage = Math.max(1, Number(requestData?.page) || 1);
    const allowedSorts = new Set([
      "ticker", "name", "industry", "price", "marketCap", "volume", "per",
      "pbr", "pfcf", "roe", "roic", "opMargin", "rsi", "adx", "high52wGap",
      "priceChangePct", "sma20Gap", "sma60Gap", "volumeRatio20",
    ]);
    const sortBy = allowedSorts.has(requestData?.sortBy)
      ? requestData.sortBy
      : "marketCap";
    const sortDirection = requestData?.sortDirection === "asc" ? "asc" : "desc";
    const db = admin.firestore();
    try {
      const querySignature = requestHash({
        market,
        filters,
        descriptive,
        pageSize,
        sortBy,
        sortDirection,
      });
      const decodedCursor = decodeCursor(requestData?.cursor, querySignature);
      if (requestData?.cursor && !decodedCursor) {
        throw new functions.https.HttpsError(
          "invalid-argument",
          "The screener cursor is invalid or belongs to another query."
        );
      }
      const requestedOffset = decodedCursor
        ? decodedCursor.offset
        : (requestedPage - 1) * pageSize;
      const cacheKey = requestHash({ querySignature, offset: requestedOffset });
      const cached = await readSharedScreenerCache(db, cacheKey);
      if (cached) return cached;
      const { manifest, stocks } = await loadScreenerIndexStocks(market);
      const filtered = filterAndSortStocks(stocks, {
        filters,
        descriptive,
        sortBy,
        sortDirection,
      });
      const pageCount = Math.max(1, Math.ceil(filtered.length / pageSize));
      const offset = Math.min(
        requestedOffset,
        Math.max(0, (pageCount - 1) * pageSize)
      );
      const page = Math.floor(offset / pageSize) + 1;
      const nextOffset = offset + pageSize;
      const response = {
        results: filtered.slice(offset, offset + pageSize),
        total: filtered.length,
        scannedCount: stocks.length,
        page,
        pageSize,
        pageCount,
        sortBy,
        sortDirection,
        market,
        nextCursor:
          nextOffset < filtered.length
            ? encodeCursor({ signature: querySignature, offset: nextOffset })
            : null,
        previousCursor:
          offset > 0
            ? encodeCursor({
                signature: querySignature,
                offset: Math.max(0, offset - pageSize),
              })
            : null,
        index: {
          version: manifest.indexVersion,
          generatedAtMs: manifest.generatedAtMs,
          sourceReads: manifest.pageCount,
        },
        cache: "miss",
      };
      await writeSharedScreenerCache(db, cacheKey, response);
      return response;
    } catch (error) {
      if (error instanceof functions.https.HttpsError) throw error;
      throw new functions.https.HttpsError(
        "internal",
        `Screener search failed: ${error.message}`
      );
    }
  }
);

const TECHNICAL_COVERAGE_FIELDS = [
  "rsi",
  "adx",
  "cci",
  "cmf",
  "high52wGap",
  "bbPercentB",
  "macdSignal",
  "obvTrend",
  "priceChangePct",
  "sma20Gap",
  "sma60Gap",
  "volumeRatio20",
];

let krMarketCategoryCache = null;
let krMarketCategoryCacheAt = 0;
let krIndustryCache = null;
let krIndustryCacheAt = 0;

function classifyKrSector(industry) {
  const value = String(industry || "").replace(/[^\p{L}\p{N}]/gu, "");
  if (!value) return null;
  const rules = [
    ["정보기술", /반도체|전자부품|전기전자|컴퓨터|소프트웨어|IT|정보기기/],
    ["헬스케어", /제약|의료|바이오|건강/],
    ["금융", /은행|증권|보험|금융|기타금융/],
    ["에너지", /석유|가스|에너지/],
    ["소재", /화학|철강|금속|비금속|종이|목재|소재/],
    ["산업재", /기계|장비|건설|운송|조선|항공|물류/],
    ["경기소비재", /자동차|부품|유통|호텔|레저|미디어|교육|의류|섬유/],
    ["필수소비재", /음식료|담배|생활용품|농업|수산/],
    ["커뮤니케이션", /통신|방송|엔터테인먼트|콘텐츠/],
    ["유틸리티", /전기|가스업|수도/],
    ["부동산", /부동산|리츠/],
  ];
  return rules.find(([, pattern]) => pattern.test(value))?.[0] || "기타";
}

async function loadKrIndustryMap() {
  if (krIndustryCache && Date.now() - krIndustryCacheAt < 30 * 60 * 1000) {
    return krIndustryCache;
  }
  try {
    const [file] = await admin
      .storage()
      .bucket()
      .file("stock-universe/kr-industries.json")
      .download();
    const records = JSON.parse(file.toString("utf8"));
    krIndustryCache = new Map(
      records.map((item) => [
        String(item.ticker),
        { industry: item.industry || null, sector: item.sector || null },
      ])
    );
  } catch {
    krIndustryCache = new Map();
  }
  krIndustryCacheAt = Date.now();
  return krIndustryCache;
}
async function loadKrMarketCategoryMap() {
  if (krMarketCategoryCache && Date.now() - krMarketCategoryCacheAt < 6 * 60 * 60 * 1000) {
    return krMarketCategoryCache;
  }
  try {
    const [file] = await admin
      .storage()
      .bucket()
      .file("stock-universe/kr.json")
      .download();
    const universe = JSON.parse(file.toString("utf8"));
    krMarketCategoryCache = new Map(
      universe.map((stock) => [String(stock.ticker), stock.marketCategory || null])
    );
  } catch (error) {
    console.warn("KR market-category universe could not be loaded:", error.message);
    krMarketCategoryCache = new Map();
  }
  krMarketCategoryCacheAt = Date.now();
  return krMarketCategoryCache;
}

async function buildScreenerMetadata() {
  const db = admin.firestore();
  const [snapshot, industryProgressSnapshot] = await Promise.all([
    db.collection("stockData").get(),
    db.collection("system").doc("krIndustrySync").get(),
  ]);
  const [krMarketCategories, krIndustries] = await Promise.all([
    loadKrMarketCategoryMap(),
    loadKrIndustryMap(),
  ]);
  const stocks = snapshot.docs
    .map((document) => {
      const stock = sanitizeForJson(document.data());
      if (stock.market === "kr" && !stock.marketCategory) {
        stock.marketCategory = krMarketCategories.get(stock.ticker) || null;
      }
      if (stock.market === "kr" && !stock.industry) {
        const classification = krIndustries.get(stock.ticker);
        stock.industry = classification?.industry || null;
        stock.sector = classification?.sector || null;
      }
      return stock;
    })
    .filter((stock) => stock.market !== "us" || Boolean(stock.exchangeMic));
  const markets = {};
  ["kr", "us"].forEach((market) => {
    const marketStocks = stocks.filter((stock) => stock.market === market);
    const exchanges = new Map();
    const industries = new Map();
    const sectors = new Map();
    marketStocks.forEach((stock) => {
      const exchange =
        market === "kr"
          ? stock.marketCategory
          : stock.exchangeMic || stock.exchange;
      if (exchange) exchanges.set(exchange, (exchanges.get(exchange) || 0) + 1);
      if (stock.industry) {
        industries.set(stock.industry, (industries.get(stock.industry) || 0) + 1);
      }
      if (stock.sector) {
        sectors.set(stock.sector, (sectors.get(stock.sector) || 0) + 1);
      }
    });
    markets[market] = {
      total: marketStocks.length,
      exchanges: [...exchanges.entries()]
        .map(([value, count]) => ({ value, label: value, count }))
        .sort((left, right) => right.count - left.count),
      industries: [...industries.entries()]
        .map(([value, count]) => ({ value, label: value, count }))
        .sort((left, right) => right.count - left.count),
      sectors: [...sectors.entries()]
        .map(([value, count]) => ({ value, label: value, count }))
        .sort((left, right) => right.count - left.count),
      technicalCoverage: Object.fromEntries(
        TECHNICAL_COVERAGE_FIELDS.map((field) => {
          const count = marketStocks.filter(
            (stock) => stock[field] != null && stock[field] !== ""
          ).length;
          return [
            field,
            {
              count,
              total: marketStocks.length,
              pct: marketStocks.length
                ? +((count / marketStocks.length) * 100).toFixed(1)
                : 0,
            },
          ];
        })
      ),
    };
  });
  const result = {
    markets,
    industrySync: industryProgressSnapshot.exists
      ? {
          total: Number(industryProgressSnapshot.data().total) || markets.kr.total,
          classified: Number(industryProgressSnapshot.data().classified) || 0,
          processed: Number(industryProgressSnapshot.data().processed) || 0,
          nextCursor: Number(industryProgressSnapshot.data().cursor) || 0,
          completedCycle: industryProgressSnapshot.data().completedCycle === true,
          updatedAt:
            industryProgressSnapshot.data().updatedAt?.toDate?.().toISOString() || null,
        }
      : {
          total: markets.kr.total,
          classified: markets.kr.industries.reduce((sum, item) => sum + item.count, 0),
          processed: 0,
          nextCursor: 0,
          completedCycle: false,
          updatedAt: null,
        },
    generatedAt: new Date().toISOString(),
    cacheSeconds: 21600,
    metadataVersion: 4,
  };
  await db.collection("system").doc("screenerMetadata").set({
    ...result,
    generatedAtMs: Date.now(),
  });
  return result;
}

exports.getScreenerMetadata = functions.https.onCall(
  { timeoutSeconds: 60, memory: "512MiB" },
  async (_data, context) => {
    requireConfiguredAppCheck(context);
    await enforceQuota(context, "screener_metadata", 30, 60);
    const db = admin.firestore();
    const cached = await db.collection("system").doc("screenerMetadata").get();
    if (
      cached.exists &&
      cached.data().metadataVersion === 4 &&
      Date.now() - Number(cached.data().generatedAtMs || 0) < 6 * 60 * 60 * 1000
    ) {
      const data = cached.data();
      return {
        markets: data.markets,
        industrySync: data.industrySync || null,
        generatedAt: data.generatedAt,
        cacheSeconds: 21600,
      };
    }
    return buildScreenerMetadata();
  }
);

function movingAverageSeries(rows, period) {
  let sum = 0;
  return rows.map((row, index) => {
    sum += row.close;
    if (index >= period) sum -= rows[index - period].close;
    return index + 1 >= period ? +(sum / period).toFixed(2) : null;
  });
}

exports.getStockTechnicalPreview = functions.https.onCall(
  { timeoutSeconds: 60, memory: "512MiB" },
  async (data, context) => {
    requireConfiguredAppCheck(context);
    await enforceQuota(context, "technical_preview", 60, 60);
    const request = data?.data ?? data ?? {};
    const market = request.market === "us" ? "us" : "kr";
    const ticker = String(request.ticker || "").trim().toUpperCase();
    if (!/^[0-9A-Z.-]{1,12}$/.test(ticker)) {
      throw new functions.https.HttpsError("invalid-argument", "종목코드를 확인해 주세요.");
    }
    const db = admin.firestore();
    const stock = await db.collection("stockData").doc(`${market}_${ticker}`).get();
    if (!stock.exists) {
      throw new functions.https.HttpsError("not-found", "종목 데이터가 없습니다.");
    }
    let rows = (stock.data().pricePreview || []).filter(
      (row) => row.date && Number(row.close) > 0
    );
    if (rows.length < 20) {
      const historical = await db
        .collection("historicalPrices")
        .doc(`${market}_${ticker}`)
        .collection("daily")
        .orderBy("date", "desc")
        .limit(120)
        .get();
      rows = historical.docs.map((document) => document.data()).reverse();
    }
    if (rows.length < 20 && market === "kr") {
      try {
        const end = new Date();
        const start = shiftUtcDays(end, -200);
        rows = (await fetchKisHistoryWindow(ticker, start, end))
          .sort((left, right) => left.date.localeCompare(right.date))
          .slice(-120);
        if (rows.length) {
          await stock.ref.set(
            {
              pricePreview: rows.map((row) => ({
                date: row.date,
                close: row.close,
                volume: row.volume,
              })),
              pricePreviewUpdatedAt: admin.firestore.FieldValue.serverTimestamp(),
            },
            { merge: true }
          );
        }
      } catch (error) {
        console.warn(`Technical preview on-demand collection failed (${ticker}):`, error.message);
      }
    }
    rows = rows.slice(-120);
    const sma20 = movingAverageSeries(rows, 20);
    const sma60 = movingAverageSeries(rows, 60);
    return {
      ticker,
      market,
      name: stock.data().name || ticker,
      indicators: Object.fromEntries(
        TECHNICAL_COVERAGE_FIELDS.map((field) => [field, stock.data()[field] ?? null])
      ),
      series: rows.map((row, index) => ({
        date: row.date,
        close: Number(row.close),
        volume: Number(row.volume) || 0,
        sma20: sma20[index],
        sma60: sma60[index],
      })),
      source: rows.length >= 20 ? "stored price history" : "insufficient history",
    };
  }
);

// ═══════════════════════════════════════════════════════════
// 7. 매수 검문소 4단계: 미시경제/정성적 분석 (미국만 우선 지원)
// ═══════════════════════════════════════════════════════════

// ─── 동종기업(peer) 목록 조회 ────────────────────────────────
async function getFinnhubPeers(ticker) {
  const apiKey = process.env.FINNHUB_API_KEY;
  const url = `https://finnhub.io/api/v1/stock/peers?symbol=${ticker}&token=${apiKey}`;
  const res = await fetchWithTimeout(url);
  if (!res.ok) throw new Error(`Finnhub peers 조회 실패 (${res.status})`);
  const json = await res.json();
  // 자기 자신 제외하고 최대 5개까지만
  return (json || []).filter((t) => t !== ticker).slice(0, 5);
}

// ─── 내부자 거래 내역 조회 (최근 90일 순매수/순매도 요약) ────
async function getFinnhubInsiderTransactions(ticker) {
  const apiKey = process.env.FINNHUB_API_KEY;
  const to = new Date().toISOString().slice(0, 10);
  const fromDate = new Date();
  fromDate.setDate(fromDate.getDate() - 90);
  const from = fromDate.toISOString().slice(0, 10);

  const url = `https://finnhub.io/api/v1/stock/insider-transactions?symbol=${ticker}&from=${from}&to=${to}&token=${apiKey}`;
  const res = await fetchWithTimeout(url);
  if (!res.ok) throw new Error(`Finnhub 내부자거래 조회 실패 (${res.status})`);
  const json = await res.json();
  const data = json.data || [];

  // change > 0 이면 매수, < 0 이면 매도로 집계
  let netShares = 0;
  for (const t of data) {
    if (typeof t.change === "number") netShares += t.change;
  }

  return {
    netShares, // 양수면 순매수 우위, 음수면 순매도 우위
    recentTransactions: data.slice(0, 5).map((t) => ({
      name: t.name,
      change: t.change,
      transactionDate: t.transactionDate,
    })),
  };
}

// ─── 최근 뉴스 조회 (최근 30일) ──────────────────────────────
async function getFinnhubCompanyNews(ticker) {
  const apiKey = process.env.FINNHUB_API_KEY;
  const to = new Date().toISOString().slice(0, 10);
  const fromDate = new Date();
  fromDate.setDate(fromDate.getDate() - 30);
  const from = fromDate.toISOString().slice(0, 10);

  const url = `https://finnhub.io/api/v1/company-news?symbol=${ticker}&from=${from}&to=${to}&token=${apiKey}`;
  const res = await fetchWithTimeout(url);
  if (!res.ok) throw new Error(`Finnhub 뉴스 조회 실패 (${res.status})`);
  const json = await res.json();

  return (json || []).slice(0, 5).map((n) => ({
    headline: n.headline,
    source: n.source,
    url: n.url,
    datetime: new Date(n.datetime * 1000).toISOString().slice(0, 10),
  }));
}

// ─── 종합 호출 (매수 검문소 4단계에서 사용) ──────────────────
exports.getMicroAnalysis = functions.https.onCall(
  { timeoutSeconds: 120, memory: "512MiB" },
  async (data, context) => {
  requireConfiguredAppCheck(context);
  await enforceQuota(context, "micro_analysis", 20, 60);
  // Gen 2 callable requests wrap the client payload in `data`. The fallback
  // keeps emulator and legacy v1 invocations compatible.
  const requestData = data?.data ?? data ?? {};
  const ticker = String(requestData.ticker || "").trim();
  const market = String(requestData.market || "").trim().toLowerCase();

  if (!ticker || !market) {
    throw new functions.https.HttpsError(
      "invalid-argument",
      "종목코드와 시장을 입력해주세요."
    );
  }

  if (market === "kr") {
    try {
      const corp = await getDartCorpCode(ticker);
      const db = admin.firestore();
      const stockRef = db.collection("stockData").doc(`kr_${ticker}`);
      const stockSnap = await stockRef.get();
      const stockData = stockSnap.exists ? stockSnap.data() : {};
      const marketCap = stockData.marketCap || null;
      const marketCategory =
        stockData.marketCategory ||
        (await loadKrMarketCategoryMap()).get(ticker) ||
        "KOSPI";
      const classification = stockData.industry
        ? null
        : (await loadKrIndustryMap()).get(ticker);
      const industry = stockData.industry || classification?.industry || null;
      if (!stockData.industry && industry) {
        await stockRef.set(
          { industry, sector: classification?.sector || null },
          { merge: true }
        );
      }

      const [
        dartFinancials,
        yahoo,
        insider,
        news,
        fcffPackage,
        riskInputs,
      ] = await Promise.all([
        corp ? getDartFinancialRatios(corp.corpCode, marketCap).catch((error) => {
          console.error(`DART ${ticker} 재무비율 조회 실패:`, error.message);
          return null;
        }) : Promise.resolve(null),
        getYahooFinanceMetrics(ticker, "kr", marketCategory).catch((error) => {
          console.warn(`Yahoo ${ticker} fallback 실패:`, error.message);
          return null;
        }),
        corp ? getDartInsiderChanges(corp.corpCode).catch(() => null) : Promise.resolve(null),
        corp ? getDartDisclosures(corp.corpCode).catch(() => []) : Promise.resolve([]),
        corp
          ? getDartFcffPackage(corp.corpCode, ticker).catch((error) => {
              console.error(`DART ${ticker} FCFF history failed:`, error.message);
              return null;
            })
          : Promise.resolve(null),
        getValuationRiskInputs("kr").catch((error) => {
          console.warn("KR valuation rates fallback:", error.message);
          return {
            riskFreeRate: 0.04,
            riskFreeAsOf: null,
            equityRiskPremium: 0.06,
          };
        }),
      ]);
      const merged = mergeMetricFallback(
        dartFinancials,
        yahoo?.metrics,
        "DART",
        { peg: "historical", pfcf: "historical", roic: "historical" },
        yahoo?.asOf || null
      );
      const financials = {
        ...(dartFinancials?.year ? { year: dartFinancials.year } : {}),
        ...merged.values,
      };

      // Persist the latest DART ratios for the screener and future checks.
      // Merge mode preserves every existing price/technical field.
      if (Object.values(financials).some((value) => value != null)) {
        const { year, ...ratios } = financials;
        await stockRef.set(
          {
            ...ratios,
            financialMetricMetadata: merged.metricMetadata,
            ...(year ? { dartFinancialYear: year } : {}),
            dartFinancialsUpdatedAt: Date.now(),
          },
          { merge: true }
        );
      }

      let industryMedianPer = null;
      if (industry) {
        const peersSnapshot = await db
          .collection("stockData")
          .where("industry", "==", industry)
          .get();
        const values = peersSnapshot.docs
          .map((item) => Number(item.data().per))
          .filter((value) => Number.isFinite(value) && value > 0)
          .sort((a, b) => a - b);
        if (values.length) {
          const middle = Math.floor(values.length / 2);
          industryMedianPer = +(values.length % 2
            ? values[middle]
            : (values[middle - 1] + values[middle]) / 2
          ).toFixed(2);
        }
      }
      const latestBalance = fcffPackage?.latestBalance || {};
      const latestFcff = fcffPackage?.latestFcff || {};
      const absoluteMarketCap =
        Number(marketCap) > 0 ? Number(marketCap) * 100000000 : null;
      const valuation = isFinancialBusiness({ industry, sector: stockData.sector })
        ? {
            available: false,
            modelLevel: "fcff",
            reason:
              "금융업은 예금·보험부채가 영업자산이므로 일반 FCFF 모형을 적용하지 않습니다. 배당할인 또는 초과이익 모형이 필요합니다.",
          }
        : calculateEnterpriseFcffValuation({
            history: fcffPackage?.history || [],
            currentPrice: stockData.price,
            marketCap: absoluteMarketCap,
            cash: latestBalance.cash,
            totalDebt:
              (Number(latestBalance.shortTermDebt) || 0) +
              (Number(latestBalance.longTermDebt) || 0),
            sharesOutstanding:
              absoluteMarketCap && Number(stockData.price) > 0
                ? absoluteMarketCap / Number(stockData.price)
                : null,
            beta: financials.beta,
            riskFreeRate: riskInputs.riskFreeRate,
            riskFreeAsOf: riskInputs.riskFreeAsOf,
            riskFreeSource: riskInputs.riskFreeSource,
            equityRiskPremium: riskInputs.equityRiskPremium,
            equityRiskPremiumSource: riskInputs.equityRiskPremiumSource,
            interestExpense: latestBalance.interestExpense,
            taxRate: latestFcff.taxRate,
            currency: "KRW",
            source: fcffPackage?.source || "DART",
            asOf: latestBalance.periodEnd || null,
            terminalGrowthRate: 0.015,
          });

      return {
        supported: true,
        market: "kr",
        financials, // { year, gpm, opMargin, niMargin, roe, debtRatio }
        metricMetadata: merged.metricMetadata,
        yahooSymbol: yahoo?.symbol || yahooSymbolForStock(ticker, "kr", marketCategory),
        insider,
        news, // 한국은 뉴스 대신 공시 목록
        peers: [], // 동종기업 비교는 아직 미지원
        peerAvgPer: industryMedianPer,
        peerPerBasis: industry ? `${industry} 업종 중앙값` : null,
        valuation,
      };
    } catch (e) {
      throw new functions.https.HttpsError("internal", "DART 분석 중 오류: " + e.message);
    }
  }

  if (market !== "us") {
    return { supported: false, message: "지원하지 않는 시장이에요." };
  }

  try {
    const [
      peers,
      finnhubFinancials,
      yahoo,
      stockSnapshot,
      fcffPackage,
      riskInputs,
    ] = await Promise.all([
      getFinnhubPeers(ticker),
      getFinnhubFundamentals(ticker).catch(() => null),
      getYahooFinanceMetrics(ticker, "us", null).catch((error) => {
        console.warn(`Yahoo ${ticker} fallback 실패:`, error.message);
        return null;
      }),
      admin.firestore().collection("stockData").doc(`us_${ticker}`).get(),
      getFinnhubFcffPackage(ticker).catch((error) => {
        console.error(`Finnhub ${ticker} FCFF history failed:`, error.message);
        return null;
      }),
      getValuationRiskInputs("us").catch((error) => {
        console.warn("US valuation rates fallback:", error.message);
        return {
          riskFreeRate: 0.045,
          riskFreeAsOf: null,
          equityRiskPremium: 0.05,
        };
      }),
    ]);
    const merged = mergeMetricFallback(
      finnhubFinancials,
      yahoo?.metrics,
      "FINNHUB",
      Object.fromEntries(FALLBACK_FINANCIAL_KEYS.map((key) => [key, "ttm"])),
      yahoo?.asOf || null
    );
    await admin.firestore().collection("stockData").doc(`us_${ticker}`).set(
      {
        ...merged.values,
        financialMetricMetadata: merged.metricMetadata,
        financialsUpdatedAt: Date.now(),
      },
      { merge: true }
    );

    // 동종기업 PER 평균 계산 (peer 몇 개만 실시간 조회)
    const peerFundamentals = await Promise.all(
      peers.map((p) => getFinnhubFundamentals(p).catch(() => null))
    );
    const validPers = peerFundamentals
      .map((f, i) => (f && f.per != null ? { ticker: peers[i], per: f.per } : null))
      .filter(Boolean);
    const peerAvgPer =
      validPers.length > 0
        ? +(validPers.reduce((sum, v) => sum + v.per, 0) / validPers.length).toFixed(1)
        : null;

    const [insider, news] = await Promise.all([
      getFinnhubInsiderTransactions(ticker).catch(() => null),
      getFinnhubCompanyNews(ticker).catch(() => []),
    ]);
    const stockData = stockSnapshot.exists ? stockSnapshot.data() : {};
    let valuationPrice = Number(stockData.price) > 0
      ? Number(stockData.price)
      : null;
    if (!valuationPrice) {
      const liveQuote = await getFinnhubQuote(ticker).catch((error) => {
        console.warn(`Finnhub ${ticker} valuation quote 실패:`, error.message);
        return null;
      });
      valuationPrice = Number(liveQuote?.price) > 0
        ? Number(liveQuote.price)
        : null;
      if (valuationPrice) {
        await admin.firestore().collection("stockData").doc(`us_${ticker}`).set(
          {
            ...liveQuote,
            priceUpdatedAt: Date.now(),
            updatedAt: Date.now(),
          },
          { merge: true }
        );
      }
    }
    const latestBalance = fcffPackage?.latestBalance || {};
    const latestFcff = fcffPackage?.latestFcff || {};
    const reportedShares = Number(latestBalance.sharesOutstanding) > 0
      ? Number(latestBalance.sharesOutstanding)
      : null;
    const absoluteMarketCap =
      Number(stockData.marketCap) > 0
        ? Number(stockData.marketCap) * 1000000
        : reportedShares && valuationPrice
          ? reportedShares * valuationPrice
          : null;
    const valuation = isFinancialBusiness(stockData)
      ? {
          available: false,
          modelLevel: "fcff",
          reason:
            "금융업은 예금·보험부채가 영업자산이므로 일반 FCFF 모형을 적용하지 않습니다. 배당할인 또는 초과이익 모형이 필요합니다.",
        }
      : calculateEnterpriseFcffValuation({
          history: fcffPackage?.history || [],
          currentPrice: valuationPrice,
          marketCap: absoluteMarketCap,
          cash: latestBalance.cash,
          totalDebt:
            (Number(latestBalance.shortTermDebt) || 0) +
            (Number(latestBalance.longTermDebt) || 0),
          sharesOutstanding: reportedShares,
          beta: merged.values.beta,
          riskFreeRate: riskInputs.riskFreeRate,
          riskFreeAsOf: riskInputs.riskFreeAsOf,
          riskFreeSource: riskInputs.riskFreeSource,
          equityRiskPremium: riskInputs.equityRiskPremium,
          equityRiskPremiumSource: riskInputs.equityRiskPremiumSource,
          interestExpense: latestBalance.interestExpense,
          taxRate: latestFcff.taxRate,
          currency: stockData.currency || "USD",
          source: fcffPackage?.source || "FINNHUB / SEC annual filings",
          asOf: latestBalance.periodEnd || null,
          terminalGrowthRate: 0.02,
        });

    return {
      supported: true,
      market: "us",
      financials: merged.values,
      metricMetadata: merged.metricMetadata,
      yahooSymbol: yahoo?.symbol || ticker,
      peers: validPers,
      peerAvgPer,
      insider,
      news,
      valuation,
    };
  } catch (e) {
    throw new functions.https.HttpsError("internal", "미시경제 분석 중 오류: " + e.message);
  }
  }
);

// ═══════════════════════════════════════════════════════════
// 8. 종목명/티커 자동완성 검색
// ═══════════════════════════════════════════════════════════

exports.searchStockByName = functions.https.onCall(async (data, context) => {
  requireConfiguredAppCheck(context);
  await enforceQuota(context, "stock_autocomplete", 120, 60);
  // firebase-functions v7의 Gen 2 callable은 요청 본문을 data.data에 넣는다.
  // v1 호출 형태도 지원하도록 둘 다 허용한다.
  const requestData = data?.data ?? data;
  const query = (requestData?.query || "").trim();
  if (query.length === 0) return { results: [] };

  const db = admin.firestore();
  const tickerQuery = query.toUpperCase();

  try {
    // 정확한 티커는 먼저 보장한다. (예: "000020" → 동화약품)
    // 그 뒤 접두 검색을 더해 "AA" → AAPL 같은 자동완성도 지원한다.
    const directIds = [
      `us_${tickerQuery}`,
      /^\d{1,6}$/.test(tickerQuery)
        ? `kr_${tickerQuery.padStart(6, "0")}`
        : null,
    ].filter(Boolean);
    const [directDocs, exactTickerSnap, tickerSnap, nameSnap] = await Promise.all([
      Promise.all(
        directIds.map((documentId) =>
          db.collection("stockData").doc(documentId).get()
        )
      ),
      db.collection("stockData").where("ticker", "==", tickerQuery).limit(8).get(),
      db
        .collection("stockData")
        .orderBy("ticker")
        .startAt(tickerQuery)
        .endAt(tickerQuery + "\uf8ff")
        .limit(8)
        .get(),
      db
        .collection("stockData")
        .orderBy("name")
        .startAt(query)
        .endAt(query + "\uf8ff")
        .limit(8)
        .get(),
    ]);

    console.log("stock search", {
      query,
      exactTickerCount: exactTickerSnap.size,
      tickerPrefixCount: tickerSnap.size,
      namePrefixCount: nameSnap.size,
    });

    const seen = new Set();
    const results = [];
    for (const d of [
      ...directDocs.filter((document) => document.exists),
      ...exactTickerSnap.docs,
      ...tickerSnap.docs,
      ...nameSnap.docs,
    ]) {
      const s = d.data();
      const [documentMarket, ...documentTickerParts] = d.id.split("_");
      const resolvedTicker = s.ticker || documentTickerParts.join("_");
      const resolvedMarket = s.market || documentMarket;
      const key = `${resolvedMarket}_${resolvedTicker}`;
      if (!seen.has(key)) {
        seen.add(key);
        results.push({
          ticker: resolvedTicker,
          name: s.name || resolvedTicker,
          market: resolvedMarket,
        });
      }
    }

    return { results: results.slice(0, 10) };
  } catch (e) {
    throw new functions.https.HttpsError("internal", "검색 중 오류: " + e.message);
  }
});

// ═══════════════════════════════════════════════════════════
// 9. DART(전자공시시스템) 연동 - 한국 종목 재무비율/내부자거래/공시
// ═══════════════════════════════════════════════════════════

const DART_BASE = "https://opendart.fss.or.kr/api";

// ─── 1회성: 종목코드 ↔ DART 회사코드 매핑 저장 ───────────────
exports.refreshDartCorpCodeMap = functions.https.onCall(
  { timeoutSeconds: 180, memory: "512MiB", maxInstances: 1 },
  async (data, context) => {
    requireConfiguredAppCheck(context);
    requireAdmin(context);
    await enforceQuota(context, "refresh_dart_corp_map", 2, 60);
    try {
      const apiKey = process.env.DART_API_KEY;
      const url = `${DART_BASE}/corpCode.xml?crtfc_key=${apiKey}`;
      const res = await fetchWithTimeout(url);
      if (!res.ok) throw new Error(`DART corpCode 다운로드 실패 (${res.status})`);

      const arrayBuf = await res.arrayBuffer();
      const buffer = Buffer.from(arrayBuf);

      // 진짜 zip 파일인지 확인 (zip은 항상 'PK'로 시작함). 아니면 DART가 에러 메시지를 보낸 것.
      if (buffer.length < 2 || buffer[0] !== 0x50 || buffer[1] !== 0x4b) {
        const text = buffer.toString("utf-8").slice(0, 300);
        throw new Error(`zip이 아닌 응답을 받았어요. DART 응답 내용: ${text}`);
      }

      const zip = new AdmZip(buffer);
      const xmlText = zip.readAsText(zip.getEntries()[0]);

      const blocks = xmlText.match(/<list>[\s\S]*?<\/list>/g) || [];
      const db = admin.firestore();
      let batch = db.batch();
      let count = 0;
      let batchCount = 0;

      for (const block of blocks) {
        const stockCode = (block.match(/<stock_code>(.*?)<\/stock_code>/) || [])[1]?.trim();
        const corpCode = (block.match(/<corp_code>(.*?)<\/corp_code>/) || [])[1]?.trim();
        const corpName = (block.match(/<corp_name>(.*?)<\/corp_name>/) || [])[1]?.trim();

        if (!stockCode) continue;

        const ref = db.collection("dartCorpMap").doc(stockCode);
        batch.set(ref, { corpCode, corpName });
        batchCount++;
        count++;

        if (batchCount >= 400) {
          await batch.commit();
          batch = db.batch();
          batchCount = 0;
        }
      }
      if (batchCount > 0) await batch.commit();

      return { savedCount: count };
    } catch (e) {
      throw new functions.https.HttpsError("internal", "DART 회사코드 매핑 실패: " + e.message);
    }
  }
);

async function getDartCorpCode(ticker) {
  const db = admin.firestore();
  const snap = await db.collection("dartCorpMap").doc(ticker).get();
  if (!snap.exists) return null;
  return snap.data();
}

// ─── 재무비율 계산 (재무제표 원본 데이터로 직접 계산) ────────
async function getDartFinancialRatios(corpCode, marketCapHundredMillion = null) {
  const apiKey = process.env.DART_API_KEY;
  const thisYear = new Date().getFullYear();

  for (const year of [thisYear - 1, thisYear - 2]) {
    const url =
      `${DART_BASE}/fnlttSinglAcntAll.json?crtfc_key=${apiKey}` +
      `&corp_code=${corpCode}&bsns_year=${year}&reprt_code=11011&fs_div=CFS`;
    const res = await fetchWithTimeout(url);
    if (!res.ok) continue;
    const json = await res.json();
    if (json.status !== "000" || !json.list) continue;

    const list = json.list;
    const find = (keyword, sjDiv) => {
      const rows = list.filter(
        (row) =>
          (!sjDiv ||
            row.sj_div === sjDiv ||
            (sjDiv === "INCOME" && ["IS", "CIS"].includes(row.sj_div))) &&
          row.account_nm?.includes(keyword)
      );
      return rows.find((row) => row.account_nm === keyword) || rows[0];
    };

    // DART uses IS for some issuers and CIS for others (including S-Oil).
    const revenue = find("매출액", "INCOME") || find("영업수익", "INCOME");
    const grossProfit = find("매출총이익", "INCOME");
    const opIncome = find("영업이익", "INCOME");
    const netIncome = find("당기순이익", "INCOME");
    const totalEquity = find("자본총계", "BS");
    const totalLiab = find("부채총계", "BS");
    const currentAssets = find("유동자산", "BS");
    const currentLiabilities = find("유동부채", "BS");
    const cash = find("현금및현금성자산", "BS");
    const shortBorrowings = find("단기차입금", "BS");
    const longBorrowings = find("장기차입금", "BS");
    const bonds = find("사채", "BS");
    const pretaxIncome = find("법인세비용차감전순이익", "INCOME");
    const incomeTax = find("법인세비용", "INCOME");
    const operatingCashFlow =
      find("영업활동으로 인한 현금흐름", "CF") || find("영업활동현금흐름", "CF");
    const tangibleAssetPurchase = find("유형자산의 취득", "CF");
    const intangibleAssetPurchase = find("무형자산의 취득", "CF");

    const toNum = (r) => (r ? Number(r.thstrm_amount.replace(/,/g, "")) : null);
    const rev = toNum(revenue);
    const eq = toNum(totalEquity);
    const currentAssetsAmount = toNum(currentAssets);
    const currentLiabilitiesAmount = toNum(currentLiabilities);
    const netIncomeAmount = toNum(netIncome);
    const operatingIncomeAmount = toNum(opIncome);
    const pretaxIncomeAmount = toNum(pretaxIncome);
    const incomeTaxAmount = toNum(incomeTax);
    const interestDebt =
      (toNum(shortBorrowings) || 0) + (toNum(longBorrowings) || 0) + (toNum(bonds) || 0);
    const investedCapital = eq + interestDebt - (toNum(cash) || 0);
    const taxRate =
      pretaxIncomeAmount > 0 && incomeTaxAmount != null
        ? Math.max(0, Math.min(0.4, incomeTaxAmount / pretaxIncomeAmount))
        : 0.24;
    const marketCap = marketCapHundredMillion
      ? marketCapHundredMillion * 100000000
      : null;
    const historicalGrowth =
      netIncome?.frmtrm_amount && Number(String(netIncome.frmtrm_amount).replace(/,/g, "")) > 0
        ? ((netIncomeAmount / Number(String(netIncome.frmtrm_amount).replace(/,/g, ""))) - 1) * 100
        : null;
    const calculatedPer = marketCap && netIncomeAmount > 0 ? marketCap / netIncomeAmount : null;
    const operatingCash = toNum(operatingCashFlow);
    const capex =
      Math.abs(toNum(tangibleAssetPurchase) || 0) +
      Math.abs(toNum(intangibleAssetPurchase) || 0);
    const freeCashFlow = operatingCash == null ? null : operatingCash - capex;

    if (rev == null || eq == null) continue;

    return {
      year,
      gpm: grossProfit ? +((toNum(grossProfit) / rev) * 100).toFixed(1) : null,
      opMargin: opIncome ? +((toNum(opIncome) / rev) * 100).toFixed(1) : null,
      niMargin: netIncome ? +((toNum(netIncome) / rev) * 100).toFixed(1) : null,
      roe: netIncome && eq ? +((toNum(netIncome) / eq) * 100).toFixed(1) : null,
      roic:
        investedCapital > 0 && operatingIncomeAmount != null
          ? +((operatingIncomeAmount * (1 - taxRate) / investedCapital) * 100).toFixed(1)
          : null,
      peg:
        calculatedPer > 0 && historicalGrowth > 0
          ? +(calculatedPer / historicalGrowth).toFixed(2)
          : null,
      pegBasis: historicalGrowth > 0 ? "historical-net-income-growth" : null,
      debtRatio: totalLiab && eq ? +(toNum(totalLiab) / eq).toFixed(2) : null,
      currentRatio:
        currentAssetsAmount != null && currentLiabilitiesAmount > 0
          ? +((currentAssetsAmount / currentLiabilitiesAmount) * 100).toFixed(1)
          : null,
      pfcf:
        marketCapHundredMillion && freeCashFlow > 0
          ? +((marketCapHundredMillion * 100000000) / freeCashFlow).toFixed(2)
          : null,
      freeCashFlow,
    };
  }
  return null;
}

// ─── 내부자(임원·주요주주) 지분 변동 ──────────────────────────
async function getDartInsiderChanges(corpCode) {
  const apiKey = process.env.DART_API_KEY;
  const url = `${DART_BASE}/elestock.json?crtfc_key=${apiKey}&corp_code=${corpCode}`;
  const res = await fetchWithTimeout(url);
  if (!res.ok) return null;
  const json = await res.json();
  if (json.status !== "000" || !json.list) return { netShares: 0, recentTransactions: [] };

  const toNum = (v) => Number((v || "0").toString().replace(/,/g, "")) || 0;
  let netShares = 0;
  const recentTransactions = json.list.slice(0, 5).map((r) => {
    const change = toNum(r.sp_stock_lmp_irds_cnt);
    netShares += change;
    return { name: r.repror, change, transactionDate: r.rcept_dt };
  });

  return { netShares, recentTransactions };
}

// ─── 최근 공시 목록 ───────────────────────────────────────────
async function getDartDisclosures(corpCode) {
  const apiKey = process.env.DART_API_KEY;
  const to = new Date();
  const from = new Date();
  from.setDate(from.getDate() - 30);
  const fmt = (d) => d.toISOString().slice(0, 10).replace(/-/g, "");

  const url =
    `${DART_BASE}/list.json?crtfc_key=${apiKey}&corp_code=${corpCode}` +
    `&bgn_de=${fmt(from)}&end_de=${fmt(to)}&page_count=5`;
  const res = await fetchWithTimeout(url);
  if (!res.ok) return [];
  const json = await res.json();
  if (json.status !== "000" || !json.list) return [];

  return json.list.map((r) => ({
    headline: r.report_nm,
    source: "DART",
    url: `https://dart.fss.or.kr/dsaf001/main.do?rcpNo=${r.rcept_no}`,
    datetime: `${r.rcept_dt.slice(0, 4)}-${r.rcept_dt.slice(4, 6)}-${r.rcept_dt.slice(6, 8)}`,
  }));
}

Object.assign(
  exports,
  createRecommendationFunctions({
    functions,
    admin,
    requireConfiguredAppCheck,
    enforceQuota,
    sanitizeForJson,
  })
);

// ── 시점 데이터 저장소 ─────────────────────────────────────────────────────
// historicalPrices/{market_ticker}/daily/{YYYY-MM-DD}
// fundamentalSnapshots/{market_ticker}/points/{availableFrom_period}
// universeSnapshots/{market_YYYY-MM-DD}/members/{ticker}
async function commitPointInTimeChunks(operations, size = 400) {
  const db = admin.firestore();
  for (let cursor = 0; cursor < operations.length; cursor += size) {
    const batch = db.batch();
    operations.slice(cursor, cursor + size).forEach(({ ref, data }) => {
      batch.set(ref, data, { merge: true });
    });
    await batch.commit();
  }
}

async function persistHistoricalPrices(
  market,
  ticker,
  rows,
  source,
  { incremental = false } = {}
) {
  const db = admin.firestore();
  const assetId = `${market}_${ticker}`;
  const parent = db.collection("historicalPrices").doc(assetId);
  const existing = incremental ? await parent.get() : null;
  const existingData = existing?.exists ? existing.data() : {};
  const rowsToPersist =
    incremental && existing?.exists && rows.length ? [rows.at(-1)] : rows;
  const firstDate = existingData.firstDate || rows[0]?.date || null;
  const lastDate = [existingData.lastDate, rows.at(-1)?.date]
    .filter(Boolean)
    .sort()
    .at(-1) || null;
  await parent.set(
    {
      market,
      ticker,
      source,
      adjusted: true,
      firstDate,
      lastDate,
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    },
    { merge: true }
  );
  await commitPointInTimeChunks(
    rowsToPersist.map((row) => ({
      ref: parent.collection("daily").doc(row.date),
      data: {
        ...row,
        source,
        adjusted: true,
        ingestedAt: admin.firestore.FieldValue.serverTimestamp(),
      },
    }))
  );
  return rowsToPersist.length;
}

function addIsoDays(value, amount) {
  const date = new Date(`${value}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + amount);
  return date.toISOString().slice(0, 10);
}

function defaultKospi200EndDate() {
  return new Date().toISOString().slice(0, 10);
}

async function initializeKospi200UniverseBackfill(request = {}) {
  const db = admin.firestore();
  const root = db.collection("indexUniverses").doc(KOSPI200_INDEX_ID);
  const existing = await root.get();
  if (existing.exists && existing.data().status === "running" && !request.restart) {
    return existing.data();
  }
  const startDate = request.startDate || "2010-12-31";
  const endDate = request.endDate || defaultKospi200EndDate();
  const dates = monthEndDates(startDate, endDate);
  if (!dates.length) {
    throw new functions.https.HttpsError(
      "invalid-argument",
      "KOSPI200 복원 시작일과 종료일을 확인해 주세요."
    );
  }
  const state = {
    indexId: KOSPI200_INDEX_ID,
    market: "kr",
    displayName: "KOSPI 200",
    status: "running",
    startDate,
    endDate,
    requestedDates: dates,
    cursor: 0,
    validSnapshotCount: 0,
    emptySnapshotCount: 0,
    eventCount: 0,
    knownTickers: {},
    lastMembers: [],
    source: "KODEX 200 official portfolio deposit file",
    sourceFundId: KODEX200_FUND_ID,
    sourceUrl: KODEX200_SOURCE_URL,
    methodology:
      "Monthly observations of the official KODEX 200 portfolio deposit file; " +
      "membership changes are first-observed dates, not asserted exact KRX effective dates.",
    effectiveDatePrecision: "monthly_observed",
    constituentProxy: true,
    historyCoverageNote:
      "The ETF basket can contain cash/substitutions and older snapshots can have fewer " +
      "than 200 securities. Empty or partial observations are retained as quality flags.",
    createdAt: admin.firestore.FieldValue.serverTimestamp(),
    updatedAt: admin.firestore.FieldValue.serverTimestamp(),
  };
  await root.set(state);
  return state;
}

async function processKospi200UniverseChunk(maxMonths = 12) {
  const db = admin.firestore();
  const root = db.collection("indexUniverses").doc(KOSPI200_INDEX_ID);
  const stateDoc = await root.get();
  if (!stateDoc.exists) {
    return initializeKospi200UniverseBackfill();
  }
  const state = stateDoc.data();
  if (state.status === "complete") return state;
  const requestedDates = state.requestedDates || [];
  let cursor = Number(state.cursor) || 0;
  let lastMembers = state.lastMembers || [];
  const knownTickers = state.knownTickers || {};
  let validSnapshotCount = Number(state.validSnapshotCount) || 0;
  let emptySnapshotCount = Number(state.emptySnapshotCount) || 0;
  let eventCount = Number(state.eventCount) || 0;
  const processed = [];

  for (
    let count = 0;
    count < Math.max(1, Math.min(24, maxMonths)) && cursor < requestedDates.length;
    count += 1, cursor += 1
  ) {
    const requestedDate = requestedDates[cursor];
    const snapshot = await fetchKodex200Snapshot(requestedDate);
    if (!snapshot.members.length) {
      emptySnapshotCount += 1;
      processed.push({
        requestedDate,
        observedDate: snapshot.observedDate,
        memberCount: 0,
        quality: "empty",
      });
      await root.set(
        {
          cursor: cursor + 1,
          emptySnapshotCount,
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        },
        { merge: true }
      );
      await sleep(1200);
      continue;
    }
    const snapshotRef = root
      .collection("snapshots")
      .doc(snapshot.observedDate);
    const changes = lastMembers.length
      ? diffMembers(lastMembers, snapshot.members)
      : { added: [], removed: [] };
    const operations = snapshot.members.map((member) => ({
      ref: snapshotRef.collection("members").doc(member.ticker),
      data: {
        ...member,
        indexId: KOSPI200_INDEX_ID,
        market: "kr",
        activeOn: snapshot.observedDate,
        sourceFundId: KODEX200_FUND_ID,
      },
    }));
    const observedAt = admin.firestore.FieldValue.serverTimestamp();
    [...changes.added.map((member) => ({ action: "ADD", member })),
      ...changes.removed.map((member) => ({ action: "REMOVE", member }))]
      .forEach(({ action, member }) => {
        const eventId = `${snapshot.observedDate}_${member.ticker}_${action}`;
        operations.push({
          ref: root.collection("events").doc(eventId),
          data: {
            indexId: KOSPI200_INDEX_ID,
            market: "kr",
            ticker: member.ticker,
            name: member.name,
            action,
            observedOn: snapshot.observedDate,
            previousObservation: state.lastObservedDate || null,
            effectiveDatePrecision: "monthly_observed",
            source: "KODEX 200 official portfolio deposit file",
            sourceFundId: KODEX200_FUND_ID,
            capturedAt: observedAt,
          },
        });
      });
    snapshot.members.forEach((member) => {
      const prior = knownTickers[member.ticker];
      knownTickers[member.ticker] = {
        name: member.name,
        firstObserved: prior?.firstObserved || snapshot.observedDate,
        lastObserved: snapshot.observedDate,
      };
      operations.push({
        ref: db
          .collection("backfillJobs")
          .doc("kospi200")
          .collection("items")
          .doc(member.ticker),
        data: {
          ticker: member.ticker,
          name: member.name,
          market: "kr",
          firstObserved: prior?.firstObserved || snapshot.observedDate,
          lastObserved: snapshot.observedDate,
          ...(prior
            ? {}
            : {
                priceStatus: "pending",
                fundamentalStatus: "pending",
              }),
          sourceUniverse: KOSPI200_INDEX_ID,
          updatedAt: observedAt,
        },
      });
    });
    operations.push({
      ref: snapshotRef,
      data: {
        indexId: KOSPI200_INDEX_ID,
        market: "kr",
        requestedDate,
        observedDate: snapshot.observedDate,
        memberCount: snapshot.members.length,
        rawItemCount: snapshot.rawItemCount,
        addedCount: changes.added.length,
        removedCount: changes.removed.length,
        source: "KODEX 200 official portfolio deposit file",
        sourceFundId: KODEX200_FUND_ID,
        effectiveDatePrecision: "monthly_observed",
        quality:
          snapshot.members.length >= 195 ? "complete_proxy" : "partial_proxy",
        capturedAt: observedAt,
      },
    });
    await commitPointInTimeChunks(operations);
    validSnapshotCount += 1;
    eventCount += changes.added.length + changes.removed.length;
    lastMembers = snapshot.members;
    state.lastObservedDate = snapshot.observedDate;
    processed.push({
      requestedDate,
      observedDate: snapshot.observedDate,
      memberCount: snapshot.members.length,
      added: changes.added.length,
      removed: changes.removed.length,
    });
    await root.set(
      {
        cursor: cursor + 1,
        validSnapshotCount,
        emptySnapshotCount,
        eventCount,
        knownTickers,
        lastMembers,
        uniqueTickerCount: Object.keys(knownTickers).length,
        lastObservedDate: state.lastObservedDate || null,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      },
      { merge: true }
    );
    await sleep(1200);
  }

  const complete = cursor >= requestedDates.length;
  const nextState = {
    cursor,
    status: complete ? "complete" : "running",
    validSnapshotCount,
    emptySnapshotCount,
    eventCount,
    knownTickers,
    lastMembers,
    uniqueTickerCount: Object.keys(knownTickers).length,
    lastObservedDate: state.lastObservedDate || null,
    completedAt: complete
      ? admin.firestore.FieldValue.serverTimestamp()
      : null,
    updatedAt: admin.firestore.FieldValue.serverTimestamp(),
  };
  await root.set(nextState, { merge: true });
  await db.collection("backfillJobs").doc("kospi200").set(
    {
      universeStatus: complete ? "complete" : "running",
      universeCursor: cursor,
      universeTotal: requestedDates.length,
      uniqueTickerCount: Object.keys(knownTickers).length,
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    },
    { merge: true }
  );
  return {
    ...nextState,
    requestedDates: undefined,
    knownTickers: undefined,
    lastMembers: undefined,
    processed,
    totalMonths: requestedDates.length,
  };
}

exports.restoreKospi200Universe = functions.https.onCall(
  { timeoutSeconds: 240, memory: "1GiB", maxInstances: 1 },
  async (data, context) => {
    requireConfiguredAppCheck(context);
    requireAdmin(context);
    await enforceQuota(context, "restore_kospi200_universe", 4, 60);
    try {
      const request = data?.data ?? data ?? {};
      if (request.initialize || request.restart) {
        await initializeKospi200UniverseBackfill(request);
      }
      return await processKospi200UniverseChunk(
        Math.min(6, Number(request.maxMonths) || 3)
      );
    } catch (error) {
      console.error("restoreKospi200Universe failed", error);
      throw new functions.https.HttpsError("failed-precondition", error.message);
    }
  }
);

async function seedCurrentKospi200Backfill() {
  const db = admin.firestore();
  const today = defaultKospi200EndDate();
  let snapshot = null;
  for (let offset = 0; offset >= -10; offset -= 1) {
    const candidate = await fetchKodex200Snapshot(addIsoDays(today, offset));
    if (!snapshot || candidate.members.length > snapshot.members.length) {
      snapshot = candidate;
    }
    if (candidate.members.length >= 200) break;
  }
  if (!snapshot || snapshot.members.length < 190) {
    throw new Error(
      `KODEX 200 current basket is unexpectedly incomplete (${snapshot?.members.length || 0})`
    );
  }
  const root = db.collection("indexUniverses").doc(KOSPI200_INDEX_ID);
  const snapshotRef = root.collection("snapshots").doc(snapshot.observedDate);
  const timestamp = admin.firestore.FieldValue.serverTimestamp();
  const operations = snapshot.members.flatMap((member) => [
    {
      ref: snapshotRef.collection("members").doc(member.ticker),
      data: {
        ...member,
        indexId: KOSPI200_INDEX_ID,
        market: "kr",
        activeOn: snapshot.observedDate,
        sourceFundId: KODEX200_FUND_ID,
      },
    },
    {
      ref: db
        .collection("backfillJobs")
        .doc("kospi200")
        .collection("items")
        .doc(member.ticker),
      data: {
        ticker: member.ticker,
        name: member.name,
        market: "kr",
        firstObserved: snapshot.observedDate,
        lastObserved: snapshot.observedDate,
        priceStatus: "pending",
        fundamentalStatus: "pending",
        sourceUniverse: KOSPI200_INDEX_ID,
        updatedAt: timestamp,
      },
    },
  ]);
  operations.push({
    ref: snapshotRef,
    data: {
      indexId: KOSPI200_INDEX_ID,
      market: "kr",
      requestedDate: today,
      observedDate: snapshot.observedDate,
      memberCount: snapshot.members.length,
      rawItemCount: snapshot.rawItemCount,
      source: "KODEX 200 official portfolio deposit file",
      sourceFundId: KODEX200_FUND_ID,
      effectiveDatePrecision: "daily_observed",
      quality: "complete_proxy",
      capturedAt: timestamp,
    },
  });
  await commitPointInTimeChunks(operations);
  await root.set(
    {
      currentObservedDate: snapshot.observedDate,
      currentMemberCount: snapshot.members.length,
      source: "KODEX 200 official portfolio deposit file",
      sourceFundId: KODEX200_FUND_ID,
      sourceUrl: KODEX200_SOURCE_URL,
      constituentProxy: true,
      updatedAt: timestamp,
    },
    { merge: true }
  );
  await db.collection("backfillJobs").doc("kospi200").set(
    {
      status: "queued",
      currentUniverseDate: snapshot.observedDate,
      currentUniverseCount: snapshot.members.length,
      updatedAt: timestamp,
    },
    { merge: true }
  );
  return {
    observedDate: snapshot.observedDate,
    memberCount: snapshot.members.length,
    queued: snapshot.members.length,
  };
}

exports.seedCurrentKospi200Backfill = functions.https.onCall(
  { timeoutSeconds: 180, memory: "1GiB", maxInstances: 1 },
  async (_data, context) => {
    requireConfiguredAppCheck(context);
    requireAdmin(context);
    await enforceQuota(context, "seed_kospi200_backfill", 2, 60);
    try {
      return await seedCurrentKospi200Backfill();
    } catch (error) {
      console.error("seedCurrentKospi200Backfill failed", error);
      throw new functions.https.HttpsError("failed-precondition", error.message);
    }
  }
);

exports.backfillHistoricalPrices = functions.https.onCall(
  { timeoutSeconds: 300, memory: "1GiB", maxInstances: 1 },
  async (data, context) => {
    requireConfiguredAppCheck(context);
    requireAdmin(context);
    await enforceQuota(context, "backfill_historical_prices", 4, 60);
    const request = data?.data ?? data ?? {};
    const tickers = [
      ...new Set(
        (request.tickers || []).map((ticker) =>
          String(ticker).trim().padStart(6, "0")
        )
      ),
    ].slice(0, 3);
    const start = backtestDate(request.startDate);
    const end = backtestDate(request.endDate);
    if (request.market !== "kr" || !tickers.length) {
      throw new functions.https.HttpsError(
        "invalid-argument",
        "현재 백필은 한국 종목코드 최대 10개를 지원합니다."
      );
    }
    if (!start || !end || start >= end || (end - start) / 86400000 > 3653) {
      throw new functions.https.HttpsError(
        "invalid-argument",
        "올바른 10년 이내 기간을 입력해주세요."
      );
    }
    const results = [];
    for (const ticker of tickers) {
      try {
        const rows = await fetchKisBacktestHistory(
          ticker,
          request.startDate,
          request.endDate,
          0
        );
        const count = await persistHistoricalPrices(
          "kr",
          ticker,
          rows,
          "KIS"
        );
        results.push({ ticker, success: true, count });
      } catch (error) {
        results.push({ ticker, success: false, error: error.message });
      }
      await sleep(1200);
    }
    return { results, schemaVersion: 1 };
  }
);

async function captureCurrentPointInTimeState() {
  const db = admin.firestore();
  const today = new Date().toISOString().slice(0, 10);
  const snapshot = await db.collection("stockData").get();
  const stocks = snapshot.docs.map((doc) => doc.data());
  const operations = [];
  const metricsFields = [
    "per",
    "pbr",
    "pfcf",
    "roe",
    "roic",
    "gpm",
    "opMargin",
    "niMargin",
    "debtRatio",
    "eps",
    "bps",
    "marketCap",
  ];

  stocks.forEach((stock) => {
    const market = stock.market || "kr";
    const assetId = `${market}_${stock.ticker}`;
    const metrics = Object.fromEntries(
      metricsFields.map((field) => [field, stock[field] ?? null])
    );
    operations.push({
      ref: db
        .collection("fundamentalSnapshots")
        .doc(assetId)
        .collection("points")
        .doc(`${today}_current`),
      data: {
        market,
        ticker: stock.ticker,
        name: stock.name || stock.ticker,
        availableFrom: today,
        periodEnd: null,
        filingDate: null,
        source:
          market === "kr"
            ? "KIS+DART current snapshot"
            : "Finnhub current snapshot",
        pointInTime: true,
        historicalBackfill: false,
        metrics,
        capturedAt: admin.firestore.FieldValue.serverTimestamp(),
      },
    });
  });

  const byMarket = new Map();
  stocks.forEach((stock) => {
    const market = stock.market || "kr";
    if (!byMarket.has(market)) byMarket.set(market, []);
    byMarket.get(market).push({
      ticker: stock.ticker,
      name: stock.name || stock.ticker,
      marketCategory: stock.marketCategory || null,
      exchangeMic: stock.exchangeMic || null,
    });
  });
  byMarket.forEach((members, market) => {
    members.forEach((member) => {
      operations.push({
        ref: db
          .collection("universeSnapshots")
          .doc(`${market}_${today}`)
          .collection("members")
          .doc(member.ticker),
        data: { ...member, activeOn: today },
      });
    });
    operations.push({
      ref: db.collection("universeSnapshots").doc(`${market}_${today}`),
      data: {
        market,
        asOf: today,
        memberCount: members.length,
        source: "stockData observed universe",
        historicalBackfill: false,
        capturedAt: admin.firestore.FieldValue.serverTimestamp(),
      },
    });
  });
  await commitPointInTimeChunks(operations);
  return {
    asOf: today,
    fundamentalCount: stocks.length,
    markets: Object.fromEntries(
      [...byMarket.entries()].map(([market, members]) => [
        market,
        members.length,
      ])
    ),
  };
}

exports.capturePointInTimeSnapshots = functions.https.onCall(
  { timeoutSeconds: 300, memory: "1GiB", maxInstances: 1 },
  async (_data, context) => {
    requireConfiguredAppCheck(context);
    requireAdmin(context);
    await enforceQuota(context, "capture_point_in_time", 2, 60);
    return captureCurrentPointInTimeState();
  }
);

async function loadPointInTimeAsset(market, ticker, startDate, endDate) {
  const db = admin.firestore();
  const assetId = `${market}_${ticker}`;
  const warmup = backtestDate(startDate);
  warmup.setUTCDate(warmup.getUTCDate() - 450);
  const warmupDate = warmup.toISOString().slice(0, 10);
  const [priceSnapshot, fundamentalSnapshot, stockDocument] = await Promise.all([
    db
      .collection("historicalPrices")
      .doc(assetId)
      .collection("daily")
      .where(admin.firestore.FieldPath.documentId(), ">=", warmupDate)
      .where(admin.firestore.FieldPath.documentId(), "<=", endDate)
      .orderBy(admin.firestore.FieldPath.documentId())
      .get(),
    db
      .collection("fundamentalSnapshots")
      .doc(assetId)
      .collection("points")
      .where("availableFrom", "<=", endDate)
      .orderBy("availableFrom")
      .get(),
    db.collection("stockData").doc(assetId).get(),
  ]);
  return {
    ticker,
    name: stockDocument.exists
      ? stockDocument.data().name || ticker
      : ticker,
    prices: priceSnapshot.docs.map((doc) => doc.data()),
    snapshots: fundamentalSnapshot.docs.map((doc) => doc.data()),
  };
}

function observationRanges(indexes, dates) {
  if (!indexes.length) return [];
  const ranges = [];
  let startIndex = indexes[0];
  let previousIndex = indexes[0];
  for (const index of indexes.slice(1)) {
    if (index !== previousIndex + 1) {
      ranges.push({
        start: dates[startIndex],
        end: dates[previousIndex],
      });
      startIndex = index;
    }
    previousIndex = index;
  }
  ranges.push({ start: dates[startIndex], end: dates[previousIndex] });
  return ranges;
}

async function materializeKospi200MembershipRanges() {
  const db = admin.firestore();
  const root = db.collection("indexUniverses").doc(KOSPI200_INDEX_ID);
  const snapshots = await root.collection("snapshots").orderBy("observedDate").get();
  const dates = snapshots.docs.map(
    (doc) => doc.data().observedDate || doc.id
  );
  const observations = new Map();
  for (let index = 0; index < snapshots.docs.length; index += 1) {
    const members = await snapshots.docs[index].ref.collection("members").get();
    members.docs.forEach((member) => {
      if (!observations.has(member.id)) {
        observations.set(member.id, {
          ticker: member.id,
          name: member.data().name || member.id,
          indexes: [],
        });
      }
      observations.get(member.id).indexes.push(index);
    });
  }
  const membersRoot = root.collection("memberships");
  await commitPointInTimeChunks(
    [...observations.values()].map((member) => ({
      ref: membersRoot.doc(member.ticker),
      data: {
        indexId: KOSPI200_INDEX_ID,
        market: "kr",
        ticker: member.ticker,
        name: member.name,
        ranges: observationRanges(member.indexes, dates),
        observationCount: member.indexes.length,
        firstObserved: dates[member.indexes[0]],
        lastObserved: dates[member.indexes.at(-1)],
        effectiveDatePrecision: "monthly_observed",
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      },
    }))
  );
  await root.set(
    {
      materializedMembershipCount: observations.size,
      materializedSnapshotCount: dates.length,
      membershipsUpdatedAt: admin.firestore.FieldValue.serverTimestamp(),
    },
    { merge: true }
  );
  return {
    memberCount: observations.size,
    snapshotCount: dates.length,
    firstDate: dates[0] || null,
    lastDate: dates.at(-1) || null,
  };
}

exports.materializeKospi200Memberships = functions.https.onCall(
  { timeoutSeconds: 300, memory: "1GiB", maxInstances: 1 },
  async (_data, context) => {
    requireConfiguredAppCheck(context);
    requireAdmin(context);
    await enforceQuota(context, "materialize_kospi200", 2, 60);
    return materializeKospi200MembershipRanges();
  }
);

async function loadKospi200BacktestAssets(startDate, endDate) {
  const db = admin.firestore();
  const membershipSnapshot = await db
    .collection("indexUniverses")
    .doc(KOSPI200_INDEX_ID)
    .collection("memberships")
    .get();
  const memberships = membershipSnapshot.docs
    .map((doc) => doc.data())
    .filter((member) =>
      (member.ranges || []).some(
        (range) => range.start <= endDate && range.end >= startDate
      )
    );
  const assets = [];
  const skipped = [];
  for (let cursor = 0; cursor < memberships.length; cursor += 12) {
    const chunk = memberships.slice(cursor, cursor + 12);
    const loaded = await Promise.all(
      chunk.map(async (member) => {
        const asset = await loadPointInTimeAsset(
          "kr",
          member.ticker,
          startDate,
          endDate
        );
        asset.membershipRanges = member.ranges || [];
        return asset;
      })
    );
    loaded.forEach((asset) => {
      if (asset.prices.length >= 20 && asset.snapshots.length) assets.push(asset);
      else skipped.push({
        ticker: asset.ticker,
        missingPrice: asset.prices.length < 20,
        missingFundamentals: asset.snapshots.length === 0,
      });
    });
  }
  return { assets, skipped, requestedMemberCount: memberships.length };
}

exports.runPortfolioBacktest = functions.https.onCall(
  { timeoutSeconds: 300, memory: "1GiB" },
  async (data, context) => {
    requireConfiguredAppCheck(context);
    await enforceQuota(context, "portfolio_backtest", 10, 60);
    const request = data?.data ?? data ?? {};
    const useKospi200Universe = request.universeMode === "kospi200";
    const tickers = [
      ...new Set(
        (request.tickers || []).map((ticker) =>
          String(ticker).trim().padStart(6, "0")
        )
      ),
    ].slice(0, 50);
    const config = {
      market: request.market || "kr",
      startDate: request.startDate,
      endDate: request.endDate,
      initialCapital: Math.max(100000, Number(request.initialCapital) || 10000000),
      strategy: request.strategy || "value_quality",
      topN: Math.max(2, Math.min(30, Number(request.topN) || 10)),
      rebalanceFrequency: ["monthly", "quarterly", "annual"].includes(
        request.rebalanceFrequency
      )
        ? request.rebalanceFrequency
        : "quarterly",
      commissionPct: Math.max(0, Number(request.commissionPct) || 0),
      slippagePct: Math.max(0, Number(request.slippagePct) || 0),
      factorWeights: request.factorWeights || {},
    };
    const start = backtestDate(config.startDate);
    const end = backtestDate(config.endDate);
    if (
      config.market !== "kr" ||
      !start ||
      !end ||
      start >= end ||
      (!useKospi200Universe && tickers.length < 2)
    ) {
      throw new functions.https.HttpsError(
        "invalid-argument",
        "한국 종목코드 2~50개와 올바른 기간을 입력해주세요."
      );
    }
    if (!SUPPORTED_PORTFOLIO_STRATEGIES.has(config.strategy)) {
      throw new functions.https.HttpsError(
        "invalid-argument",
        "지원하지 않는 가치·퀄리티 전략입니다."
      );
    }
    try {
      const universeLoad = useKospi200Universe
        ? await loadKospi200BacktestAssets(config.startDate, config.endDate)
        : null;
      const loaded = useKospi200Universe
        ? universeLoad.assets
        : await Promise.all(
            tickers.map((ticker) =>
              loadPointInTimeAsset("kr", ticker, config.startDate, config.endDate)
            )
          );
      const benchmark = await loadPointInTimeAsset(
        "kr",
        "069500",
        config.startDate,
        config.endDate
      );
      const missingPrices = loaded
        .filter((asset) => asset.prices.length < 20)
        .map((asset) => asset.ticker);
      const missingSnapshots = loaded
        .filter((asset) => asset.snapshots.length === 0)
        .map((asset) => asset.ticker);
      if (
        benchmark.prices.length < 20 ||
        (!useKospi200Universe && missingPrices.length)
      ) {
        throw new Error(
          `가격 백필이 필요합니다: ${[
            ...(benchmark.prices.length < 20 ? ["069500"] : []),
            ...missingPrices,
          ].join(", ")}`
        );
      }
      if (!useKospi200Universe && missingSnapshots.length) {
        throw new Error(
          `공시 시점 스냅샷이 필요합니다: ${missingSnapshots.join(", ")}`
        );
      }
      const result = calculatePortfolioBacktest({
        assets: loaded,
        benchmark,
        config,
      });
      const stableInput = JSON.stringify({
        tickers: useKospi200Universe
          ? loaded.map((asset) => asset.ticker).sort()
          : [...tickers].sort(),
        ...config,
        factorWeights: Object.fromEntries(
          Object.entries(config.factorWeights).sort(([left], [right]) =>
            left.localeCompare(right)
          )
        ),
      });
      return {
        ...result,
        config: {
          ...config,
          universeMode: useKospi200Universe ? "kospi200" : "manual",
          tickers: useKospi200Universe
            ? loaded.map((asset) => asset.ticker)
            : tickers,
        },
        resultId: crypto
          .createHash("sha256")
          .update(stableInput)
          .digest("hex")
          .slice(0, 12),
        data: {
          source: "Firestore point-in-time snapshots",
          pointInTimeFundamentals: true,
          universeMemberCount: loaded.length,
          requestedUniverseMemberCount:
            universeLoad?.requestedMemberCount || loaded.length,
          skippedUniverseMembers: universeLoad?.skipped || [],
          universeMode: useKospi200Universe
            ? "KOSPI200 monthly point-in-time"
            : "manual",
          benchmark: "069500",
        },
        warnings: [
          "유니버스 스냅샷이 존재하는 날짜 이후만 생존편향을 통제할 수 있습니다.",
          "스냅샷의 availableFrom 이전에는 해당 재무정보를 사용하지 않습니다.",
        ],
      };
    } catch (error) {
      console.error("runPortfolioBacktest failed", error);
      throw new functions.https.HttpsError("failed-precondition", error.message);
    }
  }
);

function dartNumber(value) {
  if (value == null || value === "") return null;
  const parsed = Number(String(value).replace(/,/g, ""));
  return Number.isFinite(parsed) ? parsed : null;
}

function findDartAccount(rows, patterns, statement) {
  const normalized = patterns.map((pattern) => pattern.toLowerCase());
  const found = rows.find((row) => {
    if (statement && row.sj_div !== statement) return false;
    const searchable = `${row.account_id || ""} ${row.account_nm || ""}`.toLowerCase();
    return normalized.some((pattern) => searchable.includes(pattern));
  });
  return found ? dartNumber(found.thstrm_amount) : null;
}

async function fetchDartAnnualReports(corpCode, startYear, endYear) {
  const apiKey = process.env.DART_API_KEY;
  const begin = `${startYear}0101`;
  const end = `${Math.min(endYear + 1, new Date().getFullYear())}1231`;
  const url =
    `${DART_BASE}/list.json?crtfc_key=${apiKey}&corp_code=${corpCode}` +
    `&bgn_de=${begin}&end_de=${end}&pblntf_ty=A&page_count=100`;
  const response = await fetchWithTimeout(url);
  if (!response.ok) throw new Error(`DART 공시목록 조회 실패 (${response.status})`);
  const json = await response.json();
  if (json.status !== "000") {
    if (json.status === "013") return [];
    throw new Error(json.message || "DART 공시목록 조회 실패");
  }
  const byYear = new Map();
  (json.list || []).forEach((report) => {
    if (!report.report_nm?.includes("사업보고서")) return;
    const match = report.report_nm.match(/\((\d{4})\./);
    const businessYear = match ? Number(match[1]) : null;
    if (
      !businessYear ||
      businessYear < startYear ||
      businessYear > endYear ||
      byYear.has(businessYear)
    ) {
      return;
    }
    byYear.set(businessYear, {
      businessYear,
      receiptNo: report.rcept_no,
      filingDate: `${report.rcept_dt.slice(0, 4)}-${report.rcept_dt.slice(4, 6)}-${report.rcept_dt.slice(6, 8)}`,
      reportName: report.report_nm,
    });
  });
  return [...byYear.values()].sort(
    (left, right) => left.businessYear - right.businessYear
  );
}

async function fetchDartAnnualAccounts(corpCode, businessYear) {
  const apiKey = process.env.DART_API_KEY;
  for (const fsDiv of ["CFS", "OFS"]) {
    const url =
      `${DART_BASE}/fnlttSinglAcntAll.json?crtfc_key=${apiKey}` +
      `&corp_code=${corpCode}&bsns_year=${businessYear}` +
      `&reprt_code=11011&fs_div=${fsDiv}`;
    const response = await fetchWithTimeout(url);
    if (!response.ok) continue;
    const json = await response.json();
    if (json.status === "000" && json.list?.length) {
      return { rows: json.list, fsDiv };
    }
  }
  return null;
}

async function fetchDartIssuedShares(corpCode, businessYear) {
  const apiKey = process.env.DART_API_KEY;
  const url =
    `${DART_BASE}/stockTotqySttus.json?crtfc_key=${apiKey}` +
    `&corp_code=${corpCode}&bsns_year=${businessYear}&reprt_code=11011`;
    const response = await fetchWithTimeout(url);
  if (!response.ok) return null;
  const json = await response.json();
  if (json.status !== "000" || !json.list?.length) return null;
  const common = json.list.find((row) =>
    String(row.se || "").includes("보통")
  );
  return dartNumber(common?.distb_stock_co || common?.istc_totqy);
}

async function nearestHistoricalPrice(ticker, filingDate) {
  const end = backtestDate(filingDate);
  const start = shiftUtcDays(end, -15);
  const rows = await fetchKisBacktestHistory(
    ticker,
    start.toISOString().slice(0, 10),
    filingDate,
    0
  );
  if (rows.length) {
    await persistHistoricalPrices("kr", ticker, rows, "KIS");
  }
  return rows.at(-1) || null;
}

function buildDartPointInTimeMetrics(accounts, shares, price) {
  const rows = accounts.rows;
  const revenue = findDartAccount(
    rows,
    ["ifrs-full_revenue", "dart_revenue", "매출액", "영업수익"],
    "IS"
  );
  const grossProfit = findDartAccount(
    rows,
    ["ifrs-full_grossprofit", "매출총이익"],
    "IS"
  );
  const operatingIncome = findDartAccount(
    rows,
    ["dart_operatingincomeloss", "영업이익"],
    "IS"
  );
  const netIncome = findDartAccount(
    rows,
    ["ifrs-full_profitloss", "당기순이익"],
    "IS"
  );
  const equity = findDartAccount(
    rows,
    ["ifrs-full_equity", "자본총계"],
    "BS"
  );
  const liabilities = findDartAccount(
    rows,
    ["ifrs-full_liabilities", "부채총계"],
    "BS"
  );
  const cash = findDartAccount(
    rows,
    ["cashandcashequivalents", "현금및현금성자산"],
    "BS"
  );
  const borrowings = findDartAccount(
    rows,
    ["borrowings", "차입금"],
    "BS"
  );
  const bonds = findDartAccount(
    rows,
    ["bondsissued", "사채"],
    "BS"
  );
  const pretaxIncome = findDartAccount(
    rows,
    ["profitlossbeforetax", "법인세비용차감전"],
    "IS"
  );
  const incomeTax = findDartAccount(
    rows,
    ["incometaxexpensecontinuingoperations", "법인세비용"],
    "IS"
  );
  const operatingCashFlow = findDartAccount(
    rows,
    ["cashflowsfromusedinoperatingactivities", "영업활동현금흐름"],
    "CF"
  );
  const tangibleCapex = Math.abs(
    findDartAccount(rows, ["purchaseofpropertyplantandequipment", "유형자산의 취득"], "CF") || 0
  );
  const intangibleCapex = Math.abs(
    findDartAccount(rows, ["purchaseofintangibleassets", "무형자산의 취득"], "CF") || 0
  );
  const freeCashFlow =
    operatingCashFlow == null
      ? null
      : operatingCashFlow - tangibleCapex - intangibleCapex;
  const marketCap = shares && price ? shares * price : null;
  const taxRate =
    pretaxIncome > 0 && incomeTax != null
      ? Math.max(0, Math.min(0.5, incomeTax / pretaxIncome))
      : null;
  const investedCapital =
    equity != null
      ? equity + (borrowings || 0) + (bonds || 0) - (cash || 0)
      : null;
  return {
    per:
      marketCap && netIncome > 0 ? +(marketCap / netIncome).toFixed(4) : null,
    pbr: marketCap && equity > 0 ? +(marketCap / equity).toFixed(4) : null,
    pfcf:
      marketCap && freeCashFlow > 0
        ? +(marketCap / freeCashFlow).toFixed(4)
        : null,
    roe: equity && netIncome != null ? +((netIncome / equity) * 100).toFixed(4) : null,
    roic:
      investedCapital > 0 && operatingIncome != null && taxRate != null
        ? +(
            (operatingIncome * (1 - taxRate) / investedCapital) *
            100
          ).toFixed(4)
        : null,
    gpm:
      revenue && grossProfit != null
        ? +((grossProfit / revenue) * 100).toFixed(4)
        : null,
    opMargin:
      revenue && operatingIncome != null
        ? +((operatingIncome / revenue) * 100).toFixed(4)
        : null,
    niMargin:
      revenue && netIncome != null
        ? +((netIncome / revenue) * 100).toFixed(4)
        : null,
    debtRatio:
      equity && liabilities != null
        ? +(liabilities / equity).toFixed(4)
        : null,
    marketCap,
    revenue,
    operatingIncome,
    netIncome,
    equity,
    liabilities,
    cash,
    borrowings,
    bonds,
    pretaxIncome,
    incomeTax,
    taxRate,
    investedCapital,
    operatingCashFlow,
    freeCashFlow,
    shares,
  };
}

exports.backfillDartPointInTimeSnapshots = functions.https.onCall(
  { timeoutSeconds: 300, memory: "1GiB", maxInstances: 1 },
  async (data, context) => {
    requireConfiguredAppCheck(context);
    requireAdmin(context);
    await enforceQuota(context, "backfill_dart_snapshots", 4, 60);
    const request = data?.data ?? data ?? {};
    const tickers = [
      ...new Set(
        (request.tickers || []).map((ticker) =>
          String(ticker).trim().padStart(6, "0")
        )
      ),
    ].slice(0, 2);
    const startYear = Math.max(2015, Number(request.startYear) || 2018);
    const endYear = Math.min(
      new Date().getFullYear() - 1,
      Number(request.endYear) || new Date().getFullYear() - 1
    );
    if (!tickers.length || startYear > endYear) {
      throw new functions.https.HttpsError(
        "invalid-argument",
        "종목코드 최대 5개와 올바른 사업연도를 입력해주세요."
      );
    }
    const db = admin.firestore();
    const results = [];
    for (const ticker of tickers) {
      const corp = await getDartCorpCode(ticker);
      if (!corp) {
        results.push({ ticker, success: false, error: "DART 회사코드 없음" });
        continue;
      }
      try {
        const reports = await fetchDartAnnualReports(
          corp.corpCode,
          startYear,
          endYear
        );
        let saved = 0;
        for (const report of reports) {
          const [accounts, shares, priceRow] = await Promise.all([
            fetchDartAnnualAccounts(corp.corpCode, report.businessYear),
            fetchDartIssuedShares(corp.corpCode, report.businessYear),
            nearestHistoricalPrice(ticker, report.filingDate),
          ]);
          if (!accounts || !priceRow) continue;
          const metrics = buildDartPointInTimeMetrics(
            accounts,
            shares,
            priceRow.close
          );
          await db
            .collection("fundamentalSnapshots")
            .doc(`kr_${ticker}`)
            .collection("points")
            .doc(`${report.filingDate}_${report.businessYear}_annual`)
            .set({
              market: "kr",
              ticker,
              name: corp.corpName,
              availableFrom: report.filingDate,
              periodEnd: `${report.businessYear}-12-31`,
              filingDate: report.filingDate,
              receiptNo: report.receiptNo,
              reportName: report.reportName,
              reportCode: "11011",
              fsDiv: accounts.fsDiv,
              source: "OpenDART",
              pointInTime: true,
              historicalBackfill: true,
              priceOnFilingDate: priceRow.close,
              priceDate: priceRow.date,
              metrics,
              capturedAt: admin.firestore.FieldValue.serverTimestamp(),
            });
          saved += 1;
          await sleep(650);
        }
        results.push({
          ticker,
          success: true,
          reportsFound: reports.length,
          saved,
        });
      } catch (error) {
        results.push({ ticker, success: false, error: error.message });
      }
      await sleep(1000);
    }
    return { results, startYear, endYear, schemaVersion: 1 };
  }
);

async function processNextKospi200DataBackfill() {
  const db = admin.firestore();
  const jobRef = db.collection("backfillJobs").doc("kospi200");
  const jobDoc = await jobRef.get();
  if (!jobDoc.exists || jobDoc.data().universeStatus !== "complete") {
    return {
      status: "waiting_for_universe",
      universeStatus: jobDoc.exists
        ? jobDoc.data().universeStatus || "not_initialized"
        : "not_initialized",
    };
  }
  const items = jobRef.collection("items");
  const priceQueue = await items
    .where("priceStatus", "==", "pending")
    .limit(1)
    .get();
  if (!priceQueue.empty) {
    const itemDoc = priceQueue.docs[0];
    const item = itemDoc.data();
    const startDate = addIsoDays(item.firstObserved, -450);
    const endDate = addIsoDays(
      item.lastObserved || defaultKospi200EndDate(),
      45
    );
    await itemDoc.ref.set(
      {
        priceStatus: "running",
        priceStartedAt: admin.firestore.FieldValue.serverTimestamp(),
      },
      { merge: true }
    );
    try {
      const rows = await fetchKisBacktestHistory(
        item.ticker,
        startDate,
        endDate > defaultKospi200EndDate()
          ? defaultKospi200EndDate()
          : endDate,
        0
      );
      const count = await persistHistoricalPrices(
        "kr",
        item.ticker,
        rows,
        "KIS"
      );
      const currentStock = await db
        .collection("stockData")
        .doc(`kr_${item.ticker}`)
        .get();
      const priceEndDate = rows.at(-1)?.date || null;
      const looksHistoricallyInactive =
        !currentStock.exists &&
        priceEndDate &&
        priceEndDate < addIsoDays(defaultKospi200EndDate(), -180);
      await db.collection("securityLifecycles").doc(`kr_${item.ticker}`).set(
        {
          market: "kr",
          ticker: item.ticker,
          name: item.name || item.ticker,
          firstIndexObservation: item.firstObserved,
          lastIndexObservation: item.lastObserved,
          firstPriceDate: rows[0]?.date || null,
          lastPriceDate: priceEndDate,
          currentlyPresentInStockData: currentStock.exists,
          listingStatus: currentStock.exists
            ? "currently_listed"
            : looksHistoricallyInactive
              ? "historically_inactive_candidate"
              : "unconfirmed",
          inferredDelistingDate: looksHistoricallyInactive
            ? priceEndDate
            : null,
          delistingDateAuthoritative: false,
          delistingEvidence: looksHistoricallyInactive
            ? "Last KIS trading date plus absence from current stockData"
            : null,
          authoritativeSourceRequired:
            "FSC GetStocIssuInfoService_V3/getItemBasiInfo_V3 (lstgAbolDt)",
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        },
        { merge: true }
      );
      await itemDoc.ref.set(
        {
          priceStatus: "complete",
          priceCount: count,
          priceStartDate: rows[0]?.date || null,
          priceEndDate,
          lifecycleStatus: looksHistoricallyInactive
            ? "historically_inactive_candidate"
            : currentStock.exists
              ? "currently_listed"
              : "unconfirmed",
          priceCompletedAt: admin.firestore.FieldValue.serverTimestamp(),
          lastError: admin.firestore.FieldValue.delete(),
        },
        { merge: true }
      );
      return { status: "price_complete", ticker: item.ticker, count };
    } catch (error) {
      await itemDoc.ref.set(
        {
          priceStatus: "failed",
          lastError: error.message,
          failedAt: admin.firestore.FieldValue.serverTimestamp(),
        },
        { merge: true }
      );
      return { status: "price_failed", ticker: item.ticker, error: error.message };
    }
  }

  const fundamentalQueue = await items
    .where("fundamentalStatus", "==", "pending")
    .limit(1)
    .get();
  if (!fundamentalQueue.empty) {
    const itemDoc = fundamentalQueue.docs[0];
    const item = itemDoc.data();
    await itemDoc.ref.set(
      {
        fundamentalStatus: "running",
        fundamentalStartedAt: admin.firestore.FieldValue.serverTimestamp(),
      },
      { merge: true }
    );
    const corp = await getDartCorpCode(item.ticker);
    if (!corp) {
      await itemDoc.ref.set(
        {
          fundamentalStatus: "unavailable",
          fundamentalReason:
            "No ticker-to-corporation mapping in the current OpenDART corporation file. " +
            "This often affects historically delisted or code-changed securities.",
          fundamentalCompletedAt:
            admin.firestore.FieldValue.serverTimestamp(),
        },
        { merge: true }
      );
      return { status: "fundamental_unavailable", ticker: item.ticker };
    }
    try {
      const startYear = Math.max(
        2015,
        new Date(`${item.firstObserved}T00:00:00Z`).getUTCFullYear() - 1
      );
      const endYear = Math.min(
        new Date().getUTCFullYear() - 1,
        new Date(
          `${item.lastObserved || defaultKospi200EndDate()}T00:00:00Z`
        ).getUTCFullYear()
      );
      const reports = await fetchDartAnnualReports(
        corp.corpCode,
        startYear,
        endYear
      );
      let saved = 0;
      for (const report of reports) {
        const [accounts, shares, priceRow] = await Promise.all([
          fetchDartAnnualAccounts(corp.corpCode, report.businessYear),
          fetchDartIssuedShares(corp.corpCode, report.businessYear),
          nearestHistoricalPrice(item.ticker, report.filingDate),
        ]);
        if (!accounts || !priceRow) continue;
        await db
          .collection("fundamentalSnapshots")
          .doc(`kr_${item.ticker}`)
          .collection("points")
          .doc(`${report.filingDate}_${report.businessYear}_annual`)
          .set({
            market: "kr",
            ticker: item.ticker,
            name: corp.corpName,
            availableFrom: report.filingDate,
            periodEnd: `${report.businessYear}-12-31`,
            filingDate: report.filingDate,
            receiptNo: report.receiptNo,
            reportName: report.reportName,
            reportCode: "11011",
            fsDiv: accounts.fsDiv,
            source: "OpenDART",
            pointInTime: true,
            historicalBackfill: true,
            priceOnFilingDate: priceRow.close,
            priceDate: priceRow.date,
            metrics: buildDartPointInTimeMetrics(
              accounts,
              shares,
              priceRow.close
            ),
            capturedAt: admin.firestore.FieldValue.serverTimestamp(),
          });
        saved += 1;
        await sleep(650);
      }
      await itemDoc.ref.set(
        {
          fundamentalStatus: "complete",
          fundamentalReportCount: saved,
          fundamentalStartYear: startYear,
          fundamentalEndYear: endYear,
          fundamentalCompletedAt:
            admin.firestore.FieldValue.serverTimestamp(),
          lastError: admin.firestore.FieldValue.delete(),
        },
        { merge: true }
      );
      return {
        status: "fundamental_complete",
        ticker: item.ticker,
        reportsFound: reports.length,
        saved,
      };
    } catch (error) {
      await itemDoc.ref.set(
        {
          fundamentalStatus: "failed",
          lastError: error.message,
          failedAt: admin.firestore.FieldValue.serverTimestamp(),
        },
        { merge: true }
      );
      return {
        status: "fundamental_failed",
        ticker: item.ticker,
        error: error.message,
      };
    }
  }
  await jobRef.set(
    {
      status: "complete",
      completedAt: admin.firestore.FieldValue.serverTimestamp(),
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    },
    { merge: true }
  );
  return { status: "complete" };
}

exports.processKospi200DataBackfill = functions.https.onCall(
  { timeoutSeconds: 300, memory: "1GiB", maxInstances: 1 },
  async (_data, context) => {
    requireConfiguredAppCheck(context);
    requireAdmin(context);
    await enforceQuota(context, "process_kospi200_backfill", 2, 60);
    return processNextKospi200DataBackfill();
  }
);

function isinCheckDigit(prefix) {
  const expanded = prefix
    .split("")
    .map((character) =>
      /[A-Z]/.test(character)
        ? String(character.charCodeAt(0) - 55)
        : character
    )
    .join("");
  const digits = `${expanded}0`.split("").map(Number).reverse();
  const sum = digits.reduce((total, digit, index) => {
    const value = index % 2 === 1 ? digit * 2 : digit;
    return total + Math.floor(value / 10) + (value % 10);
  }, 0);
  return String((10 - (sum % 10)) % 10);
}

function koreanStockIsin(ticker) {
  const normalized = String(ticker || "").toUpperCase();
  if (!/^\d{6}$/.test(normalized)) return null;
  const prefix = `KR7${normalized}00`;
  return `${prefix}${isinCheckDigit(prefix)}`;
}

async function fetchOfficialStockLifecycle(ticker) {
  const serviceKey = process.env.DATA_GO_KR_API_KEY;
  if (!serviceKey) throw new Error("DATA_GO_KR_API_KEY is not configured");
  const isinCd = koreanStockIsin(ticker);
  if (!isinCd) return null;
  const url = new URL(
    "https://apis.data.go.kr/1160100/GetStocIssuInfoService_V3/getItemBasiInfo_V3"
  );
  url.searchParams.set("serviceKey", serviceKey);
  url.searchParams.set("pageNo", "1");
  url.searchParams.set("numOfRows", "10");
  url.searchParams.set("resultType", "json");
  url.searchParams.set("isinCd", isinCd);
  const response = await fetchWithTimeout(url);
  if (response.status === 403) {
    throw new Error(
      "금융위원회 주식발행정보 API 활용신청 또는 운영계정 승인이 필요합니다."
    );
  }
  if (!response.ok) {
    throw new Error(`FSC stock lifecycle lookup failed (${response.status})`);
  }
  const json = await response.json();
  const header = json?.response?.header;
  if (header?.resultCode && header.resultCode !== "00") {
    throw new Error(header.resultMsg || "FSC stock lifecycle lookup failed");
  }
  const raw = json?.response?.body?.items?.item;
  const items = Array.isArray(raw) ? raw : raw ? [raw] : [];
  const item =
    items.find((candidate) => candidate.isinCd === isinCd) || items[0] || null;
  if (!item) return null;
  const delisted = item.lstgAbolDt
    ? `${item.lstgAbolDt.slice(0, 4)}-${item.lstgAbolDt.slice(4, 6)}-${item.lstgAbolDt.slice(6, 8)}`
    : null;
  const listed = item.lstgDt
    ? `${item.lstgDt.slice(0, 4)}-${item.lstgDt.slice(4, 6)}-${item.lstgDt.slice(6, 8)}`
    : null;
  return {
    ticker,
    isinCd,
    officialListingDate: listed,
    officialDelistingDate: delisted,
    rawName: item.itmsNm || item.stckIssuCmpyNm || null,
  };
}

async function syncOfficialKospi200Lifecycles(maxItems = 10) {
  const db = admin.firestore();
  const snapshot = await db
    .collection("securityLifecycles")
    .where("delistingDateAuthoritative", "==", false)
    .limit(Math.max(1, Math.min(25, maxItems)))
    .get();
  const results = [];
  for (const document of snapshot.docs) {
    const ticker = document.data().ticker;
    try {
      const official = await fetchOfficialStockLifecycle(ticker);
      await document.ref.set(
        {
          isinCd: official?.isinCd || koreanStockIsin(ticker),
          officialListingDate: official?.officialListingDate || null,
          officialDelistingDate: official?.officialDelistingDate || null,
          inferredDelistingDate:
            official?.officialDelistingDate ||
            document.data().inferredDelistingDate ||
            null,
          delistingDateAuthoritative: Boolean(
            official?.officialDelistingDate
          ),
          lifecycleSource:
            "FSC GetStocIssuInfoService_V3/getItemBasiInfo_V3",
          lifecycleCheckedAt:
            admin.firestore.FieldValue.serverTimestamp(),
        },
        { merge: true }
      );
      results.push({
        ticker,
        found: Boolean(official),
        delistingDate: official?.officialDelistingDate || null,
      });
    } catch (error) {
      if (error.message.includes("활용신청")) throw error;
      results.push({ ticker, found: false, error: error.message });
    }
    await sleep(250);
  }
  return { processed: results.length, results };
}

exports.syncOfficialKospi200Lifecycles = functions.https.onCall(
  { timeoutSeconds: 180, memory: "512MiB", maxInstances: 1 },
  async (data, context) => {
    requireAdmin(context);
    const request = data?.data ?? data ?? {};
    try {
      return await syncOfficialKospi200Lifecycles(request.maxItems || 10);
    } catch (error) {
      console.error("syncOfficialKospi200Lifecycles failed", error);
      throw new functions.https.HttpsError("failed-precondition", error.message);
    }
  }
);

const INVESTOR_PROFILE_IDS = new Set([
  "bogle",
  "dalio",
  "buffett",
  "graham",
  "lynch",
  "wood",
  "o_shaughnessy",
  "greenblatt",
  "minervini",
  "schloss",
]);

exports.saveUserProfile = functions.https.onCall(
  { timeoutSeconds: 30, memory: "256MiB" },
  async (data, context) => {
    requireConfiguredAppCheck(context);
    const uid = requireSignedIn(context);
    await enforceQuota(context, "save_profile", 20, 60);
    const request = data?.data ?? data ?? {};
    if (!INVESTOR_PROFILE_IDS.has(request.profileId)) {
      throw new functions.https.HttpsError(
        "invalid-argument",
        "지원하지 않는 투자성향입니다."
      );
    }
    const consent = request.consent || {};
    const safeConsent = {
      terms: consent.terms === true,
      privacy: consent.privacy === true,
      disclaimer: consent.disclaimer === true,
      version: String(consent.version || "2026-07-28").slice(0, 20),
      acceptedAt: consent.acceptedAt || null,
    };
    await admin.firestore().collection("userProfiles").doc(uid).set(
      {
        profileId: request.profileId,
        consent: safeConsent,
        schemaVersion: 1,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
      },
      { merge: true }
    );
    return { saved: true, profileId: request.profileId };
  }
);

exports.getUserProfile = functions.https.onCall(
  { timeoutSeconds: 30, memory: "256MiB" },
  async (_data, context) => {
    requireConfiguredAppCheck(context);
    const uid = requireSignedIn(context);
    await enforceQuota(context, "get_profile", 60, 60);
    const snapshot = await admin
      .firestore()
      .collection("userProfiles")
      .doc(uid)
      .get();
    if (!snapshot.exists) return { profile: null };
    const profile = snapshot.data();
    return {
      profile: {
        profileId: profile.profileId,
        consent: profile.consent || null,
        updatedAt: profile.updatedAt?.toDate?.().toISOString() || null,
      },
    };
  }
);

const SAVED_SCREENER_MARKETS = new Set(["kr", "us"]);
const SAVED_SCREENER_GROUPS = new Set(["overview", "valuation", "quality", "technical"]);
const SAVED_SCREENER_SORTS = new Set([
  "ticker", "name", "industry", "price", "marketCap", "volume", "per", "pbr",
  "pfcf", "roe", "roic", "opMargin", "rsi", "adx", "high52wGap",
  "priceChangePct", "sma20Gap", "sma60Gap", "volumeRatio20",
]);
const SAVED_SCREENER_FILTERS = new Set([
  "price", "marketCap", "volume", "beta", "per", "forwardPer", "peg", "pbr",
  "pfcf", "roe", "roic", "gpm", "opMargin", "niMargin", "debtRatio",
  ...TECHNICAL_COVERAGE_FIELDS,
]);

function sanitizeSavedScreenerPreset(raw) {
  if (!raw || typeof raw !== "object") return null;
  const name = String(raw.name || "").trim().slice(0, 40);
  if (!name) return null;
  const filters = {};
  Object.entries(raw.filters || {}).forEach(([key, value]) => {
    if (!SAVED_SCREENER_FILTERS.has(key)) return;
    if (typeof value === "string") {
      filters[key] = value.slice(0, 30);
      return;
    }
    if (!value || typeof value !== "object") return;
    const next = {};
    if (value.min != null && value.min !== "" && Number.isFinite(Number(value.min))) {
      next.min = Number(value.min);
    }
    if (value.max != null && value.max !== "" && Number.isFinite(Number(value.max))) {
      next.max = Number(value.max);
    }
    filters[key] = next;
  });
  const legacyCombinedMarket = raw.market === "both";
  const market = SAVED_SCREENER_MARKETS.has(raw.market) ? raw.market : null;
  const group = SAVED_SCREENER_GROUPS.has(raw.group) ? raw.group : "valuation";
  const sortKey = SAVED_SCREENER_SORTS.has(raw.sort?.key) ? raw.sort.key : "marketCap";
  return {
    id: String(raw.id || crypto.randomUUID()).replace(/[^0-9A-Za-z_-]/g, "").slice(0, 64),
    name,
    market,
    needsMarketSelection: legacyCombinedMarket || !market,
    legacyMarket: legacyCombinedMarket ? "both" : null,
    group: group === "technical" && market !== "kr" ? "overview" : group,
    filters,
    descriptive: {
      exchange: String(raw.descriptive?.exchange || "").slice(0, 30),
      industry: String(raw.descriptive?.industry || "").slice(0, 80),
      sector: String(raw.descriptive?.sector || "").slice(0, 40),
    },
    sort: {
      key: sortKey,
      direction: raw.sort?.direction === "asc" ? "asc" : "desc",
    },
    pageSize: [20, 50, 100].includes(Number(raw.pageSize)) ? Number(raw.pageSize) : 50,
    updatedAt: String(raw.updatedAt || new Date().toISOString()).slice(0, 30),
  };
}

exports.getUserScreenerPresets = functions.https.onCall(
  { timeoutSeconds: 30, memory: "256MiB" },
  async (_data, context) => {
    requireConfiguredAppCheck(context);
    const uid = requireSignedIn(context);
    await enforceQuota(context, "get_screener_presets", 60, 60);
    const snapshot = await admin.firestore().collection("userProfiles").doc(uid).get();
    return {
      presets: snapshot.exists && Array.isArray(snapshot.data().screenerPresets)
        ? snapshot.data().screenerPresets
        : [],
      defaultPresetId: snapshot.exists
        ? snapshot.data().defaultScreenerPresetId || null
        : null,
    };
  }
);

exports.saveUserScreenerPresets = functions.https.onCall(
  { timeoutSeconds: 30, memory: "256MiB" },
  async (data, context) => {
    requireConfiguredAppCheck(context);
    const uid = requireSignedIn(context);
    await enforceQuota(context, "save_screener_presets", 30, 60);
    const request = data?.data ?? data ?? {};
    if (!Array.isArray(request.presets) || request.presets.length > 20) {
      throw new functions.https.HttpsError(
        "invalid-argument",
        "저장 조건은 최대 20개까지 동기화할 수 있습니다."
      );
    }
    const presets = request.presets
      .map(sanitizeSavedScreenerPreset)
      .filter(Boolean)
      .slice(0, 20);
    const requestedDefaultId = String(request.defaultPresetId || "").slice(0, 64);
    const defaultPresetId = presets.some((preset) => preset.id === requestedDefaultId)
      ? requestedDefaultId
      : null;
    await admin.firestore().collection("userProfiles").doc(uid).set(
      {
        screenerPresets: presets,
        defaultScreenerPresetId: defaultPresetId,
        screenerPresetsUpdatedAt: admin.firestore.FieldValue.serverTimestamp(),
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      },
      { merge: true }
    );
    return { saved: true, presets, defaultPresetId };
  }
);

async function countByStatus(collection, field, statuses) {
  const results = {};
  await Promise.all(
    statuses.map(async (status) => {
      const aggregate = await collection.where(field, "==", status).count().get();
      results[status] = aggregate.data().count;
    })
  );
  return results;
}

exports.getAdminOverview = functions.https.onCall(
  { timeoutSeconds: 60, memory: "512MiB" },
  async (_data, context) => {
    requireConfiguredAppCheck(context);
    requireAdmin(context);
    await enforceQuota(context, "admin_overview", 120, 60);
    const db = admin.firestore();
    const items = db
      .collection("backfillJobs")
      .doc("kospi200")
      .collection("items");
    const [
      job,
      universe,
      users,
      price,
      fundamental,
      lifecycleCandidates,
      costControls,
      krIndustryJob,
      krIndustryRetries,
      krIndustryDeadLetters,
      recentBatchRuns,
    ] =
      await Promise.all([
        db.collection("backfillJobs").doc("kospi200").get(),
        db.collection("indexUniverses").doc(KOSPI200_INDEX_ID).get(),
        db.collection("userProfiles").count().get(),
        countByStatus(items, "priceStatus", [
          "pending",
          "running",
          "complete",
          "failed",
        ]),
        countByStatus(items, "fundamentalStatus", [
          "pending",
          "running",
          "complete",
          "failed",
          "unavailable",
        ]),
        db
          .collection("securityLifecycles")
          .where("delistingDateAuthoritative", "==", false)
          .count()
          .get(),
        loadCostControls(),
        krIndustryJobRef(db).get(),
        krIndustryJobRef(db).collection("retries").count().get(),
        krIndustryJobRef(db).collection("deadLetters").count().get(),
        db
          .collection("batchRuns")
          .orderBy("finishedAt", "desc")
          .limit(8)
          .get(),
      ]);
    return {
      generatedAt: new Date().toISOString(),
      job: job.exists ? job.data() : null,
      universe: universe.exists
        ? {
            status: universe.data().status,
            uniqueTickerCount: universe.data().uniqueTickerCount,
            snapshotCount: universe.data().validSnapshotCount,
            eventCount: universe.data().eventCount,
            membershipCount: universe.data().materializedMembershipCount,
            lastObservedDate: universe.data().lastObservedDate,
          }
        : null,
      users: users.data().count,
      price,
      fundamental,
      lifecycleCandidates: lifecycleCandidates.data().count,
      costControls: {
        pauseAllScheduled: costControls.pauseAllScheduled,
        enabledJobs: costControls.enabledJobs,
        availableJobs: SCHEDULED_JOB_NAMES,
        source: costControls.source,
        environmentHardPause: costControls.environmentHardPause === true,
        updatedAt: costControls.updatedAt || null,
      },
      batchOperations: {
        krIndustry: {
          status: krIndustryJob.exists
            ? krIndustryJob.data().status || "unknown"
            : "not_started",
          consecutiveFailureRuns: krIndustryJob.exists
            ? Number(krIndustryJob.data().consecutiveFailureRuns) || 0
            : 0,
          retryQueueCount: krIndustryRetries.data().count,
          deadLetterCount: krIndustryDeadLetters.data().count,
          lastRunMetrics: krIndustryJob.exists
            ? sanitizeForJson(krIndustryJob.data().lastRunMetrics || null)
            : null,
        },
        recentRuns: recentBatchRuns.docs.map((document) => ({
          id: document.id,
          ...sanitizeForJson(document.data()),
        })),
      },
      appCheckEnforced: process.env.ENFORCE_APP_CHECK === "true",
      officialLifecycleApi:
        process.env.DATA_GO_KR_API_KEY
          ? "configured_permission_unverified"
          : "missing_key",
    };
  }
);

exports.runAdminOperation = functions.https.onCall(
  { timeoutSeconds: 300, memory: "1GiB", maxInstances: 1 },
  async (data, context) => {
    requireConfiguredAppCheck(context);
    requireAdmin(context);
    await enforceQuota(context, "admin_operation", 20, 60);
    const request = data?.data ?? data ?? {};
    if (request.operation === "process_backfill") {
      return processNextKospi200DataBackfill();
    }
    if (request.operation === "sync_lifecycles") {
      return syncOfficialKospi200Lifecycles(
        Math.max(1, Math.min(25, Number(request.maxItems) || 10))
      );
    }
    if (request.operation === "materialize_memberships") {
      return materializeKospi200MembershipRanges();
    }
    if (request.operation === "refresh_economic_dashboard") {
      return refreshEconomicDashboardCache();
    }
    if (request.operation === "configure_us_initial") {
      const batchSize = Math.max(
        1,
        Math.min(
          US_INITIAL_POLICY.maxBatchSize,
          Number(request.batchSize) || US_INITIAL_POLICY.batchSize
        )
      );
      const dailyLimit = Math.max(
        batchSize,
        Math.min(
          US_INITIAL_POLICY.maxDailyLimit,
          Number(request.dailyLimit) || US_INITIAL_POLICY.dailyLimit
        )
      );
      const db = admin.firestore();
      await db
        .collection("system")
        .doc("collectionProgressUs")
        .set(
          {
            batchSize,
            dailyLimit,
            policyUpdatedBy: context.auth.uid,
            policyUpdatedAt: admin.firestore.FieldValue.serverTimestamp(),
          },
          { merge: true }
        );
      if (request.enable === true) {
        await db
          .collection(COST_CONTROLS_REF[0])
          .doc(COST_CONTROLS_REF[1])
          .set({
            pauseAllScheduled: false,
            enabledJobs: ["scheduledUsDataCollection"],
            reason: `US initial backfill enabled (${batchSize}/run, ${dailyLimit}/day).`,
            updatedBy: context.auth.uid,
            updatedAt: admin.firestore.FieldValue.serverTimestamp(),
          });
      }
      return {
        saved: true,
        enabled: request.enable === true,
        batchSize,
        dailyLimit,
      };
    }
    if (request.operation === "set_cost_controls") {
      const controls = normalizeCostControls({
        pauseAllScheduled: request.pauseAllScheduled,
        enabledJobs: request.enabledJobs,
        reason: request.reason || "Updated by an administrator.",
      });
      await admin
        .firestore()
        .collection(COST_CONTROLS_REF[0])
        .doc(COST_CONTROLS_REF[1])
        .set({
          ...controls,
          updatedBy: context.auth.uid,
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        });
      return {
        saved: true,
        ...controls,
        availableJobs: SCHEDULED_JOB_NAMES,
      };
    }
    throw new functions.https.HttpsError(
      "invalid-argument",
      "지원하지 않는 관리자 작업입니다."
    );
  }
);

exports.analyzePortfolioRobustness = functions.https.onCall(
  { timeoutSeconds: 540, memory: "1GiB" },
  async (data, context) => {
    requireConfiguredAppCheck(context);
    await enforceQuota(context, "robustness_analysis", 6, 60);
    const request = data?.data ?? data ?? {};
    const useKospi200Universe = request.universeMode === "kospi200";
    const tickers = [
      ...new Set(
        (request.tickers || []).map((ticker) =>
          String(ticker).trim().padStart(6, "0")
        )
      ),
    ].slice(0, 50);
    const config = {
      market: request.market || "kr",
      startDate: request.startDate,
      endDate: request.endDate,
      initialCapital: Math.max(100000, Number(request.initialCapital) || 10000000),
      strategy: request.strategy || "value_quality",
      topN: Math.max(2, Math.min(30, Number(request.topN) || 10)),
      rebalanceFrequency: ["monthly", "quarterly", "annual"].includes(
        request.rebalanceFrequency
      )
        ? request.rebalanceFrequency
        : "quarterly",
      commissionPct: Math.max(0, Number(request.commissionPct) || 0),
      slippagePct: Math.max(0, Number(request.slippagePct) || 0),
      factorWeights: request.factorWeights || {},
    };
    if (
      config.market !== "kr" ||
      (!useKospi200Universe && tickers.length < 2) ||
      !backtestDate(config.startDate) ||
      !backtestDate(config.endDate)
    ) {
      throw new functions.https.HttpsError(
        "invalid-argument",
        "한국 종목코드 2~50개와 분석 기간을 입력해주세요."
      );
    }
    try {
      const universeLoad = useKospi200Universe
        ? await loadKospi200BacktestAssets(config.startDate, config.endDate)
        : null;
      const loaded = useKospi200Universe
        ? universeLoad.assets
        : await Promise.all(
            tickers.map((ticker) =>
              loadPointInTimeAsset("kr", ticker, config.startDate, config.endDate)
            )
          );
      const benchmark = await loadPointInTimeAsset(
        "kr",
        "069500",
        config.startDate,
        config.endDate
      );
      const result = runRobustnessAnalysis({
        assets: loaded,
        benchmark,
        config,
        analysis: {
          splitDate: request.splitDate,
          topNs: request.topNs,
          frequencies: request.frequencies,
          costMultipliers: request.costMultipliers,
        },
      });
      return {
        ...result,
        config: {
          ...config,
          universeMode: useKospi200Universe ? "kospi200" : "manual",
          tickers: useKospi200Universe
            ? loaded.map((asset) => asset.ticker)
            : tickers,
        },
        universe: useKospi200Universe
          ? {
              requested: universeLoad.requestedMemberCount,
              usable: loaded.length,
              skipped: universeLoad.skipped,
              pointInTime: true,
              precision: "monthly_observed",
            }
          : null,
        analysisId: crypto
          .createHash("sha256")
          .update(
            JSON.stringify({
              ...config,
              universeMode: useKospi200Universe ? "kospi200" : "manual",
              tickers: useKospi200Universe
                ? loaded.map((asset) => asset.ticker).sort()
                : [...tickers].sort(),
              splitDate: request.splitDate,
              topNs: request.topNs,
              frequencies: request.frequencies,
              costMultipliers: request.costMultipliers,
            })
          )
          .digest("hex")
          .slice(0, 12),
      };
    } catch (error) {
      console.error("analyzePortfolioRobustness failed", error);
      throw new functions.https.HttpsError("failed-precondition", error.message);
    }
  }
);

Object.assign(
  exports,
  createPortfolioGroupFunctions({
    functions,
    admin,
    requireSignedIn,
    requireConfiguredAppCheck,
    enforceQuota,
  })
);
