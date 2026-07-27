// ─── 전략 목록 정의 ───────────────────────────────────────
// 여기에 전략을 추가하면 화면 드롭다운/파라미터 입력칸에 자동 반영됨
// (App.jsx는 이 파일만 보고 화면을 그림 - 로직 추가할 때 여기만 수정하면 됨)

export const STRATEGIES = {
  ma_cross: {
    label: "이동평균 교차 전략",
    description:
      "단기 이평선이 장기 이평선을 위로 뚫으면 매수, 아래로 뚫으면 매도",
    params: [
      { key: "shortPeriod", label: "단기 이평 기간(일)", default: 5 },
      { key: "longPeriod", label: "장기 이평 기간(일)", default: 20 },
    ],
  },
  rsi: {
    label: "RSI 과매수/과매도 전략",
    description: "RSI가 기준선 아래로 떨어지면 매수, 위로 올라가면 매도",
    params: [
      { key: "period", label: "RSI 계산 기간(일)", default: 14 },
      { key: "buyBelow", label: "매수 기준값 (이하)", default: 30 },
      { key: "sellAbove", label: "매도 기준값 (이상)", default: 70 },
    ],
  },
  value: {
    label: "가치투자 스타일 (PER/PBR)",
    description: "PER, PBR이 기준 이하로 저평가되면 매수",
    params: [
      { key: "maxPer", label: "최대 PER", default: 10 },
      { key: "maxPbr", label: "최대 PBR", default: 1 },
    ],
  },
  macd: {
    label: "MACD 전략",
    description:
      "MACD선이 시그널선을 위로 뚫으면 매수, 아래로 뚫으면 매도 (추세 추종)",
    params: [
      { key: "shortPeriod", label: "단기 EMA 기간", default: 12 },
      { key: "longPeriod", label: "장기 EMA 기간", default: 26 },
      { key: "signalPeriod", label: "시그널선 기간", default: 9 },
    ],
  },
  bollinger: {
    label: "볼린저밴드 전략",
    description:
      "주가가 하단 밴드를 터치하면 매수, 상단 밴드를 터치하면 매도 (평균회귀)",
    params: [
      { key: "period", label: "이동평균 기간(일)", default: 20 },
      { key: "stdDev", label: "표준편차 배수", default: 2 },
    ],
  },
  breakout_52w: {
    label: "52주 신고가 돌파 전략",
    description: "최근 52주 최고가를 갱신하며 돌파하면 매수 (모멘텀 추종)",
    params: [
      { key: "lookbackWeeks", label: "돌파 기준 기간(주)", default: 52 },
      { key: "stopLossPct", label: "손절 기준(%)", default: 8 },
    ],
  },
  stochastic: {
    label: "스토캐스틱 오실레이터 전략",
    description:
      "%K가 과매도 구간에서 %D를 상향 돌파하면 매수, 과매수 구간에서 하향 돌파하면 매도",
    params: [
      { key: "kPeriod", label: "%K 기간", default: 14 },
      { key: "dPeriod", label: "%D 기간(이동평균)", default: 3 },
      { key: "oversold", label: "과매도 기준값", default: 20 },
      { key: "overbought", label: "과매수 기준값", default: 80 },
    ],
  },
  oneil_rs: {
    label: "윌리엄 오닐 RS 점수 전략",
    description:
      "시장 대비 상대강도(RS)가 상위 기준 이상인 종목을 매수 (강세 종목 추종)",
    params: [
      { key: "rsPeriod", label: "RS 계산 기간(일)", default: 252 },
      { key: "minRsRank", label: "최소 RS 랭크(0~100)", default: 80 },
    ],
  },
};

// 벤치마크 선택 목록 (그래프에서 전략 성과와 비교할 지수)
export const BENCHMARKS = {
  kospi: { label: "KOSPI" },
  sp500: { label: "S&P 500" },
  none: { label: "비교 안 함" },
};
