import { useState } from "react";
import { httpsCallable } from "firebase/functions";
import { functions } from "../firebase";
import EquityCurveChart from "../components/EquityCurveChart";
import TermHelp from "../components/TermHelp";

const STRATEGIES = {
  value: "가치 순위",
  quality: "퀄리티 순위",
  value_quality: "가치 + 퀄리티",
  magic_formula: "Magic Formula",
  value_momentum: "가치 + 모멘텀",
};

const DEFAULT_WEIGHTS = {
  per: 1, pbr: 1, pfcf: 1, roe: 1, roic: 0,
  opMargin: 1, debtRatio: 1, momentum: 1,
};

const METRICS = [
  ["totalReturn", "누적수익률", "%"],
  ["cagr", "CAGR", "%"],
  ["mdd", "MDD", "%"],
  ["sharpe", "샤프", ""],
  ["sortino", "소르티노", ""],
  ["benchmarkReturn", "벤치마크", "%"],
  ["excessReturn", "초과수익률", "%"],
  ["averageTurnover", "평균 회전율", "%"],
];
const PORTFOLIO_METRIC_HELP = {
  sortino: "소르티노 지수: 손실 방향의 변동성만 위험으로 보고 그 위험 대비 수익을 측정합니다. 높을수록 손실 위험 대비 성과가 좋았다는 뜻입니다.",
};

function format(value, suffix = "") {
  return Number.isFinite(Number(value))
    ? `${Number(value).toFixed(2)}${suffix}`
    : "—";
}

function PortfolioBacktestPage() {
  const [form, setForm] = useState({
    universeMode: "kospi200",
    tickers: "005930, 000660, 035420, 051910, 005380",
    startDate: "2022-04-01",
    endDate: "2025-12-31",
    splitDate: "2023-12-31",
    strategy: "value_quality",
    topN: 2,
    rebalanceFrequency: "quarterly",
    initialCapital: 10000000,
    commissionPct: 0.015,
    slippagePct: 0.1,
    factorWeights: DEFAULT_WEIGHTS,
  });
  const [result, setResult] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [activeTable, setActiveTable] = useState("rebalances");
  const setField = (key, value) =>
    setForm((previous) => ({ ...previous, [key]: value }));

  const run = async () => {
    setLoading(true);
    setError("");
    setResult(null);
    try {
      const callable = httpsCallable(functions, "analyzePortfolioRobustness", {
        timeout: 300000,
      });
      const topN = Number(form.topN);
      const response = await callable({
        ...form,
        market: "kr",
        tickers: form.universeMode === "kospi200"
          ? []
          : form.tickers.split(/[\s,]+/).map((value) => value.trim()).filter(Boolean),
        topN,
        initialCapital: Number(form.initialCapital),
        commissionPct: Number(form.commissionPct),
        slippagePct: Number(form.slippagePct),
        topNs: [Math.max(2, topN - 1), topN, topN + 1],
        frequencies: ["monthly", "quarterly", "annual"],
        costMultipliers: [0.5, 1, 2],
      });
      setResult(response.data);
    } catch (runError) {
      setError(
        runError?.message
          ?.replace(/^Firebase: /, "")
          .replace(/\(functions\/[^)]+\)\.?$/, "") ||
          "포트폴리오 분석에 실패했습니다."
      );
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="backtest-page portfolio-research-page">
      <header className="backtest-hero">
        <div>
          <span className="eyebrow">POINT-IN-TIME PORTFOLIO LAB</span>
          <h1>가치·퀄리티 포트폴리오 연구</h1>
          <p>공시 접수일 이후에만 재무정보를 사용하고 여러 종목을 순위화합니다.</p>
        </div>
        <div className="data-trust-badge">
          <strong>DART 접수일 + KIS 수정주가</strong>
          <span>리밸런싱 · 회전율 비용 · OOS 검증</span>
        </div>
      </header>

      <section className="portfolio-config analysis-card">
        <div className="section-title">
          <div><span>01</span><h2>유니버스와 전략</h2></div>
          <span className="availability-tag live">시점 데이터 전용</span>
        </div>
        <div className="portfolio-form-grid">
          <label>백테스트 유니버스
            <select value={form.universeMode} onChange={(event) => setField("universeMode", event.target.value)}>
              <option value="kospi200">날짜별 KOSPI200 구성종목 (권장)</option>
              <option value="manual">직접 종목 입력</option>
            </select>
          </label>
          <label className="ticker-universe-field">
            종목코드 유니버스
            <textarea disabled={form.universeMode === "kospi200"} value={form.tickers} onChange={(event) => setField("tickers", event.target.value)} />
            {form.universeMode === "kospi200" && <small>리밸런싱 날짜마다 당시 KOSPI200 구성종목을 자동 적용합니다.</small>}
            <small>현재 백필된 종목코드를 쉼표로 구분합니다.</small>
          </label>
          <label>전략
            <select value={form.strategy} onChange={(event) => setField("strategy", event.target.value)}>
              {Object.entries(STRATEGIES).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
            </select>
          </label>
          <label>편입 종목 수
            <input type="number" min="2" max="30" value={form.topN} onChange={(event) => setField("topN", event.target.value)} />
          </label>
          <label>리밸런싱
            <select value={form.rebalanceFrequency} onChange={(event) => setField("rebalanceFrequency", event.target.value)}>
              <option value="monthly">매월</option><option value="quarterly">분기</option><option value="annual">연간</option>
            </select>
          </label>
          <label>시작일<input type="date" value={form.startDate} onChange={(event) => setField("startDate", event.target.value)} /></label>
          <label><TermHelp term="검증 분할일" description="백테스트 기간을 전략을 살펴본 인샘플과, 처음 보는 데이터처럼 검증하는 아웃오브샘플로 나누는 기준 날짜입니다. 주식분할 날짜가 아닙니다." /><input type="date" value={form.splitDate} onChange={(event) => setField("splitDate", event.target.value)} /></label>
          <label>종료일<input type="date" value={form.endDate} onChange={(event) => setField("endDate", event.target.value)} /></label>
          <label>초기자금<input type="number" value={form.initialCapital} onChange={(event) => setField("initialCapital", event.target.value)} /></label>
          <label>거래비용 (%)<input type="number" step="0.001" value={form.commissionPct} onChange={(event) => setField("commissionPct", event.target.value)} /></label>
          <label><TermHelp term="슬리피지" description="주문을 예상한 가격과 실제 체결 가격의 차이입니다. 현실적인 백테스트를 위해 거래비용과 별도로 차감합니다." /> (%)<input type="number" step="0.01" value={form.slippagePct} onChange={(event) => setField("slippagePct", event.target.value)} /></label>
        </div>

        <div className="factor-weight-grid">
          {Object.entries(form.factorWeights).map(([key, value]) => (
            <label key={key}>{key}
              <input
                type="number" min="0" step="0.25" value={value}
                onChange={(event) =>
                  setForm((previous) => ({
                    ...previous,
                    factorWeights: { ...previous.factorWeights, [key]: Number(event.target.value) },
                  }))
                }
              />
            </label>
          ))}
        </div>
        <button className="run-backtest-button" type="button" onClick={run} disabled={loading}>
          {loading ? "시점 스냅샷과 민감도를 분석 중…" : "포트폴리오 강건성 분석 실행"}
        </button>
        {loading && <div className="backtest-progress"><span /><p>기본 전략과 민감도 조합을 계산합니다.</p></div>}
        {error && <div className="backtest-error">{error}</div>}
      </section>

      {result && (
        <>
          <div className="result-heading">
            <div>
              <span>ANALYSIS #{result.analysisId}</span>
              <h2>{STRATEGIES[result.config.strategy]}</h2>
              <p>{result.config.startDate} — {result.config.endDate} · {result.config.tickers.length}개 유니버스</p>
            </div>
          </div>
          <div className="metric-board">
            {METRICS.map(([key, label, suffix]) => (
              <div className={`metric-card ${result.full.metrics[key] < 0 ? "negative" : ""}`} key={key}>
                <span>{PORTFOLIO_METRIC_HELP[key]
                  ? <TermHelp term={label} description={PORTFOLIO_METRIC_HELP[key]} />
                  : label}</span><strong>{format(result.full.metrics[key], suffix)}</strong>
              </div>
            ))}
          </div>
          <section className="analysis-card">
            <div className="analysis-card-head"><div><h3>전체 기간 자산곡선</h3><p>순위 포트폴리오와 KOSPI200 ETF 비교</p></div></div>
            <EquityCurveChart data={result.full.equityCurve} />
          </section>
          <section className="sample-comparison">
            <article><span>IN-SAMPLE</span><b>{result.inSample.period.startDate} — {result.inSample.period.endDate}</b><strong>{format(result.inSample.metrics.cagr, "%")} CAGR</strong><small>샤프 {format(result.inSample.metrics.sharpe)}</small></article>
            <article><span>OUT-OF-SAMPLE</span><b>{result.outOfSample.period.startDate} — {result.outOfSample.period.endDate}</b><strong>{format(result.outOfSample.metrics.cagr, "%")} CAGR</strong><small>샤프 {format(result.outOfSample.metrics.sharpe)}</small></article>
            <article><span>SENSITIVITY</span><b>CAGR 범위</b><strong>{format(result.sensitivity.cagrRange?.spread, "%p")}</strong><small>{result.sensitivity.scenarios.length}개 조합</small></article>
          </section>
          {result.warnings.length > 0 && <div className="bias-warning"><strong>과최적화 경고</strong>{result.warnings.map((warning) => <p key={warning}>• {warning}</p>)}</div>}
          <section className="analysis-card">
            <div className="analysis-card-head">
              <h3>구성 및 민감도 상세</h3>
              <div className="mini-tabs">
                <button className={activeTable === "rebalances" ? "active" : ""} onClick={() => setActiveTable("rebalances")}>리밸런싱</button>
                <button className={activeTable === "sensitivity" ? "active" : ""} onClick={() => setActiveTable("sensitivity")}>민감도</button>
                <button className={activeTable === "strategies" ? "active" : ""} onClick={() => setActiveTable("strategies")}>전략 비교</button>
                <button className={activeTable === "starts" ? "active" : ""} onClick={() => setActiveTable("starts")}>시작일 비교</button>
              </div>
            </div>
            <div className="backtest-table-wrap portfolio-detail-table">
              {activeTable === "rebalances" ? (
                <table><thead><tr><th>실행일</th><th>신호일</th><th>편입 종목</th><th>점수</th><th>회전율</th></tr></thead>
                  <tbody>{result.full.rebalances.map((row) => <tr key={row.date}><td>{row.date}</td><td>{row.signalDate}</td><td>{row.selected.map((stock) => stock.name).join(", ")}</td><td>{row.selected.map((stock) => format(stock.score)).join(" / ")}</td><td>{format(row.turnoverPct, "%")}</td></tr>)}</tbody>
                </table>
              ) : activeTable === "sensitivity" ? (
                <table><thead><tr><th>종목 수</th><th>주기</th><th>비용 배수</th><th>CAGR</th><th>MDD</th><th>샤프</th></tr></thead>
                  <tbody>{result.sensitivity.scenarios.map((row, index) => <tr key={`${row.topN}-${row.rebalanceFrequency}-${row.costMultiplier}-${index}`}><td>{row.topN}</td><td>{row.rebalanceFrequency}</td><td>{row.costMultiplier}×</td><td>{row.error || format(row.cagr, "%")}</td><td>{format(row.mdd, "%")}</td><td>{format(row.sharpe)}</td></tr>)}</tbody>
                </table>
              ) : activeTable === "strategies" ? (
                <table><thead><tr><th>전략</th><th>CAGR</th><th>MDD</th><th>샤프</th><th>초과수익률</th></tr></thead>
                  <tbody>{result.strategyComparison.map((row) => <tr key={row.strategy}><td>{STRATEGIES[row.strategy] || row.strategy}</td><td>{row.error || format(row.cagr, "%")}</td><td>{format(row.mdd, "%")}</td><td>{format(row.sharpe)}</td><td>{format(row.excessReturn, "%")}</td></tr>)}</tbody>
                </table>
              ) : (
                <table><thead><tr><th>시작일</th><th>CAGR</th><th>MDD</th><th>샤프</th><th>초과수익률</th></tr></thead>
                  <tbody>{result.multipleStartAnalysis.map((row) => <tr key={row.startDate}><td>{row.startDate}</td><td>{row.error || format(row.cagr, "%")}</td><td>{format(row.mdd, "%")}</td><td>{format(row.sharpe)}</td><td>{format(row.excessReturn, "%")}</td></tr>)}</tbody>
                </table>
              )}
            </div>
          </section>
          <div className="bias-warning"><strong>데이터 해석</strong><p>• DART 접수일 이전에는 해당 사업보고서 재무값을 사용하지 않습니다.</p><p>• 2026-07-28 이전의 완전한 상장폐지 유니버스는 아직 복원되지 않았습니다.</p></div>
        </>
      )}
    </div>
  );
}

export default PortfolioBacktestPage;
