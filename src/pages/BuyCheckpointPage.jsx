import { useState, useEffect } from "react";
import { doc, getDoc } from "firebase/firestore";
import { httpsCallable } from "firebase/functions";
import { db, functions } from "../firebase";
import { INDICATORS, evaluateStatus, calculateOverallRisk } from "../indicators";

// ─── 신호등 색상/라벨 ────────────────────────────────────────
const LIGHT_COLOR = { pass: "#2e9e44", warn: "#e0a800", fail: "#d64545", na: "#999" };
const LIGHT_LABEL = { pass: "통과", warn: "주의", fail: "미달", na: "데이터 없음" };

// ─── 2단계: 펀더멘탈 체크리스트 정의 ────────────────────────
// check: (stock) => 'pass' | 'fail' | 'na'
const FUNDAMENTAL_CHECKS = [
  {
    label: "매출총이익률(GPM) 35% 이상",
    detail: (s) => (s.gpm != null ? `현재 ${s.gpm}%` : "데이터 없음"),
    check: (s) => (s.gpm == null ? "na" : s.gpm >= 35 ? "pass" : "fail"),
    note: "5년 추세 유지 여부는 과거 데이터 이력이 쌓이면 추가 지원 예정",
  },
  {
    label: "영업이익률 8% 이상",
    detail: (s) => (s.opMargin != null ? `현재 ${s.opMargin}%` : "데이터 없음"),
    check: (s) => (s.opMargin == null ? "na" : s.opMargin >= 8 ? "pass" : "fail"),
  },
  {
    label: "순이익률 7% 이상",
    detail: (s) => (s.niMargin != null ? `현재 ${s.niMargin}%` : "데이터 없음 (한국 종목은 아직 미수집)"),
    check: (s) => (s.niMargin == null ? "na" : s.niMargin >= 7 ? "pass" : "fail"),
  },
  {
    label: "부채비율 100% 미만 (제조업 200% 미만)",
    detail: (s) => (s.debtRatio != null ? `현재 ${(s.debtRatio * 100).toFixed(0)}%` : "데이터 없음 (한국 종목은 아직 미수집)"),
    check: (s) => (s.debtRatio == null ? "na" : s.debtRatio < 1.0 ? "pass" : s.debtRatio < 2.0 ? "warn" : "fail"),
  },
  {
    label: "당좌비율 120~160%",
    detail: () => "데이터 없음 (아직 미수집 - 다음 단계에서 추가 예정)",
    check: () => "na",
  },
  {
    label: "PEG 1 이하",
    detail: () => "데이터 없음 (아직 미수집 - 다음 단계에서 추가 예정)",
    check: () => "na",
  },
  {
    label: "ROE 15% 이상",
    detail: (s) => (s.roe != null ? `현재 ${s.roe}%` : "데이터 없음 (한국 종목은 아직 미수집)"),
    check: (s) => (s.roe == null ? "na" : s.roe >= 15 ? "pass" : "fail"),
  },
  {
    label: "ROIC (투하자본이익률)",
    detail: () => "데이터 없음 (아직 미수집 - 다음 단계에서 추가 예정)",
    check: () => "na",
  },
  {
    label: "PER (참고용 - 업종/S&P 평균 비교는 추후 지원)",
    detail: (s) => (s.per != null ? `현재 ${s.per}` : "데이터 없음"),
    check: () => "na", // 비교 기준이 없어서 아직 pass/fail 판정은 안 함
  },
];

// ─── 3단계: 기술적 타이밍 체크리스트 정의 ───────────────────
const TECHNICAL_CHECKS = [
  {
    label: "OBV 상승세 (자금 유입)",
    detail: (s) => (s.obvTrend ? `현재: ${s.obvTrend}` : "데이터 없음"),
    check: (s) => (!s.obvTrend ? "na" : s.obvTrend === "상승" ? "pass" : s.obvTrend === "횡보" ? "warn" : "fail"),
  },
  {
    label: "CMF 0 이상 (21일 자금흐름)",
    detail: (s) => (s.cmf != null ? `현재 ${s.cmf}` : "데이터 없음"),
    check: (s) => (s.cmf == null ? "na" : s.cmf >= 0 ? "pass" : "fail"),
  },
  {
    label: "VA 오실레이터 0선 위",
    detail: () => "데이터 없음 (아직 미수집 - 다음 단계에서 추가 예정)",
    check: () => "na",
  },
  {
    label: "볼린저밴드 위치 (하단 근처 = 저점 매수 기회)",
    detail: (s) =>
      s.bbPercentB != null
        ? `현재 %B ${s.bbPercentB} (0=하단, 1=상단)`
        : "데이터 없음",
    check: (s) => {
      if (s.bbPercentB == null) return "na";
      if (s.bbPercentB <= 0.2) return "pass"; // 하단 근처 - 저가 매수 기회 구간
      if (s.bbPercentB >= 0.9) return "warn"; // 상단 근처 - 과열 가능성
      return "warn"; // 중간 구간은 판단 보류
    },
  },
  {
    label: "ADX 20 이상 (추세 강도)",
    detail: (s) => (s.adx != null ? `현재 ${s.adx}` : "데이터 없음"),
    check: (s) => (s.adx == null ? "na" : s.adx >= 20 ? "pass" : "warn"),
  },
  {
    label: "CCI 극단 구간 (-100 이하 침체 / +100 이상 강세)",
    detail: (s) => (s.cci != null ? `현재 ${s.cci}` : "데이터 없음"),
    check: (s) => {
      if (s.cci == null) return "na";
      if (s.cci <= -100) return "warn"; // 침체 - 반등 여부는 추가 확인 필요
      if (s.cci >= 100) return "pass"; // 강한 랠리
      return "warn"; // 중립 구간
    },
  },
  {
    label: "피보나치 되돌림 0.5 / 전고점 지지선",
    detail: () => "데이터 없음 (분봉 데이터 필요 - 다음 단계에서 추가 예정)",
    check: () => "na",
  },
];

function runChecks(checks, stock) {
  return checks.map((c) => ({
    label: c.label,
    detail: c.detail(stock),
    status: c.check(stock),
    note: c.note,
  }));
}

function summarize(results) {
  const scored = results.filter((r) => r.status !== "na");
  const failCount = scored.filter((r) => r.status === "fail").length;
  const warnCount = scored.filter((r) => r.status === "warn").length;
  return { scored: scored.length, failCount, warnCount, total: results.length };
}

function BuyCheckpointPage() {
  const [ticker, setTicker] = useState("");
  const [market, setMarket] = useState("kr");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [report, setReport] = useState(null);

  // ─── 자동완성 검색 관련 상태 ───
  const [searchText, setSearchText] = useState("");
  const [suggestions, setSuggestions] = useState([]);
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [searching, setSearching] = useState(false);

  // 입력할 때마다 0.4초 대기 후 검색 (매 글자마다 서버 호출하지 않도록)
  useEffect(() => {
    if (!searchText.trim()) {
      setSuggestions([]);
      return;
    }
    const timer = setTimeout(async () => {
      setSearching(true);
      try {
        const searchStockByName = httpsCallable(functions, "searchStockByName");
        const res = await searchStockByName({ query: searchText.trim() });
        setSuggestions(res.data.results || []);
       } catch (e) {
        console.error("검색 에러:", e);
        setSuggestions([]);
      }
      setSearching(false);
    }, 400);
    return () => clearTimeout(timer);
  }, [searchText]);

  const handleSelectSuggestion = (item) => {
    setTicker(item.ticker);
    setMarket(item.market);
    setSearchText(`${item.name} (${item.ticker})`);
    setShowSuggestions(false);
  };

 const handleCheck = async () => {
    let effectiveTicker = ticker.trim();
    let effectiveMarket = market;

    // 드롭다운에서 직접 고른 게 없으면, 검색창 텍스트로 실제 종목을 찾아서 첫 결과 사용
    if (!effectiveTicker && searchText.trim()) {
      setLoading(true);
      try {
        const searchStockByName = httpsCallable(functions, "searchStockByName");
        const res = await searchStockByName({ query: searchText.trim() });
        const found = res.data.results?.[0];
        if (!found) {
          setError(`"${searchText.trim()}"에 해당하는 종목을 찾을 수 없어요.`);
          setLoading(false);
          return;
        }
        effectiveTicker = found.ticker;
        effectiveMarket = found.market;
      } catch (e) {
        setError("종목 검색 중 오류: " + e.message);
        setLoading(false);
        return;
      }
    }

    if (!effectiveTicker) return;
    setTicker(effectiveTicker);
    setMarket(effectiveMarket);
    setError(null);
    setLoading(true);
    setReport(null);

    try {
      // 1단계: 매크로 게이트 (시장위기 감지 데이터 재사용)
      const getMarketIndicators = httpsCallable(functions, "getMarketIndicators");
      const macroRes = await getMarketIndicators();
      const macroValues = macroRes.data;
      const macroOverall = calculateOverallRisk(macroValues);

      // 2~3단계용 종목 데이터 (배치가 수집해둔 Firestore 문서)
      const stockRef = doc(db, "stockData", `${effectiveMarket}_${effectiveTicker}`);
      const stockSnap = await getDoc(stockRef);

      if (!stockSnap.exists()) {
        setError(
          "이 종목 데이터가 아직 수집되지 않았어요. 배치 수집이 아직 이 종목까지 안 갔거나, 티커를 확인해주세요."
        );
        setLoading(false);
        return;
      }

      // 4단계: 미시경제 분석 (한국은 DART, 미국은 Finnhub)
      const stock = stockSnap.data();
      let micro = null;
      try {
        const getMicroAnalysis = httpsCallable(functions, "getMicroAnalysis");
        const microRes = await getMicroAnalysis({ ticker: effectiveTicker, market: effectiveMarket });
        micro = microRes.data;
      } catch (e) {
        micro = { supported: false, message: "미시경제 분석 중 오류: " + e.message };
      }

      // 한국 종목은 배치에 재무비율이 없어서, DART에서 받은 값을 2단계 체크용 stock 객체에 합침
      const enrichedStock =
        market === "kr" && micro?.financials
          ? { ...stock, ...micro.financials }
          : stock;

      const fundamentalResults = runChecks(FUNDAMENTAL_CHECKS, enrichedStock);
      const technicalResults = runChecks(TECHNICAL_CHECKS, enrichedStock);

      const fSummary = summarize(fundamentalResults);
      const tSummary = summarize(technicalResults);

      // ─── 종합 판정 ───
      let overallLight = "pass";
      if (macroOverall.level === "danger") {
        overallLight = "fail";
      } else if (fSummary.failCount + tSummary.failCount >= 2) {
        overallLight = "fail";
      } else if (fSummary.failCount + tSummary.failCount === 1 || fSummary.warnCount + tSummary.warnCount >= 2) {
        overallLight = "warn";
      }

      setReport({
        stock,
        macroOverall,
        fundamentalResults,
        technicalResults,
        fSummary,
        tSummary,
        overallLight,
        micro,
      });
    } catch (e) {
      setError(e.message);
    }
    setLoading(false);
  };

  return (
    <div>
      <h1>🛒 매수 검문소</h1>
      <p className="subtitle">
        종목을 입력하면 매크로·펀더멘탈·기술적 조건을 훑어서 신호등으로 보여줘요.
        아직 수집 안 된 지표는 "데이터 없음"으로 정직하게 표시하고 판정에서 제외해요.
      </p>

      <div className="card">
        <label className="field-label">종목 검색 (티커 또는 종목명)</label>
        <div style={{ position: "relative" }}>
          <input
            type="text"
            value={searchText}
            onChange={(e) => {
              setSearchText(e.target.value);
              setShowSuggestions(true);
            }}
            onFocus={() => setShowSuggestions(true)}
            placeholder="예: 삼성전자, 005930, AAPL, Apple..."
          />
          {searching && <span className="manual-tag" style={{ position: "absolute", right: 10, top: 12 }}>검색 중...</span>}

          {showSuggestions && suggestions.length > 0 && (
            <div className="autocomplete-dropdown">
              {suggestions.map((item) => (
                <div
                  key={`${item.market}_${item.ticker}`}
                  className="autocomplete-item"
                  onClick={() => handleSelectSuggestion(item)}
                >
                  <strong>{item.name}</strong>
                  <span className="autocomplete-meta">
                    {item.ticker} · {item.market === "kr" ? "한국" : "미국"}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>

        {ticker && (
          <p className="indicator-desc" style={{ marginTop: 8 }}>
            선택된 종목: <strong>{ticker}</strong> ({market === "kr" ? "한국" : "미국"})
          </p>
        )}

        <button onClick={handleCheck} disabled={loading || !searchText.trim()} style={{ marginTop: 12 }}>
          {loading ? "검문 중..." : "검문 시작"}
        </button>
      </div>

      {error && (
        <div className="card" style={{ borderLeft: "6px solid #d64545" }}>
          <p style={{ color: "#d64545", margin: 0 }}>⚠️ {error}</p>
        </div>
      )}

      {report && (
        <>
          {/* ─── 종합 판정 ─── */}
          <div className="card" style={{ borderLeft: `6px solid ${LIGHT_COLOR[report.overallLight]}` }}>
            <span className="result-label">종합 판정</span>
            <h2 style={{ color: LIGHT_COLOR[report.overallLight], margin: "4px 0" }}>
              {report.overallLight === "pass" && "🟢 매수 검토 가능"}
              {report.overallLight === "warn" && "🟡 보류 - 일부 조건 미달"}
              {report.overallLight === "fail" && "🔴 매수 비추천"}
            </h2>
            <p className="metric-explain">
              펀더멘탈 {report.fSummary.scored}개 항목 중 미달 {report.fSummary.failCount}개 / 
              기술적 {report.tSummary.scored}개 항목 중 미달 {report.tSummary.failCount}개
              (데이터 없는 항목은 집계에서 제외했어요)
            </p>
          </div>

          {/* ─── 1단계: 매크로 게이트 ─── */}
          <div className="card">
            <h2>1단계: 매크로 & 유동성 게이트</h2>
            <p>
              현재 시장 종합 위험도:{" "}
              <strong style={{ color: LIGHT_COLOR[report.macroOverall.level === "danger" ? "fail" : report.macroOverall.level === "caution" ? "warn" : "pass"] }}>
                {report.macroOverall.label}
              </strong>{" "}
              (평균 {report.macroOverall.avg.toFixed(2)} / 2.00)
            </p>
            {report.macroOverall.level === "danger" && (
              <p className="uninversion-warning">
                ⚠️ 지금은 소나기가 내리는 경제 날씨예요. 아무리 좋은 기업도 매수를 보류하거나 현금 비중을 유지하는 걸 고려해보세요.
              </p>
            )}
          </div>

          {/* ─── 2단계: 펀더멘탈 ─── */}
          <div className="card">
            <h2>2단계: 펀더멘탈 & 가치평가</h2>
            <CheckList results={report.fundamentalResults} />
          </div>

          {/* ─── 3단계: 기술적 타이밍 ─── */}
          <div className="card">
            <h2>3단계: 기술적 타이밍 & 자금 흐름</h2>
            <CheckList results={report.technicalResults} />
          </div>

          {/* ─── 4단계: 미시경제/정성적 체크 ─── */}
          <div className="card">
            <h2>4단계: 미시경제 & 정성적 체크</h2>
            {!report.micro?.supported ? (
              <p className="metric-explain">
                {report.micro?.message || "아직 지원하지 않는 시장이에요."}
              </p>
            ) : (
              <MicroAnalysis micro={report.micro} stock={report.stock} />
            )}
          </div>
        </>
      )}
    </div>
  );
}

// ─── 4단계 미시경제 렌더링 ───────────────────────────────────
function MicroAnalysis({ micro, stock }) {
  const isKr = micro.market === "kr";
  const perDiff =
    !isKr && micro.peerAvgPer != null && stock.per != null
      ? +(stock.per - micro.peerAvgPer).toFixed(1)
      : null;

  return (
    <div>
      {/* 동종기업 비교 (한국은 아직 미지원) */}
      <h3 style={{ fontSize: 15, marginBottom: 8 }}>업종/동종기업 비교</h3>
      {isKr ? (
        <p className="indicator-desc">한국 종목은 동종기업 비교가 아직 준비 중이에요.</p>
      ) : micro.peerAvgPer != null ? (
        <>
          <p>
            동종기업 평균 PER <strong>{micro.peerAvgPer}</strong> vs 이 종목 PER{" "}
            <strong>{stock.per ?? "데이터 없음"}</strong>
            {perDiff != null && (
              <span style={{ color: perDiff < 0 ? "#2e9e44" : "#d64545" }}>
                {" "}
                ({perDiff < 0 ? "동종업계 대비 저평가" : "동종업계 대비 고평가"}, 차이 {Math.abs(perDiff)})
              </span>
            )}
          </p>
          <p className="indicator-desc">
            경쟁사: {micro.peers?.length > 0 ? micro.peers.map((p) => p.ticker).join(", ") : "없음"}
          </p>
        </>
      ) : (
        <p className="indicator-desc">동종기업 데이터를 가져오지 못했어요.</p>
      )}

      {/* 한국만: DART 재무비율 (재무제표 원본에서 직접 계산) */}
      {isKr && (
        <>
          <h3 style={{ fontSize: 15, margin: "16px 0 8px" }}>재무비율 (DART {micro.financials?.year}년 사업보고서)</h3>
          {micro.financials ? (
            <p className="indicator-desc">
              GPM {micro.financials.gpm ?? "-"}% · 영업이익률 {micro.financials.opMargin ?? "-"}% ·
              순이익률 {micro.financials.niMargin ?? "-"}% · ROE {micro.financials.roe ?? "-"}% ·
              부채비율 {micro.financials.debtRatio != null ? (micro.financials.debtRatio * 100).toFixed(0) + "%" : "-"}
            </p>
          ) : (
            <p className="indicator-desc">재무제표 데이터를 가져오지 못했어요.</p>
          )}
        </>
      )}

      {/* 내부자 거래 (한국은 임원·주요주주 지분변동) */}
      <h3 style={{ fontSize: 15, margin: "16px 0 8px" }}>
        {isKr ? "임원·주요주주 지분 변동" : "내부자 거래 (최근 90일)"}
      </h3>
      {micro.insider ? (
        <>
          <p>
            순매수/매도 합계:{" "}
            <strong style={{ color: micro.insider.netShares >= 0 ? "#2e9e44" : "#d64545" }}>
              {micro.insider.netShares >= 0 ? "순매수" : "순매도"} ({micro.insider.netShares.toLocaleString()}주)
            </strong>
          </p>
          <ul style={{ fontSize: 13, color: "#666", paddingLeft: 18 }}>
            {micro.insider.recentTransactions.map((t, i) => (
              <li key={i}>
                {t.transactionDate} · {t.name} · {t.change > 0 ? "증가" : "감소"} {Math.abs(t.change).toLocaleString()}주
              </li>
            ))}
          </ul>
        </>
      ) : (
        <p className="indicator-desc">데이터를 가져오지 못했어요.</p>
      )}

      {/* 뉴스/공시 */}
      <h3 style={{ fontSize: 15, margin: "16px 0 8px" }}>
        {isKr ? "최근 공시 (30일)" : "최근 뉴스 (30일)"}
      </h3>
      {micro.news?.length > 0 ? (
        <ul style={{ fontSize: 13, paddingLeft: 18 }}>
          {micro.news.map((n, i) => (
            <li key={i}>
              {n.datetime} ·{" "}
              <a href={n.url} target="_blank" rel="noreferrer">
                {n.headline}
              </a>{" "}
              <span style={{ color: "#999" }}>({n.source})</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="indicator-desc">{isKr ? "최근 공시가 없어요." : "최근 뉴스가 없어요."}</p>
      )}
    </div>
  );
}

// ─── 체크리스트 렌더링 (공통 컴포넌트) ──────────────────────
function CheckList({ results }) {
  return (
    <div className="indicator-grid">
      {results.map((r, i) => (
        <div className="indicator-card" key={i}>
          <div className="indicator-top">
            <span className="indicator-label">{r.label}</span>
            <span className="indicator-badge" style={{ background: LIGHT_COLOR[r.status] }}>
              {LIGHT_LABEL[r.status]}
            </span>
          </div>
          <p className="indicator-desc">{r.detail}</p>
          {r.note && <p className="indicator-desc" style={{ fontStyle: "italic" }}>{r.note}</p>}
        </div>
      ))}
    </div>
  );
}

export default BuyCheckpointPage;
