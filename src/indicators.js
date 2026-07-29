// ─── 시장 위기 감지 지표 정의 ────────────────────────────────
// source: 'fred' = Cloud Functions에서 자동으로 가져옴 / 'manual' = 직접 입력 필요
// direction: 'high' = 값이 높을수록 위험 / 'low' = 값이 낮을수록 위험

export const INDICATORS = [
  {
    key: "vix",
    label: "VIX 지수 (공포지수)",
    unit: "",
    direction: "high",
    thresholds: { caution: 20, danger: 30 },
    weight: 7,
    description: "S&P500 옵션 변동성 기대치. 시장이 불안할수록 급등해요.",
    source: "fred",
  },
  {
    key: "mcclellan",
    label: "맥클레란 오실레이터 (다우30 기준)",
    unit: "",
    direction: "low",
    thresholds: { caution: -50, danger: -100 },
    weight: 6,
    description:
      "다우존스 산업평균지수의 현재 30개 구성종목에서 일별 상승·하락 수를 구해 19일 EMA−39일 EMA로 계산해요. 고전적 NYSE 전체 맥클레란과는 다른 ‘다우30 기반 커스텀 지표’이며, Yahoo 일봉을 서버에서 자동 수집합니다.",
    source: "yahoo",
  },
  {
    key: "fearGreed",
    label: "CNN Fear & Greed Index",
    unit: "",
    direction: "low",
    thresholds: { caution: 45, danger: 25 },
    weight: 3,
    description:
      "0(극단적 공포)~100(극단적 탐욕). CNN은 공개 API를 제공하지 않아 서버 자동조회와 캐시를 사용하며, 실패하면 직접 입력할 수 있어요.",
    source: "cnn",
  },
  {
    key: "yieldSpread",
    label: "美 장단기 금리차 (10Y-2Y)",
    unit: "%p",
    direction: "low",
    thresholds: { caution: 0.5, danger: 0 },
    weight: 9,
    description:
      "장기금리가 단기금리보다 낮아지는 '역전' 현상은 과거 경기침체 전조로 꼽혀요.",
    source: "fred",
  },
  {
    key: "highYieldSpread",
    label: "美 하이일드 스프레드",
    unit: "%",
    direction: "high",
    thresholds: { caution: 4, danger: 6 },
    weight: 12,
    description: "정크본드와 국채의 금리차. 커질수록 신용 리스크 우려가 커진 것.",
    source: "fred",
  },
  {
    key: "m2Growth",
    label: "美 M2 통화량 증가율 (YoY)",
    unit: "%",
    direction: "low",
    thresholds: { caution: 3, danger: 0 },
    weight: 4,
    description: "시중 유동성 증가 속도. 너무 낮거나 마이너스면 긴축 국면.",
    source: "fred",
  },
  {
    key: "cpi",
    label: "美 CPI (소비자물가, YoY)",
    unit: "%",
    direction: "high",
    thresholds: { caution: 3, danger: 5 },
    weight: 3,
    description: "인플레이션 지표. 너무 높으면 긴축 정책 압력 증가.",
    source: "fred",
  },
  {
    key: "pce",
    label: "美 PCE 물가지수 (YoY)",
    unit: "%",
    direction: "high",
    thresholds: { caution: 2.5, danger: 4 },
    weight: 5,
    description:
      "연준이 CPI보다 더 신뢰하는 물가 지표. 연준의 목표치는 2%예요.",
    source: "fred",
  },
  {
    key: "ppi",
    label: "美 생산자물가지수 PPI (YoY)",
    unit: "%",
    direction: "high",
    thresholds: { caution: 3, danger: 5 },
    weight: 2,
    description:
      "기업이 소비자에게 물건을 팔기 전 단계의 물가. CPI에 선행하는 경향이 있어요.",
    source: "fred",
  },
  {
    key: "ismPmi",
    label: "美 ISM 제조업 PMI",
    unit: "",
    direction: "low",
    thresholds: { caution: 50, danger: 45 },
    weight: 9,
    description:
      "50 이상이면 경기 확장, 미만이면 위축 국면. FRED에서는 2016년에 라이선스 문제로 제거됐고 Yahoo에도 신뢰할 수 있는 공식 값이 없어 현재는 직접 입력해요. Finnhub Economic Data 유료 플랜 연결 시 자동화할 수 있습니다.",
    source: "finnhub-economic",
  },
  {
    key: "unemployment",
    label: "美 실업률",
    unit: "%",
    direction: "high",
    thresholds: { caution: 4, danger: 5 },
    weight: 10,
    description: "고용시장 건전성 지표. 빠르게 오르면 경기침체 신호로 해석돼요.",
    source: "fred",
  },
  {
    key: "cardDelinquency",
    label: "美 신용카드 연체율",
    unit: "%",
    direction: "high",
    thresholds: { caution: 2.5, danger: 3.5 },
    weight: 6,
    description: "가계 재무 건전성 지표. 상승 시 소비 여력 악화 신호. (분기 데이터)",
    source: "fred",
  },
  {
    key: "totalPutCall",
    label: "Cboe 전체 풋/콜 비율",
    unit: "",
    direction: "high",
    thresholds: { caution: 1.05, danger: 1.25 },
    weight: 3,
    description: "전체 옵션의 풋 거래량을 콜 거래량으로 나눈 값입니다. 높아질수록 하락 방어 수요와 공포가 커졌다는 뜻이지만, 극단값은 반대매매 신호가 되기도 합니다.",
    source: "cboe",
  },
  {
    key: "equityPutCall",
    label: "Cboe 주식 풋/콜 비율",
    unit: "",
    direction: "high",
    thresholds: { caution: 0.8, danger: 1.0 },
    weight: 3,
    description: "개별 주식 옵션에서 풋과 콜 거래량을 비교합니다. 지수 헤지 영향을 덜 받고 투자자의 개별주식 심리를 살펴보는 보조지표입니다.",
    source: "cboe",
  },
  {
    key: "spxPutCall",
    label: "SPX 옵션 풋/콜 비율",
    unit: "",
    direction: "high",
    thresholds: { caution: 1.3, danger: 1.6 },
    weight: 2,
    description: "S&P500 지수 옵션의 방어 수요를 보여줍니다. 기관 헤지가 포함되므로 주식 풋/콜 비율과 함께 해석하세요.",
    source: "cboe",
  },
  {
    key: "nfci",
    label: "시카고 연은 금융여건지수",
    unit: "",
    direction: "high",
    thresholds: { caution: 0, danger: 0.5 },
    weight: 8,
    description: "자금시장·채권·주식·은행의 금융여건을 종합합니다. 0보다 높으면 역사적 평균보다 금융여건이 긴축적이라는 뜻입니다.",
    source: "fred",
  },
  {
    key: "financialStress",
    label: "세인트루이스 연은 금융스트레스",
    unit: "",
    direction: "high",
    thresholds: { caution: 0, danger: 1 },
    weight: 8,
    description: "금리·스프레드 등 18개 주간 지표를 합친 금융시장 스트레스 지수입니다. 0은 평균 수준, 양수는 평균보다 높은 스트레스를 뜻합니다.",
    source: "fred",
  },
];

// 값과 기준으로 상태(safe/caution/danger) 판정
export function evaluateStatus(indicator, value) {
  if (value == null) return "unknown";
  const { direction, thresholds } = indicator;
  if (direction === "high") {
    if (value >= thresholds.danger) return "danger";
    if (value >= thresholds.caution) return "caution";
    return "safe";
  } else {
    if (value <= thresholds.danger) return "danger";
    if (value <= thresholds.caution) return "caution";
    return "safe";
  }
}

// 종합 위험도 점수 계산 (0=안전 ~ 2=위험, 평균 후 등급 분류)
// statusOverrides: 특정 지표를 강제로 특정 상태로 취급하고 싶을 때 사용
// 예: { yieldSpread: "danger" } → 재역전 감지 시 원래 기준 대신 강제로 '위험' 처리
export function calculateOverallRisk(indicatorValues, statusOverrides = {}) {
  const scoreMap = { safe: 0, caution: 1, danger: 2, unknown: null };
  const weightedScores = INDICATORS.map((ind) => {
    const status =
      statusOverrides[ind.key] || evaluateStatus(ind, indicatorValues[ind.key]);
    const score = scoreMap[status];
    return score == null ? null : { score, weight: ind.weight || 0 };
  }).filter(Boolean);

  if (weightedScores.length === 0) {
    return {
      level: "unknown",
      label: "데이터 없음",
      avg: 0,
      availableWeight: 0,
    };
  }

  const availableWeight = weightedScores.reduce((sum, item) => sum + item.weight, 0);
  const avg =
    weightedScores.reduce((sum, item) => sum + item.score * item.weight, 0) /
    availableWeight;

  if (avg < 0.6) return { level: "safe", label: "안전", avg, availableWeight };
  if (avg < 1.2) return { level: "caution", label: "주의", avg, availableWeight };
  return { level: "danger", label: "위험", avg, availableWeight };
}
