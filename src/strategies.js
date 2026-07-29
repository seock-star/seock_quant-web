export const STRATEGIES = {
  buy_hold: {
    label: "매수 후 보유",
    category: "가격 기반",
    description: "첫 거래일부터 종목을 보유합니다. 다른 전략의 기준선으로 사용합니다.",
    available: true,
    params: [],
  },
  ma_trend: {
    label: "추세 필터",
    category: "가격 기반",
    description: "전일 종가가 장기 이동평균 위일 때만 보유합니다.",
    available: true,
    params: [
      { key: "trendDays", label: "이동평균 거래일", default: 200, min: 20, max: 300 },
    ],
  },
  absolute_momentum: {
    label: "절대 모멘텀",
    category: "가격 기반",
    description: "전일 기준 장기 수익률이 0%보다 높을 때만 보유합니다.",
    available: true,
    params: [
      { key: "momentumDays", label: "모멘텀 거래일", default: 252, min: 20, max: 300 },
    ],
  },
  dual_momentum: {
    label: "듀얼 모멘텀",
    category: "가격 기반",
    description: "절대 수익률이 양수이고 KOSPI200 ETF보다 강할 때만 보유합니다.",
    available: true,
    params: [
      { key: "momentumDays", label: "모멘텀 거래일", default: 252, min: 20, max: 300 },
    ],
  },
  defensive_trend: {
    label: "방어형 추세·모멘텀",
    category: "가격 기반",
    description: "장기 추세와 절대 모멘텀 조건을 모두 만족할 때만 보유합니다.",
    available: true,
    params: [
      { key: "trendDays", label: "이동평균 거래일", default: 200, min: 20, max: 300 },
      { key: "momentumDays", label: "모멘텀 거래일", default: 252, min: 20, max: 300 },
    ],
  },
  value_quality: {
    label: "저평가 + 퀄리티 복합",
    category: "재무 기반",
    description: "PER·PBR·P/FCF·ROE·ROIC 순위를 결합합니다.",
    available: false,
    unavailableReason: "공시일 기준 과거 재무 스냅샷 구축 필요",
    params: [],
  },
  magic_formula: {
    label: "Magic Formula",
    category: "재무 기반",
    description: "이익수익률과 투하자본수익률 순위를 결합합니다.",
    available: false,
    unavailableReason: "과거 EV·EBIT·투하자본 데이터 구축 필요",
    params: [],
  },
  piotroski: {
    label: "Piotroski F-Score",
    category: "재무 기반",
    description: "수익성·레버리지·효율성의 9개 신호로 재무 건전성을 평가합니다.",
    available: false,
    unavailableReason: "연속된 과거 공시 재무제표 구축 필요",
    params: [],
  },
  value_momentum: {
    label: "가치 + 모멘텀",
    category: "재무 기반",
    description: "가치 순위와 중기 가격 모멘텀 순위를 결합합니다.",
    available: false,
    unavailableReason: "과거 시점 종목 유니버스와 재무 스냅샷 구축 필요",
    params: [],
  },
};

export const BENCHMARKS = {
  kospi200: { label: "KOSPI 200 ETF (069500)", ticker: "069500" },
};
