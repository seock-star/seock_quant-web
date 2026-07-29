export const INVESTOR_PROFILES = [
  {
    id: "bogle",
    name: "존 보글형",
    subtitle: "저비용 장기 인덱스",
    emoji: "🌱",
    color: "#2563eb",
    scores: { risk: 2, active: 1, value: 2, growth: 2, trend: 1, diversify: 5 },
    summary: "시장 전체를 낮은 비용으로 오래 보유하는 단순하고 강한 방식",
    method: ["광범위 지수 ETF 중심", "정기 적립식 매수", "잦은 매매와 예측 줄이기"],
    screener: ["스크리너보다 비용·분산·추적오차를 우선", "개별주는 학습용 소규모로 제한"],
    preset: { strategy: "value_quality", rebalanceFrequency: "annual", topN: 20 },
  },
  {
    id: "dalio",
    name: "레이 달리오형",
    subtitle: "올웨더 자산배분",
    emoji: "🧭",
    color: "#0891b2",
    scores: { risk: 2, active: 2, value: 2, growth: 2, trend: 2, diversify: 5 },
    summary: "서로 다른 경제 환경에 강한 자산을 섞어 큰 손실을 낮추는 방식",
    method: ["주식·채권·금·현금 분산", "위험기여도 기준 비중", "분기 또는 연 1회 리밸런싱"],
    screener: ["저변동성·재무건전성 우선", "한 업종 집중을 피하고 상관관계 확인"],
    preset: { strategy: "quality", rebalanceFrequency: "quarterly", topN: 20 },
  },
  {
    id: "buffett",
    name: "워런 버핏형",
    subtitle: "우량기업 가치투자",
    emoji: "🏰",
    color: "#7c3aed",
    scores: { risk: 3, active: 2, value: 5, growth: 3, trend: 1, diversify: 2 },
    summary: "좋은 사업을 합리적인 가격에 사서 장기간 복리로 보유하는 방식",
    method: ["높은 ROE·ROIC와 지속 가능한 현금흐름", "낮은 부채와 경제적 해자", "이해 가능한 기업 장기 보유"],
    screener: ["ROE·영업이익률 상위", "부채비율 하위", "PER·P/FCF는 업종 내 비교"],
    preset: { strategy: "value_quality", rebalanceFrequency: "annual", topN: 10 },
  },
  {
    id: "graham",
    name: "벤저민 그레이엄형",
    subtitle: "안전마진 딥밸류",
    emoji: "🛡️",
    color: "#475569",
    scores: { risk: 2, active: 3, value: 5, growth: 1, trend: 1, diversify: 4 },
    summary: "내재가치보다 충분히 싼 종목을 분산해 안전마진을 확보하는 방식",
    method: ["낮은 PER·PBR", "유동자산과 부채 점검", "한 종목보다 바스켓 접근"],
    screener: ["PER·PBR 하위 20%", "부채 과다·적자 지속 기업 제외", "최소 20종목 분산"],
    preset: { strategy: "value", rebalanceFrequency: "annual", topN: 20 },
  },
  {
    id: "lynch",
    name: "피터 린치형",
    subtitle: "생활 속 성장주 발굴",
    emoji: "🔎",
    color: "#16a34a",
    scores: { risk: 4, active: 4, value: 3, growth: 5, trend: 2, diversify: 3 },
    summary: "직접 이해할 수 있는 성장 기업을 합리적인 가격에서 찾는 방식",
    method: ["사업을 한 문장으로 설명", "이익성장과 PEG 확인", "성장 둔화·재고 증가 점검"],
    screener: ["양의 이익성장·PEG", "매출과 영업이익 동반 성장", "과도한 부채 제외"],
    preset: { strategy: "value_quality", rebalanceFrequency: "quarterly", topN: 15 },
  },
  {
    id: "wood",
    name: "캐시 우드형",
    subtitle: "파괴적 혁신 성장",
    emoji: "🚀",
    color: "#db2777",
    scores: { risk: 5, active: 4, value: 1, growth: 5, trend: 3, diversify: 2 },
    summary: "장기 기술 변화의 수혜 기업에 높은 변동성을 감수하고 투자하는 방식",
    method: ["AI·로봇·바이오 등 장기 테마", "작은 비중으로 시작", "가설 훼손 여부를 지속 점검"],
    screener: ["매출성장·R&D·총이익률 우선", "적자기업은 현금소진 기간 확인", "포트폴리오 상한 설정"],
    preset: { strategy: "quality", rebalanceFrequency: "quarterly", topN: 10 },
  },
  {
    id: "o_shaughnessy",
    name: "제임스 오쇼너시형",
    subtitle: "규칙 기반 멀티팩터",
    emoji: "🧮",
    color: "#4f46e5",
    scores: { risk: 3, active: 4, value: 4, growth: 2, trend: 4, diversify: 4 },
    summary: "감정을 배제하고 가치·퀄리티·모멘텀 순위를 반복 적용하는 방식",
    method: ["사전에 정한 팩터 순위", "충분한 종목 분산", "정해진 주기에만 리밸런싱"],
    screener: ["가치+모멘텀 복합순위", "팩터별 결측치 확인", "거래비용 포함 백테스트"],
    preset: { strategy: "value_momentum", rebalanceFrequency: "quarterly", topN: 20 },
  },
  {
    id: "greenblatt",
    name: "조엘 그린블라트형",
    subtitle: "매직 포뮬러",
    emoji: "✨",
    color: "#ca8a04",
    scores: { risk: 3, active: 3, value: 5, growth: 2, trend: 1, diversify: 4 },
    summary: "자본수익성이 높으면서 이익 대비 가격이 싼 기업을 순위화하는 방식",
    method: ["ROIC와 이익수익률 결합", "상위 종목을 분산 보유", "연 1회 규칙적으로 교체"],
    screener: ["ROIC 상위 + PER 하위", "금융·유틸리티는 별도 비교", "일회성 이익 확인"],
    preset: { strategy: "magic_formula", rebalanceFrequency: "annual", topN: 20 },
  },
  {
    id: "minervini",
    name: "마크 미너비니형",
    subtitle: "추세·실적 모멘텀",
    emoji: "📈",
    color: "#ea580c",
    scores: { risk: 5, active: 5, value: 1, growth: 5, trend: 5, diversify: 2 },
    summary: "강한 실적과 가격 추세가 함께 나타나는 종목을 엄격히 관리하는 방식",
    method: ["상승 추세와 신고가 근처 종목", "손절 기준을 매수 전에 결정", "약한 시장에서는 현금 확대"],
    screener: ["12개월 모멘텀 상위", "매출·EPS 성장 확인", "200일선 위·거래량 증가"],
    preset: { strategy: "value_momentum", rebalanceFrequency: "monthly", topN: 10 },
  },
  {
    id: "schloss",
    name: "월터 슐로스형",
    subtitle: "소외된 자산가치",
    emoji: "🗝️",
    color: "#0f766e",
    scores: { risk: 3, active: 3, value: 5, growth: 1, trend: 1, diversify: 5 },
    summary: "인기보다 재무상태표와 자산가치에 집중해 넓게 분산하는 방식",
    method: ["장부가 대비 할인", "낮은 부채와 충분한 자산", "촉매를 예측하기보다 분산"],
    screener: ["PBR·부채비율 우선", "시가총액 대비 순자산", "유동성 부족 종목 주의"],
    preset: { strategy: "value", rebalanceFrequency: "annual", topN: 25 },
  },
];

export const SURVEY_QUESTIONS = [
  { id: "loss", text: "투자 중 계좌가 얼마나 떨어져도 계획을 유지할 수 있나요?", options: [["-5%도 불편해요", { risk: 1 }], ["-10% 정도", { risk: 2 }], ["-20% 정도", { risk: 3 }], ["-30% 이상도 감수", { risk: 5 }]] },
  { id: "horizon", text: "투자금을 사용할 예정이 없는 기간은?", options: [["1년 이내", { risk: 1 }], ["1~3년", { risk: 2 }], ["3~7년", { risk: 4 }], ["7년 이상", { risk: 5 }]] },
  { id: "style", text: "가장 마음이 가는 투자 방식은?", options: [["싸게 사기", { value: 5 }], ["빠르게 성장하는 기업", { growth: 5 }], ["오르는 흐름 따라가기", { trend: 5 }], ["시장 전체 보유", { diversify: 5, active: 1 }]] },
  { id: "effort", text: "한 달에 투자 공부에 쓸 수 있는 시간은?", options: [["1시간 미만", { active: 1 }], ["1~3시간", { active: 2 }], ["3~10시간", { active: 4 }], ["10시간 이상", { active: 5 }]] },
  { id: "drop", text: "보유 종목이 한 달 만에 20% 하락하면?", options: [["즉시 매도", { risk: 1, trend: 3 }], ["절반 매도", { risk: 2 }], ["가설을 다시 점검", { risk: 3, value: 3 }], ["조건이 같으면 추가매수", { risk: 5, value: 5 }]] },
  { id: "certainty", text: "어떤 결과를 더 선호하나요?", options: [["작아도 안정적인 수익", { risk: 1, diversify: 5 }], ["시장 평균 수준", { risk: 2, diversify: 5 }], ["변동성을 감수한 초과수익", { risk: 4, active: 4 }], ["큰 손실 가능성이 있어도 큰 수익", { risk: 5, growth: 5 }]] },
  { id: "companies", text: "적당한 보유 종목 수는?", options: [["1~5개", { diversify: 1 }], ["6~10개", { diversify: 2 }], ["11~20개", { diversify: 4 }], ["시장 전체", { diversify: 5, active: 1 }]] },
  { id: "signal", text: "매수 판단에서 가장 신뢰하는 것은?", options: [["재무제표와 가격", { value: 5 }], ["제품과 미래시장", { growth: 5 }], ["가격·거래량 추세", { trend: 5 }], ["장기 자산배분 원칙", { diversify: 5 }]] },
  { id: "rebalance", text: "포트폴리오를 얼마나 자주 점검하고 싶나요?", options: [["매주", { active: 5, trend: 4 }], ["매월", { active: 4 }], ["분기", { active: 3 }], ["연 1회", { active: 1, diversify: 4 }]] },
  { id: "income", text: "현재 소득과 비상자금 상태는?", options: [["불안정·비상자금 부족", { risk: 1 }], ["불안정·비상자금 있음", { risk: 2 }], ["안정적·6개월 비상자금", { risk: 4 }], ["매우 안정적·충분한 현금", { risk: 5 }]] },
  { id: "news", text: "시장 뉴스가 불안할 때 행동은?", options: [["모두 현금화", { risk: 1 }], ["비중 축소", { trend: 3 }], ["원래 규칙 유지", { active: 2, diversify: 4 }], ["좋은 종목을 더 탐색", { value: 4, risk: 4 }]] },
  { id: "goal", text: "이 서비스에서 가장 얻고 싶은 것은?", options: [["간단한 장기 투자 계획", { active: 1, diversify: 5 }], ["저평가 우량주 찾기", { value: 5 }], ["성장주 아이디어", { growth: 5 }], ["검증된 퀀트 규칙", { active: 4, trend: 4, value: 3 }]] },
];

const DIMENSIONS = ["risk", "active", "value", "growth", "trend", "diversify"];

export function matchInvestorProfiles(answers) {
  const totals = Object.fromEntries(DIMENSIONS.map((key) => [key, 0]));
  const counts = Object.fromEntries(DIMENSIONS.map((key) => [key, 0]));
  Object.values(answers).forEach((score) => {
    Object.entries(score || {}).forEach(([key, value]) => {
      totals[key] += value;
      counts[key] += 1;
    });
  });
  const normalized = Object.fromEntries(
    DIMENSIONS.map((key) => [key, counts[key] ? totals[key] / counts[key] : 3])
  );
  return INVESTOR_PROFILES.map((profile) => ({
    ...profile,
    match: Math.round(
      100 -
        (DIMENSIONS.reduce(
          (sum, key) => sum + Math.abs(profile.scores[key] - normalized[key]),
          0
        ) /
          (DIMENSIONS.length * 4)) *
          55
    ),
  })).sort((left, right) => right.match - left.match);
}

export function getProfile(id) {
  return INVESTOR_PROFILES.find((profile) => profile.id === id) || INVESTOR_PROFILES[0];
}
