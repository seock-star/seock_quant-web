import { useState } from "react";
import { STRATEGIES, BENCHMARKS } from "../strategies";
import EquityCurveChart from "../components/EquityCurveChart";

// ─── 더미 수익률 곡선 생성 함수 ─────────────────────────────
// 나중에 이 함수를 실제 Cloud Functions 결과로 교체할 예정.
// 지금은 랜덤 걸음(random walk)으로 그럴듯한 곡선 모양만 만듦.
function generateDummyEquityCurve(startDate, endDate) {
  const points = [];
  const start = new Date(startDate);
  const end = new Date(endDate);
  const totalMonths =
    (end.getFullYear() - start.getFullYear()) * 12 +
    (end.getMonth() - start.getMonth());

  let strategyValue = 0;
  let benchmarkValue = 0;

  for (let i = 0; i <= totalMonths; i++) {
    const d = new Date(start.getFullYear(), start.getMonth() + i, 1);
    strategyValue += Math.random() * 6 - 2; // 전략은 변동성 좀 더 크게
    benchmarkValue += Math.random() * 4 - 1.5; // 벤치마크는 완만하게
    points.push({
      date: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`,
      strategy: Number(strategyValue.toFixed(2)),
      benchmark: Number(benchmarkValue.toFixed(2)),
    });
  }
  return points;
}

function BacktestPage() {
  const [strategyKey, setStrategyKey] = useState("ma_cross");
  const [benchmarkKey, setBenchmarkKey] = useState("kospi");
  const [ticker, setTicker] = useState("AAPL");
  const [startDate, setStartDate] = useState("2020-01-01");
  const [endDate, setEndDate] = useState("2024-01-01");
  const [paramValues, setParamValues] = useState(
    Object.fromEntries(
      STRATEGIES.ma_cross.params.map((p) => [p.key, p.default])
    )
  );
  const [result, setResult] = useState(null);
  const [chartData, setChartData] = useState(null);
  const [loading, setLoading] = useState(false);

  const currentStrategy = STRATEGIES[strategyKey];
  const currentBenchmark = BENCHMARKS[benchmarkKey];

  const handleStrategyChange = (e) => {
    const newKey = e.target.value;
    setStrategyKey(newKey);
    setParamValues(
      Object.fromEntries(
        STRATEGIES[newKey].params.map((p) => [p.key, p.default])
      )
    );
    setResult(null);
    setChartData(null);
  };

  const handleParamChange = (key, value) => {
    setParamValues((prev) => ({ ...prev, [key]: Number(value) }));
  };

  const handleRunBacktest = async () => {
    setLoading(true);
    setResult(null);
    setChartData(null);

    // TODO: 여기를 나중에 실제 Cloud Functions 호출로 교체
    // const runBacktest = httpsCallable(functions, "runBacktest");
    // const res = await runBacktest({ ticker, startDate, endDate, strategy: strategyKey, params: paramValues, benchmark: benchmarkKey });

    await new Promise((r) => setTimeout(r, 800));

    setResult({
      totalReturn: (Math.random() * 60 - 10).toFixed(2),
      mdd: (Math.random() * 20 + 5).toFixed(2),
      winRate: (Math.random() * 40 + 40).toFixed(1),
      tradeCount: Math.floor(Math.random() * 20 + 5),
    });
    setChartData(generateDummyEquityCurve(startDate, endDate));
    setLoading(false);
  };

  return (
    <div className="app-container">
      <h1>📊 퀀트 전략 백테스트</h1>
      <p className="subtitle">
        전략을 선택하고 조건을 입력한 뒤 백테스트를 실행해보세요.
        (지금은 임시로 랜덤 숫자가 나와요 — 다음 단계에서 실제 계산으로 교체할 거예요)
      </p>

      <div className="card">
        <label className="field-label">전략 선택</label>
        <select value={strategyKey} onChange={handleStrategyChange}>
          {Object.entries(STRATEGIES).map(([key, s]) => (
            <option key={key} value={key}>
              {s.label}
            </option>
          ))}
        </select>
        <p className="strategy-desc">{currentStrategy.description}</p>

        <div className="row">
          <div className="field">
            <label className="field-label">종목 티커</label>
            <input
              type="text"
              value={ticker}
              onChange={(e) => setTicker(e.target.value)}
              placeholder="예: AAPL, 005930"
            />
          </div>
          <div className="field">
            <label className="field-label">시작일</label>
            <input
              type="date"
              value={startDate}
              onChange={(e) => setStartDate(e.target.value)}
            />
          </div>
          <div className="field">
            <label className="field-label">종료일</label>
            <input
              type="date"
              value={endDate}
              onChange={(e) => setEndDate(e.target.value)}
            />
          </div>
        </div>

        <div className="row">
          {currentStrategy.params.map((p) => (
            <div className="field" key={p.key}>
              <label className="field-label">{p.label}</label>
              <input
                type="number"
                value={paramValues[p.key] ?? p.default}
                onChange={(e) => handleParamChange(p.key, e.target.value)}
              />
            </div>
          ))}
        </div>

        {/* ─── 벤치마크 선택 ─── */}
        <label className="field-label">비교 벤치마크</label>
        <select
          value={benchmarkKey}
          onChange={(e) => setBenchmarkKey(e.target.value)}
        >
          {Object.entries(BENCHMARKS).map(([key, b]) => (
            <option key={key} value={key}>
              {b.label}
            </option>
          ))}
        </select>

        <button onClick={handleRunBacktest} disabled={loading}>
          {loading ? "계산 중..." : "백테스트 실행"}
        </button>
      </div>

      {result && (
        <div className="card result-card">
          <h2>결과</h2>
          <div className="result-grid">
            <div className="result-item">
              <span className="result-label">총 수익률</span>
              <span
                className={`result-value ${
                  result.totalReturn >= 0 ? "positive" : "negative"
                }`}
              >
                {result.totalReturn}%
              </span>
            </div>
            <div className="result-item">
              <span className="result-label">최대 낙폭 (MDD)</span>
              <span className="result-value negative">-{result.mdd}%</span>
            </div>
            <div className="result-item">
              <span className="result-label">승률</span>
              <span className="result-value">{result.winRate}%</span>
            </div>
            <div className="result-item">
              <span className="result-label">매매 횟수</span>
              <span className="result-value">{result.tradeCount}회</span>
            </div>
          </div>
        </div>
      )}

      {chartData && (
        <div className="card">
          <h2>누적 수익률 곡선</h2>
          <EquityCurveChart
            data={chartData}
            benchmarkLabel={
              benchmarkKey !== "none" ? currentBenchmark.label : null
            }
          />
        </div>
      )}
    </div>
  );
}

export default BacktestPage;
