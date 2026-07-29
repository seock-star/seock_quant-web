const STYLE_JUDGES = {
  value: (stock) => {
    const reasons = [];
    let score = 0;
    if (stock.per != null && stock.per <= 15) {
      score += 1;
      reasons.push(`PER ${stock.per} (저평가 기준 15 이하)`);
    }
    if (stock.roe != null && stock.roe >= 15) {
      score += 1;
      reasons.push(`ROE ${stock.roe}% (우량 기준 15% 이상)`);
    }
    return { score, maxScore: 2, reasons };
  },
  trend: (stock) => {
    const reasons = [];
    let score = 0;
    if (stock.macdSignal === "골든크로스") {
      score += 1;
      reasons.push("MACD 골든크로스 발생");
    }
    if (stock.adx != null && stock.adx >= 25) {
      score += 1;
      reasons.push(`ADX ${stock.adx} (강한 추세 기준 25 이상)`);
    }
    return { score, maxScore: 2, reasons };
  },
  breakout: (stock) => {
    const reasons = [];
    let score = 0;
    if (stock.high52wGap != null && stock.high52wGap >= -5) {
      score += 1;
      reasons.push(`52주 고가 대비 ${stock.high52wGap}% (신고가 근접)`);
    }
    if (stock.obvTrend === "상승") {
      score += 1;
      reasons.push("OBV 상승세 (자금 유입)");
    }
    return { score, maxScore: 2, reasons };
  },
};

STYLE_JUDGES.mixed = (stock) => {
  const value = STYLE_JUDGES.value(stock);
  const trend = STYLE_JUDGES.trend(stock);
  const breakout = STYLE_JUDGES.breakout(stock);
  return {
    score: value.score + trend.score + breakout.score,
    maxScore: value.maxScore + trend.maxScore + breakout.maxScore,
    reasons: [...value.reasons, ...trend.reasons, ...breakout.reasons],
  };
};

function createRecommendationFunctions({
  functions,
  admin,
  requireConfiguredAppCheck,
  enforceQuota,
  sanitizeForJson,
}) {
  return {
    getRecommendations: functions.https.onCall(
      { timeoutSeconds: 120, memory: "512MiB" },
      async (data, context) => {
        requireConfiguredAppCheck(context);
        await enforceQuota(context, "recommendations", 20, 60);
        const request = data?.data ?? data ?? {};
        const market = request.market || "both";
        const topN = Math.max(1, Math.min(50, Number(request.topN) || 10));

        try {
          let query = admin.firestore().collection("stockData");
          if (market !== "both") query = query.where("market", "==", market);
          const snapshot = await query.get();
          const stocks = snapshot.docs.map((document) =>
            sanitizeForJson(document.data())
          );
          const results = Object.fromEntries(
            Object.entries(STYLE_JUDGES).map(([styleKey, judge]) => {
              const ranked = stocks
                .map((stock) => ({ stock, ...judge(stock) }))
                .filter((result) => result.score > 0)
                .sort((left, right) => right.score - left.score)
                .slice(0, topN)
                .map((result) => ({
                  ticker: result.stock.ticker,
                  name: result.stock.name,
                  market: result.stock.market,
                  price: result.stock.price,
                  score: result.score,
                  maxScore: result.maxScore,
                  reasons: result.reasons,
                }));
              return [styleKey, ranked];
            })
          );
          return { results, scannedCount: stocks.length };
        } catch (error) {
          throw new functions.https.HttpsError(
            "internal",
            `추천 계산 중 오류: ${error.message}`
          );
        }
      }
    ),
  };
}

module.exports = { createRecommendationFunctions, STYLE_JUDGES };
