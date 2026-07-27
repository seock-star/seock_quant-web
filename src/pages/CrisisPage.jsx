import { useState, useEffect } from "react";
import { httpsCallable } from "firebase/functions";
import { functions } from "../firebase";
import { INDICATORS, evaluateStatus, calculateOverallRisk } from "../indicators";
import RiskGauge from "../components/RiskGauge";

// 직접 입력하는 지표들의 기본값 (처음 접속했을 때 보여줄 초기값)
const MANUAL_DEFAULTS = { mcclellan: 0, ismPmi: 50, fearGreed: 50 };

const STATUS_COLOR = {
  safe: "#2e9e44",
  caution: "#e0a800",
  danger: "#d64545",
  unknown: "#aaa",
};
const STATUS_LABEL = { safe: "안전", caution: "주의", danger: "위험", unknown: "-" };

function CrisisPage() {
  const [autoValues, setAutoValues] = useState(null);
  const [manualValues, setManualValues] = useState(MANUAL_DEFAULTS);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [asOf, setAsOf] = useState(null);

  // ─── 오늘 날짜 기준 실제 데이터 가져오기 (FRED) ─────────────
  const fetchData = async () => {
    setLoading(true);
    setError(null);
    try {
      const getMarketIndicators = httpsCallable(functions, "getMarketIndicators");
      const res = await getMarketIndicators();
      setAutoValues(res.data);
      setAsOf(res.data.asOf);
    } catch (e) {
      setError(e.message || "데이터를 가져오지 못했어요.");
    }
    setLoading(false);
  };

  useEffect(() => {
    fetchData();
  }, []);

  const handleManualChange = (key, value) => {
    setManualValues((prev) => ({ ...prev, [key]: Number(value) }));
  };

  // 자동으로 가져온 값 + 직접 입력한 값을 합쳐서 하나로 사용.
  // 단, fearGreed는 CNN 호출이 실패(null)하면 자동값 대신 직접입력값을 씀.
  const values = { ...manualValues, ...(autoValues || {}) };
  if (autoValues && autoValues.fearGreed == null) {
    values.fearGreed = manualValues.fearGreed;
  }
  // fearGreed 자동조회가 실패했는지 여부 (화면에 입력칸을 보여줄지 판단)
  const fearGreedFailed = autoValues != null && autoValues.fearGreed == null;

  // 장단기 금리차 재역전(Un-inversion) 감지 시, 원래 기준과 무관하게 '위험'으로 강제 표시
  const statusOverrides = {};
  if (autoValues?.yieldSpreadUnInverted) {
    statusOverrides.yieldSpread = "danger";
  }

  const overall = autoValues ? calculateOverallRisk(values, statusOverrides) : null;

  return (
    <div>
      <div className="page-header">
        <div>
          <h1>🚨 시장 위기 감지</h1>
          <p className="subtitle">
            거시경제 지표를 종합해서 현재 시장 위험도를 보여줘요.
            {asOf && (
              <> 마지막 업데이트: {new Date(asOf).toLocaleString("ko-KR")}</>
            )}
          </p>
        </div>
        <button className="secondary-btn" onClick={fetchData} disabled={loading}>
          {loading ? "불러오는 중..." : "새로고침"}
        </button>
      </div>

      {error && (
        <div className="card" style={{ borderLeft: "6px solid #d64545" }}>
          <p style={{ color: "#d64545", margin: 0 }}>⚠️ {error}</p>
          <p className="metric-explain" style={{ marginTop: 8 }}>
            FRED API 키가 <code>functions/.env</code>에 제대로 들어있는지,
            <code>firebase deploy --only functions</code>를 실행했는지 확인해보세요.
          </p>
        </div>
      )}

      {loading && !autoValues && <p>오늘자 시장 데이터를 불러오는 중이에요...</p>}

      {overall && (
        <div className="card">
          <RiskGauge score={overall.avg} label={overall.label} />
          <div className="avg-score-display">
            평균 위험 점수: <strong>{overall.avg.toFixed(2)}</strong> / 2.00
          </div>
          <p className="metric-explain" style={{ marginTop: 12 }}>
            각 지표를 안전(0)/주의(1)/위험(2)으로 점수화한 뒤 평균낸 값이에요.
            평균 0.6 미만이면 안전, 1.2 미만이면 주의, 그 이상이면 위험 구간이에요.
            지표 하나만으로 판단하지 말고, 여러 지표가 동시에 악화되는지 함께 보는 게 중요해요.
          </p>
        </div>
      )}

      {/* ─── 지표별 카드 ─── */}
      <div className="indicator-grid">
        {INDICATORS.map((ind) => {
          const value = values[ind.key];
          const status = statusOverrides[ind.key] || evaluateStatus(ind, value);
          const isUnInverted = ind.key === "yieldSpread" && autoValues?.yieldSpreadUnInverted;
          return (
            <div className="indicator-card" key={ind.key}>
              <div className="indicator-top">
                <span className="indicator-label">{ind.label}</span>
                <span
                  className="indicator-badge"
                  style={{ background: STATUS_COLOR[status] }}
                >
                  {STATUS_LABEL[status]}
                </span>
              </div>

              {ind.source === "manual" || (ind.key === "fearGreed" && fearGreedFailed) ? (
                <>
                  <input
                    type="number"
                    className="manual-input"
                    value={manualValues[ind.key]}
                    onChange={(e) => handleManualChange(ind.key, e.target.value)}
                  />
                  <span className="manual-tag">
                    {ind.key === "fearGreed" ? "자동조회 실패 - 직접 입력" : "직접 입력"}
                  </span>
                </>
              ) : (
                <>
                  <div className="indicator-value">
                    {value != null ? `${value}${ind.unit}` : "불러오는 중..."}
                  </div>
                  {autoValues?.dates?.[ind.key] && (
                    <span className="indicator-date">
                      기준: {autoValues.dates[ind.key]}
                    </span>
                  )}
                </>
              )}

              {isUnInverted && (
                <p className="uninversion-warning">
                  ⚠️ 재역전 감지: 최근 6개월 내 역전됐다가 다시 플러스로 전환됐어요.
                  역사적으로 침체 직전 가장 위험한 신호로 꼽혀요.
                </p>
              )}

              <p className="indicator-desc">{ind.description}</p>
            </div>
          );
        })}
      </div>
      {/* ─── 판단 근거 / 가중치 설명 ─── */}
      <div className="card">
        <h2>📐 판단 근거 및 가중치</h2>
        <p className="metric-explain">
          지금은 지표 {INDICATORS.length}개를 <strong>전부 동일한 비중(각 약 {(100 / INDICATORS.length).toFixed(2)}%)</strong>으로 평균내고 있어요.
          특정 지표가 더 중요하다고 보시면 아래 표를 참고해서 나중에 가중치를 다르게 조정할 수도 있어요.
          (값을 못 가져온 지표는 계산에서 자동으로 빠지고, 나머지끼리 다시 균등 배분돼요.)
        </p>
        <table className="screener-table">
          <thead>
            <tr>
              <th>지표</th>
              <th>비중</th>
              <th>위험 방향</th>
              <th>주의 기준</th>
              <th>위험 기준</th>
            </tr>
          </thead>
          <tbody>
            {INDICATORS.map((ind) => (
              <tr key={ind.key}>
                <td>{ind.label}</td>
                <td>1/{INDICATORS.length} (약 {(100 / INDICATORS.length).toFixed(2)}%)</td>
                <td>{ind.direction === "high" ? "높을수록 위험" : "낮을수록 위험"}</td>
                <td>
                  {ind.thresholds.caution}
                  {ind.unit}
                </td>
                <td>
                  {ind.thresholds.danger}
                  {ind.unit}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="metric-explain" style={{ marginTop: 14 }}>
          <strong>계산 방식</strong>: 지표별로 안전=0점, 주의=1점, 위험=2점을 매긴 뒤
          전체 지표 점수를 산술평균해요. 평균이 0.6 미만이면 안전, 0.6~1.2 미만이면 주의,
          1.2 이상이면 위험으로 분류해요. (경기침체를 정확히 예측하는 공식이 아니라,
          여러 거시지표를 한눈에 보기 위한 참고용 도구예요.)
        </p>
      </div>
    </div>
  );
}

export default CrisisPage;
