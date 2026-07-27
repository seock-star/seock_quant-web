const functions = require("firebase-functions");
const { onSchedule } = require("firebase-functions/scheduler");
const admin = require("firebase-admin");
const { RSI, MACD, ADX, CCI, OBV, BollingerBands } = require("technicalindicators");
const AdmZip = require("adm-zip");
admin.initializeApp();

// ═══════════════════════════════════════════════════════════
// 1. 백테스트 함수 (아직 로직은 뼈대만 있는 상태)
// ═══════════════════════════════════════════════════════════
exports.runBacktest = functions.https.onCall(async (data, context) => {
  if (!context.auth) {
    throw new functions.https.HttpsError(
      "unauthenticated",
      "로그인이 필요합니다."
    );
  }

  const { ticker, startDate, endDate, strategy, params } = data;

  if (!ticker || !startDate || !endDate || !strategy) {
    throw new functions.https.HttpsError(
      "invalid-argument",
      "필수 파라미터가 누락되었습니다."
    );
  }

  const priceData = await fetchPriceData(ticker, startDate, endDate);
  const result = runStrategy(strategy, params, priceData);

  return {
    ticker,
    strategy,
    totalReturn: result.totalReturn,
    mdd: result.mdd,
    winRate: result.winRate,
    sharpeRatio: result.sharpeRatio,
    trades: result.trades,
    equityCurve: result.equityCurve,
  };
});

async function fetchPriceData(ticker, startDate, endDate) {
  // TODO: Finnhub / 공공데이터포털 API 호출로 교체
  return [];
}

function runStrategy(strategy, params, priceData) {
  // TODO: 여기에 실제 전략 로직 구현
  return {
    totalReturn: 0,
    mdd: 0,
    winRate: 0,
    sharpeRatio: 0,
    trades: [],
    equityCurve: [],
  };
}

// ═══════════════════════════════════════════════════════════
// 2. 시장 위기 지표 조회 (FRED에서 오늘 기준 최신값 가져오기)
// ═══════════════════════════════════════════════════════════

async function fetchFredSeries(seriesId, limit = 13) {
  const apiKey = process.env.FRED_API_KEY;
  const url = `https://api.stlouisfed.org/fred/series/observations?series_id=${seriesId}&api_key=${apiKey}&file_type=json&sort_order=desc&limit=${limit}`;
  const res = await fetch(url);
  const json = await res.json();
  return json.observations || [];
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
// 10초 안에 응답 없으면 포기하고 null 반환 (전체 함수가 멈추지 않게)
async function getFearGreedIndex() {
  const timeout = (ms) =>
    new Promise((resolve) => setTimeout(() => resolve({ value: null, date: null }), ms));

  const fetchIt = async () => {
    try {
      const res = await fetch(
        "https://production.dataviz.cnn.io/index/fearandgreed/graphdata",
        {
          headers: {
            "User-Agent": "Mozilla/5.0",
            Referer: "https://edition.cnn.com/markets/fear-and-greed",
          },
        }
      );
      const json = await res.json();
      const score = json?.fear_and_greed?.score
        ? Math.round(json.fear_and_greed.score)
        : null;
      return { value: score, date: new Date().toISOString().slice(0, 10) };
    } catch (e) {
      console.error("Fear&Greed fetch failed:", e.message);
      return { value: null, date: null };
    }
  };

  // fetchIt()과 10초 타이머 중 먼저 끝나는 쪽 결과를 사용
  return Promise.race([fetchIt(), timeout(10000)]);
}

exports.getMarketIndicators = functions.https.onCall(async (data, context) => {
  try {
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
    ];

    const results = await Promise.all([
      getLatestRaw("VIXCLS"),
      getYieldSpreadWithUnInversion(),
      getLatestRaw("BAMLH0A0HYM2"),
      getLatestRaw("UNRATE"),
      getLatestRaw("DRCCLACBS"),
      getYoY("M2SL"),
      getYoY("CPIAUCSL"),
      getYoY("PCEPI"),
      getYoY("PPIFID"), // PPI (최종수요 기준 - 뉴스에서 흔히 보는 헤드라인 PPI)
      getFearGreedIndex(),
    ]);

    const values = {};
    const dates = {};
    keys.forEach((key, i) => {
      values[key] = results[i].value;
      dates[key] = results[i].date;
    });

    // 장단기 금리차 재역전 감지 플래그 (results[1] = yieldSpread)
    const yieldSpreadUnInverted = results[1].unInverted || false;

    return {
      ...values,
      dates, // 각 지표가 몇 년/몇 월 기준 데이터인지
      yieldSpreadUnInverted,
      asOf: new Date().toISOString(),
    };
  } catch (e) {
    throw new functions.https.HttpsError(
      "internal",
      "시장 데이터를 가져오는 중 오류가 발생했어요: " + e.message
    );
  }
});

// ═══════════════════════════════════════════════════════════
// 3. 전체 종목 리스트 수집 (스크리너용 - 1단계: 종목 목록만)
// ═══════════════════════════════════════════════════════════

// ─── 미국 종목 리스트 (Finnhub) ─────────────────────────────
async function fetchUSStockList() {
  const apiKey = process.env.FINNHUB_API_KEY;
  const url = `https://finnhub.io/api/v1/stock/symbol?exchange=US&token=${apiKey}`;
  const res = await fetch(url);
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Finnhub 응답 오류 (${res.status}): ${text.slice(0, 200)}`);
  }
  const json = await res.json();
  // 보통주(Common Stock)만 남기고, 필요한 필드만 정리
  return json
    .filter((s) => s.type === "Common Stock")
    .map((s) => ({
      ticker: s.symbol,
      name: s.description,
      market: "us",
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

    const res = await fetch(url);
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
exports.refreshStockUniverse = functions.https.onCall(async (data, context) => {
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

  return { ...summary, updatedAt: new Date().toISOString() };
});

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

  const res = await fetch(`${KIS_BASE_URL}/oauth2/tokenP`, {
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

  const res = await fetch(url, {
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
  return {
    ticker,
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
    `&FID_PERIOD_DIV_CODE=D&FID_ORG_ADJ_PRC=1`;

  const res = await fetch(url, {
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
      close: Number(r.stck_clpr),
      high: Number(r.stck_hgpr),
      low: Number(r.stck_lwpr),
      volume: Number(r.acml_vol),
    }))
    .reverse();
}

// ─── 미국 종목 일봉(과거 가격) 조회 - Finnhub ───────────────
async function getFinnhubDailyHistory(ticker) {
  const apiKey = process.env.FINNHUB_API_KEY;
  const to = Math.floor(Date.now() / 1000);
  const from = to - 200 * 24 * 60 * 60;
  const url = `https://finnhub.io/api/v1/stock/candle?symbol=${ticker}&resolution=D&from=${from}&to=${to}&token=${apiKey}`;

  const res = await fetch(url);
  if (!res.ok) throw new Error(`Finnhub 일봉조회 실패 (${res.status})`);
  const json = await res.json();
  if (json.s !== "ok") return [];

  return json.c.map((close, i) => ({
    close,
    high: json.h[i],
    low: json.l[i],
    volume: json.v[i],
  }));
}

// ─── 미국 종목 재무정보 조회 - Finnhub ──────────────────────
async function getFinnhubFundamentals(ticker) {
  const apiKey = process.env.FINNHUB_API_KEY;
  const url = `https://finnhub.io/api/v1/stock/metric?symbol=${ticker}&metric=all&token=${apiKey}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Finnhub 재무정보 조회 실패 (${res.status})`);
  const json = await res.json();
  const m = json.metric || {};
  return {
    per: m.peBasicExclExtraTTM ?? null,
    pbr: m.pbAnnual ?? null,
    roe: m.roeTTM ?? null,
    gpm: m.grossMarginTTM ?? null,
    opMargin: m.operatingMarginTTM ?? null,
    niMargin: m.netProfitMarginTTM ?? null,
    debtRatio: m["totalDebt/totalEquityAnnual"] ?? null,
    beta: m.beta ?? null,
    marketCap: json.metric?.marketCapitalization ?? null,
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
    adx: adxLast ? +adxLast.adx.toFixed(1) : null,
    cci: last(cciArr) != null ? +last(cciArr).toFixed(1) : null,
    macdSignal,
    obvTrend,
    high52wGap,
    cmf,
    bbUpper: bbLast ? +bbLast.upper.toFixed(2) : null,
    bbLower: bbLast ? +bbLast.lower.toFixed(2) : null,
    bbPercentB, // 0 미만이면 하단 이탈(-2시그마 이탈에 해당), 1 초과면 상단 돌파
  };
}

// ─── 한국 종목 하나 전체 처리 (시세+지표+DART재무비율) ───────
async function collectOneKrStock(ticker, name) {
  const quote = await getKisStockQuote(ticker);
  await sleep(300); // KIS 연속호출 사이 텀 (초당 거래건수 제한 방지)
  const history = await getKisDailyHistory(ticker);
  const technical = calcTechnicalIndicators(history);

  // DART 재무비율은 실패해도 KIS 데이터는 그대로 저장되게 별도로 격리
  let financials = {};
  try {
    const corp = await getDartCorpCode(ticker);
    if (corp) {
      const dartResult = await getDartFinancialRatios(corp.corpCode);
      if (dartResult) {
        financials = {
          gpm: dartResult.gpm,
          opMargin: dartResult.opMargin,
          niMargin: dartResult.niMargin,
          roe: dartResult.roe,
          debtRatio: dartResult.debtRatio,
        };
      }
    }
  } catch (e) {
    console.error(`DART ${ticker} 재무비율 실패:`, e.message);
  }

  return {
    ticker, name, market: "kr",
    ...quote, ...technical, ...financials,
    updatedAt: Date.now(),
  };
}

// ─── 미국 종목 하나 전체 처리 (시세+재무+지표) ──────────────
async function collectOneUsStock(ticker, name) {
  const [fundamentals, history] = await Promise.all([
    getFinnhubFundamentals(ticker),
    getFinnhubDailyHistory(ticker),
  ]);
  const technical = calcTechnicalIndicators(history);
  const price = history.length ? history[history.length - 1].close : null;
  return { ticker, name, market: "us", price, ...fundamentals, ...technical, updatedAt: Date.now() };
}

// ─── 배치 하나 처리 + 진행 커서 관리 ────────────────────────
const KR_BATCH_SIZE = 150; // DART 재무비율 조회가 추가돼서 종목당 시간이 늘어나, 안전하게 축소
const US_BATCH_SIZE = 400;

async function processNextBatch() {
  const db = admin.firestore();
  const progressRef = db.collection("system").doc("collectionProgress");
  const progressSnap = await progressRef.get();

  const today = new Date().toISOString().slice(0, 10);
  let progress = progressSnap.exists ? progressSnap.data() : {};

  // 날짜가 바뀌었으면 처음부터 다시 시작
  if (progress.date !== today) {
    progress = { date: today, krCursor: 0, usCursor: 0, krDone: false, usDone: false };
  }

  // ─── 잠금장치: 이미 돌고 있으면 이번 실행은 건너뜀 ───
  const now = Date.now();
  if (progress.isRunning && now - (progress.lockedAt || 0) < 15 * 60 * 1000) {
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
        const result = await collectOneKrStock(stock.ticker, stock.name);
        await db.collection("stockData").doc(`kr_${stock.ticker}`).set(result);
      } catch (e) {
        console.error(`KR ${stock.ticker} 실패:`, e.message);
      }
      await sleep(500); // KIS 모의투자 호출 제한 고려 (초당 약 2회)
    }

    progress.krCursor += batch.length;
    if (progress.krCursor >= krList.length) progress.krDone = true;
  } else if (!progress.usDone) {
    const [file] = await bucket.file("stock-universe/us.json").download();
    const usList = JSON.parse(file.toString());
    const batch = usList.slice(progress.usCursor, progress.usCursor + US_BATCH_SIZE);

    for (const stock of batch) {
      try {
        const result = await collectOneUsStock(stock.ticker, stock.name);
        await db.collection("stockData").doc(`us_${stock.ticker}`).set(result);
      } catch (e) {
        console.error(`US ${stock.ticker} 실패:`, e.message);
      }
      await sleep(1000); // Finnhub 무료티어 제한 고려 (분당 60회 ≈ 초당 1회)
    }

    progress.usCursor += batch.length;
    if (progress.usCursor >= usList.length) progress.usDone = true;
  }

  progress.isRunning = false; // 잠금 해제
  await progressRef.set(progress);
  return progress;
}

// ─── 10분마다 자동 실행 ─────────────────────────────────────
exports.scheduledDataCollection = onSchedule(
  {
    schedule: "every 10 minutes",
    timeoutSeconds: 540, // 최대 9분까지 (기본 60초로는 배치 하나를 못 끝냄)
    memory: "512MiB",
  },
  async (event) => {
    await processNextBatch();
  }
);

// ─── 수동 테스트용 (화면에서 버튼으로 한 배치만 즉시 실행) ──
exports.testProcessBatch = functions.https.onCall(
  { timeoutSeconds: 540, memory: "512MiB" },
  async (data, context) => {
    try {
      const progress = await processNextBatch();
      return progress;
    } catch (e) {
      throw new functions.https.HttpsError("internal", e.message);
    }
  }
);

// ═══════════════════════════════════════════════════════════
// 6. 스크리너 검색 (서버에서 필터링해서 결과만 반환)
// ═══════════════════════════════════════════════════════════

exports.searchStocks = functions.https.onCall(async (data, context) => {
  const market = data?.market || "both"; // 값이 없으면 안전하게 기본값으로
  const filters = data?.filters || {};
  const db = admin.firestore();

  try {
    let query = db.collection("stockData");
    if (market !== "both") {
      query = query.where("market", "==", market);
    }

const snap = await query.get();
    const all = snap.docs.map((d) => sanitizeForJson(d.data()));

    const filtered = all.filter((s) =>
      Object.entries(filters || {}).every(([key, f]) => {
        // select 타입 필터 (예: MACD 신호, OBV 추세)
        if (typeof f === "string") {
          return f === "전체" || s[key] === f;
        }
        // number 타입 필터 (min/max 범위)
        if (s[key] == null) return false; // 아직 그 필드 데이터가 없는 종목은 제외
        if (f.min != null && s[key] < f.min) return false;
        if (f.max != null && s[key] > f.max) return false;
        return true;
      })
    );

    return {
      results: filtered.slice(0, 200), // 결과가 너무 많으면 상위 200개만
      total: filtered.length,
      scannedCount: all.length,
    };
  } catch (e) {
    throw new functions.https.HttpsError("internal", "검색 중 오류: " + e.message);
  }
});

// ═══════════════════════════════════════════════════════════
// 7. 매수 검문소 4단계: 미시경제/정성적 분석 (미국만 우선 지원)
// ═══════════════════════════════════════════════════════════

// ─── 동종기업(peer) 목록 조회 ────────────────────────────────
async function getFinnhubPeers(ticker) {
  const apiKey = process.env.FINNHUB_API_KEY;
  const url = `https://finnhub.io/api/v1/stock/peers?symbol=${ticker}&token=${apiKey}`;
  const res = await fetch(url);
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
  const res = await fetch(url);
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
  const res = await fetch(url);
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
exports.getMicroAnalysis = functions.https.onCall(async (data, context) => {
  const { ticker, market } = data;

  if (market === "kr") {
    try {
      const corp = await getDartCorpCode(ticker);
      if (!corp) {
        return {
          supported: false,
          message: "DART 회사코드 매핑에 이 종목이 없어요. 회사코드 매핑을 먼저 갱신해주세요.",
        };
      }

      const [financials, insider, news] = await Promise.all([
        getDartFinancialRatios(corp.corpCode).catch(() => null),
        getDartInsiderChanges(corp.corpCode).catch(() => null),
        getDartDisclosures(corp.corpCode).catch(() => []),
      ]);

      return {
        supported: true,
        market: "kr",
        financials, // { year, gpm, opMargin, niMargin, roe, debtRatio }
        insider,
        news, // 한국은 뉴스 대신 공시 목록
        peers: [], // 동종기업 비교는 아직 미지원
        peerAvgPer: null,
      };
    } catch (e) {
      throw new functions.https.HttpsError("internal", "DART 분석 중 오류: " + e.message);
    }
  }

  if (market !== "us") {
    return { supported: false, message: "지원하지 않는 시장이에요." };
  }

  try {
    const peers = await getFinnhubPeers(ticker);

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

    return {
      supported: true,
      market: "us",
      peers: validPers,
      peerAvgPer,
      insider,
      news,
    };
  } catch (e) {
    throw new functions.https.HttpsError("internal", "미시경제 분석 중 오류: " + e.message);
  }
});

// ═══════════════════════════════════════════════════════════
// 8. 종목명/티커 자동완성 검색
// ═══════════════════════════════════════════════════════════

exports.searchStockByName = functions.https.onCall(async (data, context) => {
  const query = (data?.query || "").trim();
  if (query.length === 0) return { results: [] };

  const db = admin.firestore();

  try {
    // 티커로 시작하는 것 검색 (예: "AA" → AAPL, AA...)
   console.log(`검색어: "${query}", 대문자변환: "${query.toUpperCase()}"`);

    const tickerSnap = await db
      .collection("stockData")
      .where("ticker", ">=", query.toUpperCase())
      .where("ticker", "<=", query.toUpperCase() + "\uf8ff")
      .limit(8)
      .get();

    console.log(`티커검색 결과 개수: ${tickerSnap.size}`);

    // 종목명으로 시작하는 것 검색 (예: "삼성" → 삼성전자, 삼성SDI...)
    const nameSnap = await db
      .collection("stockData")
      .where("name", ">=", query)
      .where("name", "<=", query + "\uf8ff")
      .limit(8)
      .get();

    const seen = new Set();
    const results = [];
    for (const d of [...tickerSnap.docs, ...nameSnap.docs]) {
      const s = d.data();
      const key = `${s.market}_${s.ticker}`;
      if (!seen.has(key)) {
        seen.add(key);
        results.push({ ticker: s.ticker, name: s.name, market: s.market });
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
  { timeoutSeconds: 300, memory: "512MiB" },
  async (data, context) => {
    try {
      const apiKey = process.env.DART_API_KEY;
      const url = `${DART_BASE}/corpCode.xml?crtfc_key=${apiKey}`;
      const res = await fetch(url);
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
async function getDartFinancialRatios(corpCode) {
  const apiKey = process.env.DART_API_KEY;
  const thisYear = new Date().getFullYear();

  for (const year of [thisYear - 1, thisYear - 2]) {
    const url =
      `${DART_BASE}/fnlttSinglAcntAll.json?crtfc_key=${apiKey}` +
      `&corp_code=${corpCode}&bsns_year=${year}&reprt_code=11011&fs_div=CFS`;
    const res = await fetch(url);
    if (!res.ok) continue;
    const json = await res.json();
    if (json.status !== "000" || !json.list) continue;

    const list = json.list;
    const find = (keyword, sjDiv) =>
      list.find((r) => r.account_nm.includes(keyword) && (!sjDiv || r.sj_div === sjDiv));

    const revenue = find("매출액", "IS") || find("영업수익", "IS");
    const grossProfit = find("매출총이익", "IS");
    const opIncome = find("영업이익", "IS");
    const netIncome = find("당기순이익", "IS");
    const totalEquity = find("자본총계", "BS");
    const totalLiab = find("부채총계", "BS");

    const toNum = (r) => (r ? Number(r.thstrm_amount.replace(/,/g, "")) : null);
    const rev = toNum(revenue);
    const eq = toNum(totalEquity);

    if (rev == null || eq == null) continue;

    return {
      year,
      gpm: grossProfit ? +((toNum(grossProfit) / rev) * 100).toFixed(1) : null,
      opMargin: opIncome ? +((toNum(opIncome) / rev) * 100).toFixed(1) : null,
      niMargin: netIncome ? +((toNum(netIncome) / rev) * 100).toFixed(1) : null,
      roe: netIncome && eq ? +((toNum(netIncome) / eq) * 100).toFixed(1) : null,
      debtRatio: totalLiab && eq ? +(toNum(totalLiab) / eq).toFixed(2) : null,
    };
  }
  return null;
}

// ─── 내부자(임원·주요주주) 지분 변동 ──────────────────────────
async function getDartInsiderChanges(corpCode) {
  const apiKey = process.env.DART_API_KEY;
  const url = `${DART_BASE}/elestock.json?crtfc_key=${apiKey}&corp_code=${corpCode}`;
  const res = await fetch(url);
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
  const res = await fetch(url);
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

// ═══════════════════════════════════════════════════════════
// 10. 투자성향 기반 자동 추천
// ═══════════════════════════════════════════════════════════

const STYLE_JUDGES = {
  value: (s) => {
    const reasons = [];
    let score = 0;
    if (s.per != null && s.per <= 15) {
      score++;
      reasons.push(`PER ${s.per} (저평가 기준 15 이하)`);
    }
    if (s.roe != null && s.roe >= 15) {
      score++;
      reasons.push(`ROE ${s.roe}% (우량 기준 15% 이상)`);
    }
    return { score, maxScore: 2, reasons };
  },
  trend: (s) => {
    const reasons = [];
    let score = 0;
    if (s.macdSignal === "골든크로스") {
      score++;
      reasons.push("MACD 골든크로스 발생");
    }
    if (s.adx != null && s.adx >= 25) {
      score++;
      reasons.push(`ADX ${s.adx} (강한 추세 기준 25 이상)`);
    }
    return { score, maxScore: 2, reasons };
  },
  breakout: (s) => {
    const reasons = [];
    let score = 0;
    if (s.high52wGap != null && s.high52wGap >= -5) {
      score++;
      reasons.push(`52주 고가 대비 ${s.high52wGap}% (신고가 근접)`);
    }
    if (s.obvTrend === "상승") {
      score++;
      reasons.push("OBV 상승세 (자금 유입)");
    }
    return { score, maxScore: 2, reasons };
  },
  mixed: (s) => {
    const v = STYLE_JUDGES.value(s);
    const t = STYLE_JUDGES.trend(s);
    const b = STYLE_JUDGES.breakout(s);
    return {
      score: v.score + t.score + b.score,
      maxScore: v.maxScore + t.maxScore + b.maxScore,
      reasons: [...v.reasons, ...t.reasons, ...b.reasons],
    };
  },
};

exports.getRecommendations = functions.https.onCall(
  { timeoutSeconds: 120, memory: "512MiB" },
  async (data, context) => {
    const market = data?.market || "both";
    const topN = data?.topN || 10;

    try {
      const db = admin.firestore();
      let query = db.collection("stockData");
      if (market !== "both") query = query.where("market", "==", market);

      const snap = await query.get();
      const all = snap.docs.map((d) => sanitizeForJson(d.data()));

      const results = {};
      for (const styleKey of Object.keys(STYLE_JUDGES)) {
        const judge = STYLE_JUDGES[styleKey];
        const scored = all
          .map((s) => ({ stock: s, ...judge(s) }))
          .filter((r) => r.score > 0)
          .sort((a, b) => b.score - a.score)
          .slice(0, topN);

        results[styleKey] = scored.map((r) => ({
          ticker: r.stock.ticker,
          name: r.stock.name,
          market: r.stock.market,
          price: r.stock.price,
          score: r.score,
          maxScore: r.maxScore,
          reasons: r.reasons,
        }));
      }

      return { results, scannedCount: all.length };
    } catch (e) {
      throw new functions.https.HttpsError("internal", "추천 계산 중 오류: " + e.message);
    }
  }
);

