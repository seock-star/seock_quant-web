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
    description: "S&P500 옵션 변동성 기대치. 시장이 불안할수록 급등해요.",
    source: "fred",
  },
  {
    key: "mcclellan",
    label: "맥클레란 오실레이터",
    unit: "",
    direction: "low",
    thresholds: { caution: 0, danger: -100 },
    description:
      "상승/하락 종목 수의 힘을 나타내는 지표. 크게 마이너스면 시장 전반이 약세라는 뜻이에요. (무료 공식 API가 없어 직접 입력해요)",
    source: "manual",
  },
  {
    key: "fearGreed",
    label: "CNN Fear & Greed Index",
    unit: "",
    direction: "low",
    thresholds: { caution: 45, danger: 25 },
    description:
      "0(극단적 공포)~100(극단적 탐욕). CNN 비공식 데이터라 가끔 안 불러와질 수 있어요.",
    source: "fred", // Cloud Functions에서 자동으로 가져옴 (CNN 비공식 소스)
  },
  {
    key: "yieldSpread",
    label: "美 장단기 금리차 (10Y-2Y)",
    unit: "%p",
    direction: "low",
    thresholds: { caution: 0.5, danger: 0 },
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
    description: "정크본드와 국채의 금리차. 커질수록 신용 리스크 우려가 커진 것.",
    source: "fred",
  },
  {
    key: "m2Growth",
    label: "美 M2 통화량 증가율 (YoY)",
    unit: "%",
    direction: "low",
    thresholds: { caution: 3, danger: 0 },
    description: "시중 유동성 증가 속도. 너무 낮거나 마이너스면 긴축 국면.",
    source: "fred",
  },
  {
    key: "cpi",
    label: "美 CPI (소비자물가, YoY)",
    unit: "%",
    direction: "high",
    thresholds: { caution: 3, danger: 5 },
    description: "인플레이션 지표. 너무 높으면 긴축 정책 압력 증가.",
    source: "fred",
  },
  {
    key: "pce",
    label: "美 PCE 물가지수 (YoY)",
    unit: "%",
    direction: "high",
    thresholds: { caution: 2.5, danger: 4 },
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
    description:
      "50 이상이면 경기 확장, 미만이면 위축 국면. (ISM은 유료 데이터라 직접 입력해요)",
    source: "manual",
  },
  {
    key: "unemployment",
    label: "美 실업률",
    unit: "%",
    direction: "high",
    thresholds: { caution: 4, danger: 5 },
    description: "고용시장 건전성 지표. 빠르게 오르면 경기침체 신호로 해석돼요.",
    source: "fred",
  },
  {
    key: "cardDelinquency",
    label: "美 신용카드 연체율",
    unit: "%",
    direction: "high",
    thresholds: { caution: 2.5, danger: 3.5 },
    description: "가계 재무 건전성 지표. 상승 시 소비 여력 악화 신호. (분기 데이터)",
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
  const scores = INDICATORS.map((ind) => {
    const status =
      statusOverrides[ind.key] || evaluateStatus(ind, indicatorValues[ind.key]);
    return scoreMap[status];
  }).filter((s) => s !== null);

  if (scores.length === 0) return { level: "unknown", label: "데이터 없음", avg: 0 };

  const avg = scores.reduce((a, b) => a + b, 0) / scores.length;

  if (avg < 0.6) return { level: "safe", label: "안전", avg };
  if (avg < 1.2) return { level: "caution", label: "주의", avg };
  return { level: "danger", label: "위험", avg };
}
