const all = { label: "전체" };
const custom = { label: "직접 입력", custom: true };

const range = (label, min, max) => ({ label, min, max });
const numberMetric = (key, label, group, presets, extra = {}) => ({
  key,
  label,
  group,
  type: "number",
  unit: "",
  presets: [all, ...presets, custom],
  ...extra,
});

export const SCREENER_GROUPS = [
  { id: "overview", label: "기본정보" },
  { id: "valuation", label: "밸류에이션" },
  { id: "quality", label: "수익성·재무" },
  { id: "technical", label: "기술적 분석", markets: ["kr"] },
];

export const FUNDAMENTAL_METRICS = [
  numberMetric("price", "현재가", "overview", [
    range("1만원 이하", undefined, 10000),
    range("1만~5만원", 10000, 50000),
    range("5만원 이상", 50000),
  ], { tooltip: "한국은 원, 미국은 달러 기준입니다. 직접 입력할 때 시장별 통화 차이를 확인하세요." }),
  numberMetric("marketCap", "시가총액", "overview", [], {
    tooltip: "한국과 미국의 저장 단위가 다르므로 시장을 하나 선택한 뒤 직접 범위를 입력하는 것이 안전합니다.",
  }),
  numberMetric("volume", "거래량", "overview", [
    range("10만주 이상", 100000),
    range("100만주 이상", 1000000),
  ]),
  numberMetric("beta", "베타", "overview", [
    range("낮은 변동성 (<1)", undefined, 1),
    range("시장 수준 (0.8~1.2)", 0.8, 1.2),
    range("높은 변동성 (>1.5)", 1.5),
  ], { supportedMarkets: ["us"], source: "Finnhub" }),

  numberMetric("per", "PER", "valuation", [
    range("저평가 (0~10)", 0, 10),
    range("15 이하", 0, 15),
    range("15~25", 15, 25),
    range("25 이상", 25),
  ], { tooltip: "주가를 주당순이익으로 나눈 값입니다. 적자기업의 음수 PER은 저평가로 보지 않도록 최솟값 0을 사용합니다." }),
  numberMetric("forwardPer", "Forward PER", "valuation", [
    range("15 이하", 0, 15),
    range("15~25", 15, 25),
  ], { supportedMarkets: ["us"], source: "Finnhub" }),
  numberMetric("peg", "PEG", "valuation", [
    range("1 이하", 0, 1),
    range("1~2", 1, 2),
  ], { supportedMarkets: ["us"], source: "Finnhub" }),
  numberMetric("pbr", "PBR", "valuation", [
    range("1 이하", 0, 1),
    range("1~3", 1, 3),
    range("3 이상", 3),
  ]),
  numberMetric("pfcf", "P/FCF", "valuation", [
    range("10 이하", 0, 10),
    range("10~20", 10, 20),
  ], { source: "Finnhub / DART" }),

  numberMetric("roe", "ROE", "quality", [
    range("10% 이상", 10),
    range("15% 이상", 15),
    range("20% 이상", 20),
  ], { unit: "%" }),
  numberMetric("roic", "ROIC", "quality", [
    range("10% 이상", 10),
    range("15% 이상", 15),
    range("20% 이상", 20),
  ], { unit: "%" }),
  numberMetric("gpm", "매출총이익률", "quality", [
    range("20% 이상", 20),
    range("35% 이상", 35),
  ], { unit: "%" }),
  numberMetric("opMargin", "영업이익률", "quality", [
    range("8% 이상", 8),
    range("15% 이상", 15),
  ], { unit: "%" }),
  numberMetric("niMargin", "순이익률", "quality", [
    range("5% 이상", 5),
    range("10% 이상", 10),
  ], { unit: "%" }),
  numberMetric("debtRatio", "부채/자본", "quality", [
    range("1 미만", undefined, 1),
    range("1~2", 1, 2),
    range("2 이상", 2),
  ], { tooltip: "총부채를 자기자본으로 나눈 값입니다. 업종별 차이가 큽니다." }),
];

export const TECHNICAL_METRICS = [
  numberMetric("priceChangePct", "1일 등락률", "technical", [
    range("상승", 0),
    range("3% 이상 상승", 3),
    range("3% 이상 하락", undefined, -3),
  ], { unit: "%" }),
  numberMetric("rsi", "RSI(14)", "technical", [
    range("과매도 (30 이하)", undefined, 30),
    range("중립 (30~70)", 30, 70),
    range("강세 (50~70)", 50, 70),
    range("과매수 (70 이상)", 70),
  ]),
  numberMetric("adx", "ADX(14)", "technical", [
    range("약한 추세 (<20)", undefined, 20),
    range("추세 형성 (20~25)", 20, 25),
    range("강한 추세 (25 이상)", 25),
  ]),
  numberMetric("cci", "CCI(20)", "technical", [
    range("과매도 (-100 이하)", undefined, -100),
    range("중립 (-100~100)", -100, 100),
    range("강세 돌파 (100 이상)", 100),
  ]),
  numberMetric("cmf", "CMF(20)", "technical", [
    range("자금 유출 (<0)", undefined, 0),
    range("자금 유입 (>0)", 0),
    range("강한 유입 (>0.1)", 0.1),
  ]),
  numberMetric("high52wGap", "52주 최고가 대비", "technical", [
    range("신고가 근접 (-5% 이내)", -5, 0),
    range("조정 (-20~-5%)", -20, -5),
    range("20% 이상 하락", undefined, -20),
  ], { unit: "%" }),
  numberMetric("sma20Gap", "20일선 대비", "technical", [
    range("20일선 위", 0),
    range("5% 이상 위", 5),
    range("20일선 아래", undefined, 0),
  ], { unit: "%" }),
  numberMetric("sma60Gap", "60일선 대비", "technical", [
    range("60일선 위", 0),
    range("10% 이상 위", 10),
    range("60일선 아래", undefined, 0),
  ], { unit: "%" }),
  numberMetric("volumeRatio20", "20일 평균 거래량 대비", "technical", [
    range("평균 이상", 1),
    range("1.5배 이상", 1.5),
    range("2배 이상", 2),
  ], { unit: "배" }),
  numberMetric("bbPercentB", "볼린저밴드 %B", "technical", [
    range("하단 이탈", undefined, 0),
    range("밴드 안", 0, 1),
    range("상단 돌파", 1),
  ]),
  {
    key: "macdSignal",
    label: "MACD 신호",
    group: "technical",
    type: "select",
    options: ["전체", "골든크로스", "데드크로스", "중립"],
  },
  {
    key: "obvTrend",
    label: "OBV 추세",
    group: "technical",
    type: "select",
    options: ["전체", "상승", "횡보", "하락"],
  },
];

export const ALL_SCREENER_METRICS = [
  ...FUNDAMENTAL_METRICS,
  ...TECHNICAL_METRICS,
];
