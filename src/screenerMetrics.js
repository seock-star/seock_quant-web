// ─── 프리셋 공통 규칙 ────────────────────────────────────────
// "전체"는 항상 첫 번째, "직접입력"은 항상 마지막.
// min/max가 없는 프리셋(전체, 직접입력)은 필터를 적용 안 하거나 수동입력으로 넘김.
const ALL = { label: "전체" };
const CUSTOM = { label: "직접입력", custom: true };

// ─── 펀더멘탈 분석 지표 ────────────────────────────────────
// tooltip 내용은 사용자가 정리한 엑셀(석영현의 시장현황표) 기준을 반영함
export const FUNDAMENTAL_METRICS = [
  {
    key: "per",
    label: "PER",
    unit: "",
    type: "number",
    tooltip:
      "주가 ÷ 주당순이익(EPS). 낮을수록 저평가로 봐요. S&P500 평균 PER과 비교해서 판단하는 게 좋아요. PER이 EPS 성장률과 비슷하면 적정가, PER이 EPS 성장률보다 낮으면 저평가로 해석해요.",
    presets: [
      ALL,
      { label: "저평가 (15 이하)", max: 15 },
      { label: "적정 (15~25)", min: 15, max: 25 },
      { label: "고평가 (25 이상)", min: 25 },
      CUSTOM,
    ],
  },
  {
    key: "forwardPer",
    label: "Forward PER",
    unit: "",
    type: "number",
    tooltip:
      "다음 회계연도 예상 실적 기준 PER. Forward PER이 현재 PER보다 낮으면 시장이 향후 성장을 기대하고 있다는 뜻이에요.",
    presets: [
      ALL,
      { label: "저평가 (15 이하)", max: 15 },
      { label: "적정 (15~25)", min: 15, max: 25 },
      { label: "고평가 (25 이상)", min: 25 },
      CUSTOM,
    ],
  },
  {
    key: "peg",
    label: "PEG",
    unit: "",
    type: "number",
    tooltip:
      "PER ÷ EPS 성장률. 1~1.2 이하면 저평가로 봐요. (기준을 조금 더 여유롭게 2 이하로 보거나, 대신 EPS 3년 성장률이 10% 이상인지 같이 보는 방법도 있어요)",
    presets: [
      ALL,
      { label: "저평가 (1 이하)", max: 1 },
      { label: "적정 (1~2)", min: 1, max: 2 },
      { label: "고평가 (2 이상)", min: 2 },
      CUSTOM,
    ],
  },
  {
    key: "pbr",
    label: "PBR",
    unit: "",
    type: "number",
    tooltip: "주가 ÷ 주당순자산(BPS). 3 미만이면 무난한 수준으로 봐요.",
    presets: [
      ALL,
      { label: "저평가 (1 이하)", max: 1 },
      { label: "적정 (1~3)", min: 1, max: 3 },
      { label: "고평가 (3 이상)", min: 3 },
      CUSTOM,
    ],
  },
  {
    key: "roe",
    label: "ROE",
    unit: "%",
    type: "number",
    tooltip: "자기자본이익률. 15% 이상이면 우량 기업으로 판단하는 기준이에요.",
    presets: [
      ALL,
      { label: "낮음 (10% 미만)", max: 10 },
      { label: "양호 (10~20%)", min: 10, max: 20 },
      { label: "우수 (20%+)", min: 20 },
      CUSTOM,
    ],
  },
  {
    key: "roic",
    label: "ROIC",
    unit: "%",
    type: "number",
    tooltip:
      "투하자본이익률 = 세후순영업이익(NOPAT) ÷ 투하자본(IC). 회사가 투입한 자본을 얼마나 효율적으로 굴렸는지 보는 지표예요. 이익수익률과 함께 높은 종목을 찾는 걸 '마법공식' 전략이라고도 불러요.",
    presets: [
      ALL,
      { label: "낮음 (10% 미만)", max: 10 },
      { label: "양호 (10~20%)", min: 10, max: 20 },
      { label: "우수 (20%+)", min: 20 },
      CUSTOM,
    ],
  },
  {
    key: "gpm",
    label: "매출총이익률 (GPM)",
    unit: "%",
    type: "number",
    tooltip:
      "매출에서 매출원가를 뺀 비율. 일반 기업은 20~40%, 가치주·성장주는 35% 이상을 기준으로 봐요. 최근 5년간 GPM이 떨어지지 않는지 함께 확인하는 게 숫자 하나보다 더 중요해요.",
    presets: [
      ALL,
      { label: "낮음 (20% 미만)", max: 20 },
      { label: "보통 (20~35%)", min: 20, max: 35 },
      { label: "우수 (35%+)", min: 35 },
      CUSTOM,
    ],
  },
  {
    key: "opMargin",
    label: "영업이익률",
    unit: "%",
    type: "number",
    tooltip: "매출 대비 영업이익 비율. 8% 이상이면 양호한 수준으로 봐요.",
    presets: [
      ALL,
      { label: "낮음 (8% 미만)", max: 8 },
      { label: "양호 (8%+)", min: 8 },
      CUSTOM,
    ],
  },
  {
    key: "debtRatio",
    label: "부채비율",
    unit: "",
    type: "number",
    tooltip:
      "부채 ÷ 자기자본. 1 미만이면 안전한 수준, 제조업은 자본집약적이라 2 미만까지도 괜찮게 봐요.",
    presets: [
      ALL,
      { label: "안전 (1 미만)", max: 1 },
      { label: "보통 (1~2)", min: 1, max: 2 },
      { label: "위험 (2 이상)", min: 2 },
      CUSTOM,
    ],
  },
  {
    key: "pfcf",
    label: "P/FCF",
    unit: "",
    type: "number",
    tooltip:
      "시가총액 ÷ 잉여현금흐름(FCF). 기업의 현금 창출력 대비 주가 수준을 보여줘요. 10~20배 이하면 양호한 편이에요.",
    presets: [
      ALL,
      { label: "저평가 (10 이하)", max: 10 },
      { label: "적정 (10~20)", min: 10, max: 20 },
      { label: "고평가 (20 이상)", min: 20 },
      CUSTOM,
    ],
  },
  {
    key: "beta",
    label: "베타 (Beta)",
    unit: "",
    type: "number",
    tooltip:
      "시장(지수) 대비 주가 변동성. 1이면 시장과 동일, 2 미만이면 비교적 안정적으로 봐요. 다만 중형 성장주는 1.5 이상도 흔해요.",
    presets: [
      ALL,
      { label: "안정 (1 미만)", max: 1 },
      { label: "보통 (1~1.5)", min: 1, max: 1.5 },
      { label: "변동성 큼 (1.5+)", min: 1.5 },
      CUSTOM,
    ],
  },
  {
    key: "instOwn",
    label: "기관보유율",
    unit: "%",
    type: "number",
    tooltip:
      "기관 투자자가 보유한 지분 비율. 50% 이상이면 기관들의 신뢰도가 높다고 해석하는 경우가 많아요.",
    presets: [
      ALL,
      { label: "낮음 (30% 미만)", max: 30 },
      { label: "보통 (30~50%)", min: 30, max: 50 },
      { label: "높음 (50%+)", min: 50 },
      CUSTOM,
    ],
  },
];

// ─── 기술적분석 지표 ────────────────────────────────────────
export const TECHNICAL_METRICS = [
  {
    key: "rsi",
    label: "RSI",
    unit: "",
    type: "number",
    tooltip:
      "상대강도지수. 70 이상이면 과매수(고평가 우려), 30 이하면 과매도(저평가 우려)로 보는 게 일반적이에요.",
    presets: [
      ALL,
      { label: "과매도 (30 이하)", max: 30 },
      { label: "중립 (30~70)", min: 30, max: 70 },
      { label: "과매수 (70 이상)", min: 70 },
      CUSTOM,
    ],
  },
  {
    key: "adx",
    label: "ADX (추세 강도)",
    unit: "",
    type: "number",
    tooltip:
      "추세가 얼마나 강한지 보여주는 지표(방향은 안 알려줘요). 20 미만이면 뚜렷한 추세 없이 횡보, 25 이상이면 추세가 강하게 형성 중이라고 봐요.",
    presets: [
      ALL,
      { label: "횡보 (20 미만)", max: 20 },
      { label: "추세 형성 중 (20~25)", min: 20, max: 25 },
      { label: "강한 추세 (25+)", min: 25 },
      CUSTOM,
    ],
  },
  {
    key: "cci",
    label: "CCI (시장 온도계)",
    unit: "",
    type: "number",
    tooltip:
      "-100~100 범위를 기준으로 보는 지표. +100 돌파는 '상승 추세 시작'(추격 매수 고려), -100 하향은 '시장이 얼어붙음'(저점 매수 준비) 신호로 해석해요.",
    presets: [
      ALL,
      { label: "침체 (-100 이하)", max: -100 },
      { label: "중립 (-100~100)", min: -100, max: 100 },
      { label: "과열 (100 이상)", min: 100 },
      CUSTOM,
    ],
  },
  {
    key: "cmf",
    label: "CMF (자금 흐름)",
    unit: "",
    type: "number",
    tooltip:
      "21일 기준 자금 유입/이탈을 계산한 지표. 0 이상이면 돈이 들어오고 있다는(매수세 우위) 뜻이에요.",
    presets: [
      ALL,
      { label: "자금 유출 (0 미만)", max: 0 },
      { label: "자금 유입 (0 이상)", min: 0 },
      CUSTOM,
    ],
  },
  {
    key: "bbPercentB",
    label: "볼린저밴드 위치 (%B)",
    unit: "",
    type: "number",
    tooltip:
      "현재가가 볼린저밴드 안에서 어디쯤 있는지 0~1로 표현 (0=하단, 0.5=중앙, 1=상단). 0 미만이면 하단(-2시그마) 이탈, 1 초과면 상단(+2시그마) 돌파를 의미해요.",
    presets: [
      ALL,
      { label: "하단 이탈 (0 미만)", max: 0 },
      { label: "밴드 내 (0~1)", min: 0, max: 1 },
      { label: "상단 돌파 (1 이상)", min: 1 },
      CUSTOM,
    ],
  },
  {
    key: "high52wGap",
    label: "52주 고가 대비",
    unit: "%",
    type: "number",
    tooltip:
      "현재가가 52주 최고가 대비 몇 % 떨어져 있는지. 0에 가까울수록 신고가 근처라는 뜻이라 모멘텀 전략에서 자주 봐요.",
    presets: [
      ALL,
      { label: "신고가 근접 (-5% 이내)", min: -5 },
      { label: "조정 중 (-20~-5%)", min: -20, max: -5 },
      { label: "큰 하락 (-20% 이하)", max: -20 },
      CUSTOM,
    ],
  },
  {
    key: "obvTrend",
    label: "OBV 추세 ('거짓말탐지기')",
    unit: "",
    type: "select",
    options: ["전체", "상승", "횡보", "하락"],
    tooltip:
      "주가 상승일의 거래량은 더하고 하락일의 거래량은 빼서 누적한 지표. 주가는 안 움직이는데 OBV만 오르면 '매집 신호', 주가는 오르는데 OBV가 빠지면 '가짜 상승'일 수 있어요.",
  },
  {
    key: "macdSignal",
    label: "MACD 신호",
    unit: "",
    type: "select",
    options: ["전체", "골든크로스", "데드크로스", "중립"],
    tooltip:
      "단기/장기 이동평균의 차이로 추세 방향을 보는 지표. 골든크로스(단기선이 장기선을 위로 돌파)면 매수 신호, 데드크로스(아래로 돌파)면 매도 신호로 해석해요.",
  },
];
