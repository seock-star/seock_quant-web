const test = require("node:test");
const assert = require("node:assert/strict");
const { STYLE_JUDGES } = require("./recommendationFunctions");

test("value recommendation scores only observable qualifying metrics", () => {
  assert.deepEqual(STYLE_JUDGES.value({ per: 12, roe: 18 }), {
    score: 2,
    maxScore: 2,
    reasons: [
      "PER 12 (저평가 기준 15 이하)",
      "ROE 18% (우량 기준 15% 이상)",
    ],
  });
  assert.equal(STYLE_JUDGES.value({ per: null, roe: null }).score, 0);
});

test("mixed recommendation combines value, trend and breakout evidence", () => {
  const result = STYLE_JUDGES.mixed({
    per: 10,
    roe: 20,
    macdSignal: "골든크로스",
    adx: 30,
    high52wGap: -2,
    obvTrend: "상승",
  });
  assert.equal(result.score, 6);
  assert.equal(result.maxScore, 6);
  assert.equal(result.reasons.length, 6);
});
