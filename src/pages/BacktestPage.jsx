import { useMemo, useState } from "react";
import { httpsCallable } from "firebase/functions";
import { functions } from "../firebase";
import { BENCHMARKS, STRATEGIES } from "../strategies";
import EquityCurveChart from "../components/EquityCurveChart";
import TermHelp from "../components/TermHelp";

const DEFAULT_FORM = {
  market: "kr",
  ticker: "005930",
  startDate: "2021-01-01",
  endDate: "2025-12-31",
  initialCapital: 10000000,
  strategy: "defensive_trend",
  benchmark: "069500",
  commissionPct: 0.015,
  slippagePct: 0.1,
  params: { trendDays: 200, momentumDays: 252 },
};

const METRICS = [
  ["totalReturn", "누적수익률", "%"],
  ["cagr", "CAGR", "%"],
  ["mdd", "최대낙폭", "%"],
  ["sharpe", "샤프지수", ""],
  ["sortino", "소르티노", ""],
  ["calmar", "칼마", ""],
  ["volatility", "연 변동성", "%"],
  ["winRate", "월간 승률", "%"],
  ["excessReturn", "초과수익률", "%"],
  ["alpha", "연환산 알파", "%"],
  ["beta", "베타", ""],
  ["tradeCount", "거래 횟수", "회"],
];
const METRIC_HELP = {
  sortino: "소르티노 지수: 전체 변동이 아니라 손실 방향의 변동성만 위험으로 보고, 그 위험 대비 수익을 측정합니다. 높을수록 좋지만 짧은 기간은 과신하면 안 됩니다.",
  calmar: "칼마 지수: 연환산 수익률을 최대낙폭(MDD)의 절댓값으로 나눈 값입니다. 큰 손실을 감수해 얻은 수익인지 비교합니다.",
  winRate: "월간 승률: 전체 월 가운데 수익률이 0%보다 높았던 달의 비율입니다. 거래 한 번의 승률이 아닙니다.",
  alpha: "알파: 벤치마크의 움직임과 베타를 감안하고도 남은 연환산 초과성과의 추정치입니다. 양수라고 미래에도 계속된다는 뜻은 아닙니다.",
  beta: "베타: 벤치마크가 1% 움직일 때 전략이 평균적으로 얼마나 함께 움직였는지 나타냅니다. 1보다 크면 시장보다 민감했다는 뜻입니다.",
};

const currency = new Intl.NumberFormat("ko-KR", {
  style: "currency",
  currency: "KRW",
  maximumFractionDigits: 0,
});

function number(value, suffix = "") {
  if (value == null || !Number.isFinite(Number(value))) return "—";
  return `${Number(value).toFixed(suffix === "회" ? 0 : 2)}${suffix}`;
}

function errorMessage(error) {
  return (
    error?.message
      ?.replace(/^Firebase: /, "")
      .replace(/\(functions\/[^)]+\)\.?$/, "")
      .trim() || "백테스트 실행 중 오류가 발생했습니다."
  );
}

function BacktestPage() {
  const [form, setForm] = useState(DEFAULT_FORM);
  const [result, setResult] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [chartMode, setChartMode] = useState("return");
  const [tableMode, setTableMode] = useState("yearly");
  const [savedRuns, setSavedRuns] = useState(() => {
    try {
      return JSON.parse(localStorage.getItem("quantBacktestRuns") || "[]");
    } catch {
      return [];
    }
  });

  const strategy = STRATEGIES[form.strategy];
  const availableStrategies = useMemo(
    () => Object.entries(STRATEGIES).filter(([, item]) => item.available),
    []
  );
  const pendingStrategies = useMemo(
    () => Object.entries(STRATEGIES).filter(([, item]) => !item.available),
    []
  );

  const setField = (key, value) => {
    setForm((previous) => ({ ...previous, [key]: value }));
  };

  const selectStrategy = (key) => {
    const selected = STRATEGIES[key];
    const params = Object.fromEntries(
      selected.params.map((param) => [param.key, param.default])
    );
    setForm((previous) => ({ ...previous, strategy: key, params }));
    setResult(null);
    setError("");
  };

  const saveRun = (nextResult) => {
    const saved = [
      {
        resultId: nextResult.resultId,
        savedAt: new Date().toISOString(),
        config: nextResult.config,
        metrics: nextResult.metrics,
      },
      ...savedRuns.filter((item) => item.resultId !== nextResult.resultId),
    ].slice(0, 8);
    setSavedRuns(saved);
    localStorage.setItem("quantBacktestRuns", JSON.stringify(saved));
  };

  const run = async () => {
    setLoading(true);
    setError("");
    setResult(null);
    try {
      const callable = httpsCallable(functions, "runBacktest", {
        timeout: 300000,
      });
      const response = await callable({
        ...form,
        initialCapital: Number(form.initialCapital),
        commissionPct: Number(form.commissionPct),
        slippagePct: Number(form.slippagePct),
      });
      setResult(response.data);
      saveRun(response.data);
    } catch (runError) {
      setError(errorMessage(runError));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="backtest-page">
      <header className="backtest-hero">
        <div>
          <span className="eyebrow">REAL-DATA RESEARCH LAB</span>
          <h1>결정론적 백테스트</h1>
          <p>동일한 조건은 동일한 결과를 냅니다. 임시·랜덤 숫자는 사용하지 않습니다.</p>
        </div>
        <div className="data-trust-badge">
          <strong>KIS 수정주가</strong>
          <span>전일 신호 · 거래비용 반영</span>
        </div>
      </header>

      <section className="backtest-layout">
        <aside className="backtest-settings">
          <div className="section-title">
            <div>
              <span>01</span>
              <h2>실험 설정</h2>
            </div>
            <span className="availability-tag live">한국 가격전략 사용 가능</span>
          </div>

          <div className="market-choice">
            <button type="button" className="active" onClick={() => setField("market", "kr")}>
              한국
              <small>실제 실행 가능</small>
            </button>
            <button
              type="button"
              disabled
              title="미국 과거가격 공급원 연결 필요"
            >
              미국
              <small>데이터 준비 중</small>
            </button>
          </div>

          <div className="backtest-form-grid">
            <label>
              종목코드
              <input
                value={form.ticker}
                maxLength={6}
                onChange={(event) => setField("ticker", event.target.value.replace(/\D/g, ""))}
              />
            </label>
            <label>
              벤치마크
              <select value={form.benchmark} disabled>
                {Object.entries(BENCHMARKS).map(([key, item]) => (
                  <option key={key} value={item.ticker}>{item.label}</option>
                ))}
              </select>
            </label>
            <label>
              시작일
              <input type="date" value={form.startDate} onChange={(event) => setField("startDate", event.target.value)} />
            </label>
            <label>
              종료일
              <input type="date" value={form.endDate} onChange={(event) => setField("endDate", event.target.value)} />
            </label>
            <label>
              초기자금
              <input type="number" min="100000" step="100000" value={form.initialCapital} onChange={(event) => setField("initialCapital", event.target.value)} />
            </label>
            <label>
              리밸런싱
              <select disabled><option>신호 변경 시</option></select>
            </label>
            <label>
              거래비용 (%)
              <input type="number" min="0" step="0.001" value={form.commissionPct} onChange={(event) => setField("commissionPct", event.target.value)} />
            </label>
            <label>
              <TermHelp term="슬리피지" description="주문을 생각한 가격과 실제 체결 가격의 차이입니다. 거래량이 적거나 시장이 빠르게 움직일수록 커질 수 있어 백테스트에서 비용으로 차감합니다." /> (%)
              <input type="number" min="0" step="0.01" value={form.slippagePct} onChange={(event) => setField("slippagePct", event.target.value)} />
            </label>
          </div>

          <div className="strategy-picker">
            <label>전략</label>
            <select value={form.strategy} onChange={(event) => selectStrategy(event.target.value)}>
              {availableStrategies.map(([key, item]) => (
                <option key={key} value={key}>{item.label}</option>
              ))}
            </select>
            <p>{strategy.description}</p>
          </div>

          {strategy.params.length > 0 && (
            <div className="strategy-params">
              {strategy.params.map((param) => (
                <label key={param.key}>
                  {param.label}
                  <input
                    type="number"
                    min={param.min}
                    max={param.max}
                    value={form.params[param.key] ?? param.default}
                    onChange={(event) =>
                      setForm((previous) => ({
                        ...previous,
                        params: { ...previous.params, [param.key]: Number(event.target.value) },
                      }))
                    }
                  />
                </label>
              ))}
            </div>
          )}

          <button className="run-backtest-button" type="button" onClick={run} disabled={loading}>
            {loading ? "실제 가격을 불러와 계산 중…" : "백테스트 실행"}
          </button>
          {loading && (
            <div className="backtest-progress">
              <span />
              <p>기간별 가격을 안전하게 나눠 조회합니다. 기간에 따라 수십 초 걸릴 수 있습니다.</p>
            </div>
          )}
          {error && <div className="backtest-error">{error}</div>}
        </aside>

        <main className="backtest-workspace">
          {!result && !loading && (
            <div className="backtest-empty">
              <strong>검증 가능한 범위부터 시작하세요</strong>
              <p>종목과 기간, 가격 기반 전략을 선택하면 실제 수정주가로 계산합니다.</p>
              <div className="trust-grid">
                <div><span>✓</span><b>미래정보 방지</b><small>전일 신호를 다음 거래일부터 반영</small></div>
                <div><span>✓</span><b>비용 반영</b><small>매매 회전율에 비용·슬리피지 차감</small></div>
                <div><span>✓</span><b>재현 가능</b><small>조건 해시로 결과 ID 생성</small></div>
                <div><span>!</span><b>생존편향 표시</b><small>현재 유니버스 한계를 숨기지 않음</small></div>
              </div>
            </div>
          )}

          {result && (
            <>
              <div className="result-heading">
                <div>
                  <span>RESULT #{result.resultId}</span>
                  <h2>{STRATEGIES[result.config.strategy]?.label}</h2>
                  <p>{result.config.ticker} · {result.data.priceStart} — {result.data.priceEnd} · {result.data.tradingDays.toLocaleString()} 거래일</p>
                </div>
                <button type="button" onClick={() => saveRun(result)}>설정 저장됨</button>
              </div>

              <div className="metric-board">
                {METRICS.map(([key, label, suffix]) => (
                  <div className={`metric-card ${Number(result.metrics[key]) < 0 ? "negative" : ""}`} key={key}>
                    <span>{METRIC_HELP[key]
                      ? <TermHelp term={label} description={METRIC_HELP[key]} />
                      : label}</span>
                    <strong>{number(result.metrics[key], suffix)}</strong>
                  </div>
                ))}
              </div>

              <section className="analysis-card">
                <div className="analysis-card-head">
                  <div>
                    <h3>{chartMode === "return" ? "자산곡선" : "낙폭 분석"}</h3>
                    <p>비용 차감 전후와 벤치마크를 같은 기준으로 비교합니다.</p>
                  </div>
                  <div className="mini-tabs">
                    <button className={chartMode === "return" ? "active" : ""} onClick={() => setChartMode("return")}>수익률</button>
                    <button className={chartMode === "drawdown" ? "active" : ""} onClick={() => setChartMode("drawdown")}>낙폭</button>
                  </div>
                </div>
                <EquityCurveChart data={result.equityCurve} mode={chartMode} />
                <div className="cost-summary">
                  <span>비용 차감 전 {number(result.metrics.grossTotalReturn, "%")}</span>
                  <span>비용 차감 후 {number(result.metrics.totalReturn, "%")}</span>
                  <span>추정 총비용 {currency.format(result.metrics.totalCosts)}</span>
                </div>
              </section>

              <section className="analysis-card">
                <div className="analysis-card-head">
                  <h3>기간별 성과와 거래</h3>
                  <div className="mini-tabs">
                    <button className={tableMode === "yearly" ? "active" : ""} onClick={() => setTableMode("yearly")}>연도별</button>
                    <button className={tableMode === "monthly" ? "active" : ""} onClick={() => setTableMode("monthly")}>월별</button>
                    <button className={tableMode === "trades" ? "active" : ""} onClick={() => setTableMode("trades")}>거래내역</button>
                  </div>
                </div>
                <div className="backtest-table-wrap">
                  {tableMode === "trades" ? (
                    <table>
                      <thead><tr><th>날짜</th><th>구분</th><th>가격</th><th>회전율</th><th>추정 비용</th></tr></thead>
                      <tbody>{result.trades.map((trade) => (
                        <tr key={`${trade.date}-${trade.action}`}>
                          <td>{trade.date}</td><td><b>{trade.action}</b></td>
                          <td>{currency.format(trade.price)}</td><td>{number(trade.turnoverPct, "%")}</td>
                          <td>{currency.format(trade.cost)}</td>
                        </tr>
                      ))}</tbody>
                    </table>
                  ) : (
                    <table>
                      <thead><tr><th>{tableMode === "yearly" ? "연도" : "월"}</th><th>수익률</th></tr></thead>
                      <tbody>{result[tableMode === "yearly" ? "yearlyReturns" : "monthlyReturns"].map((row) => (
                        <tr key={row.period}><td>{row.period}</td><td className={row.return >= 0 ? "positive-cell" : "negative-cell"}>{number(row.return, "%")}</td></tr>
                      ))}</tbody>
                    </table>
                  )}
                </div>
              </section>

              <div className="bias-warning">
                <strong>해석 전 확인</strong>
                {result.warnings.map((warning) => <p key={warning}>• {warning}</p>)}
              </div>
            </>
          )}
        </main>
      </section>

      <section className="strategy-roadmap">
        <div className="section-title">
          <div><span>02</span><h2>가치·퀀트 전략 로드맵</h2></div>
          <p>가짜 과거 재무값 대신 필요한 데이터가 준비될 때 활성화합니다.</p>
        </div>
        <div className="pending-strategy-grid">
          {pendingStrategies.map(([key, item]) => (
            <article key={key}>
              <span>{item.category}</span>
              <h3>{item.label}</h3>
              <p>{item.description}</p>
              <small>{item.unavailableReason}</small>
            </article>
          ))}
        </div>
      </section>

      {savedRuns.length > 0 && (
        <section className="saved-runs">
          <div className="section-title"><div><span>03</span><h2>최근 실험</h2></div></div>
          <div className="saved-run-list">
            {savedRuns.map((item) => (
              <button
                type="button"
                key={item.resultId}
                onClick={() => {
                  setForm({ ...DEFAULT_FORM, ...item.config });
                  setResult(null);
                  window.scrollTo({ top: 0, behavior: "smooth" });
                }}
              >
                <b>#{item.resultId}</b>
                <span>{STRATEGIES[item.config.strategy]?.label} · {item.config.ticker}</span>
                <strong>{number(item.metrics.totalReturn, "%")}</strong>
              </button>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

export default BacktestPage;
