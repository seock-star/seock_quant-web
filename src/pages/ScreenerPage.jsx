import { useState } from "react";
import { httpsCallable } from "firebase/functions";
import { functions } from "../firebase";
import { FUNDAMENTAL_METRICS, TECHNICAL_METRICS } from "../screenerMetrics";
import MetricLabel from "../components/MetricLabel";

// ─── 더미 종목 데이터 (펀더멘탈 + 기술적 지표 값 포함) ─────
// 나중에 실제로는 KIS(한국) / Finnhub(미국) API로 교체 예정
const DUMMY_STOCKS = {
  us: [
    { ticker: "AAPL", name: "Apple", price: 195.3, per: 29.1, forwardPer: 27.5, peg: 2.3, pbr: 45.2, roe: 160, roic: 55, gpm: 46, opMargin: 30, debtRatio: 1.8, pfcf: 28, beta: 1.2, instOwn: 62, rsi: 58, adx: 22, cci: 45, cmf: 0.12, high52wGap: -4.2, obvTrend: "상승", macdSignal: "골든크로스" },
    { ticker: "MSFT", name: "Microsoft", price: 412.8, per: 34.5, forwardPer: 31.2, peg: 2.1, pbr: 12.8, roe: 35, roic: 28, gpm: 69, opMargin: 44, debtRatio: 0.45, pfcf: 32, beta: 0.9, instOwn: 74, rsi: 62, adx: 28, cci: 80, cmf: 0.2, high52wGap: -2.1, obvTrend: "상승", macdSignal: "골든크로스" },
    { ticker: "KO", name: "Coca-Cola", price: 62.4, per: 24.3, forwardPer: 22.8, peg: 3.5, pbr: 9.8, roe: 42, roic: 17, gpm: 60, opMargin: 22, debtRatio: 1.8, pfcf: 22, beta: 0.6, instOwn: 68, rsi: 45, adx: 15, cci: -20, cmf: -0.02, high52wGap: -8.7, obvTrend: "횡보", macdSignal: "중립" },
    { ticker: "JPM", name: "JPMorgan", price: 198.1, per: 11.2, forwardPer: 10.5, peg: 1.1, pbr: 1.8, roe: 17, roic: 12, gpm: 55, opMargin: 38, debtRatio: 1.1, pfcf: 9, beta: 1.1, instOwn: 71, rsi: 55, adx: 24, cci: 30, cmf: 0.08, high52wGap: -3.5, obvTrend: "상승", macdSignal: "골든크로스" },
    { ticker: "XOM", name: "Exxon Mobil", price: 114.7, per: 13.8, forwardPer: 12.9, peg: 1.8, pbr: 2.1, roe: 16, roic: 11, gpm: 32, opMargin: 15, debtRatio: 0.4, pfcf: 11, beta: 1.3, instOwn: 58, rsi: 40, adx: 30, cci: -110, cmf: -0.15, high52wGap: -12.3, obvTrend: "하락", macdSignal: "데드크로스" },
  ],
  kr: [
    { ticker: "005930", name: "삼성전자", price: 71500, per: 12.5, forwardPer: 11.0, peg: 0.9, pbr: 1.3, roe: 11, roic: 9, gpm: 38, opMargin: 14, debtRatio: 0.35, pfcf: 10, beta: 1.0, instOwn: 55, rsi: 48, adx: 18, cci: -30, cmf: -0.05, high52wGap: -15.2, obvTrend: "횡보", macdSignal: "중립" },
    { ticker: "000660", name: "SK하이닉스", price: 189000, per: 18.2, forwardPer: 14.5, peg: 0.7, pbr: 2.4, roe: 15, roic: 13, gpm: 42, opMargin: 20, debtRatio: 0.5, pfcf: 15, beta: 1.6, instOwn: 48, rsi: 65, adx: 32, cci: 95, cmf: 0.25, high52wGap: -1.8, obvTrend: "상승", macdSignal: "골든크로스" },
    { ticker: "035420", name: "NAVER", price: 198500, per: 21.7, forwardPer: 19.8, peg: 1.6, pbr: 1.9, roe: 9, roic: 8, gpm: 55, opMargin: 18, debtRatio: 0.3, pfcf: 18, beta: 1.1, instOwn: 52, rsi: 52, adx: 20, cci: 10, cmf: 0.03, high52wGap: -6.4, obvTrend: "횡보", macdSignal: "중립" },
    { ticker: "005380", name: "현대차", price: 245000, per: 5.8, forwardPer: 5.5, peg: 0.5, pbr: 0.7, roe: 13, roic: 10, gpm: 20, opMargin: 9, debtRatio: 1.6, pfcf: 6, beta: 1.2, instOwn: 40, rsi: 38, adx: 27, cci: -95, cmf: -0.18, high52wGap: -18.9, obvTrend: "하락", macdSignal: "데드크로스" },
    { ticker: "051910", name: "LG화학", price: 312000, per: 42.1, forwardPer: 35.0, peg: 4.2, pbr: 1.1, roe: 3, roic: 4, gpm: 18, opMargin: 5, debtRatio: 0.9, pfcf: 40, beta: 1.4, instOwn: 45, rsi: 33, adx: 35, cci: -130, cmf: -0.22, high52wGap: -25.6, obvTrend: "하락", macdSignal: "데드크로스" },
  ],
};

// 검색은 항상 펀더멘탈+기술적 조건을 전부 반영 (탭은 화면 표시/입력용일 뿐)
const ALL_METRICS = [...FUNDAMENTAL_METRICS, ...TECHNICAL_METRICS];

// ─── 원클릭 프리셋 스크린 (자주 쓰는 필터 조합) ─────────────
const PRESET_SCREENS = [
  {
    name: "💎 저평가 우량주",
    desc: "PER 15 이하 + ROE 15% 이상",
    filters: { per: { max: 15 }, roe: { min: 15 } },
  },
  {
    name: "🚀 모멘텀 돌파주",
    desc: "52주 고가 근접 + RSI 50~70 + ADX 25 이상",
    filters: { high52wGap: { min: -5 }, rsi: { min: 50, max: 70 }, adx: { min: 25 } },
  },
  {
    name: "🔄 기술적 반등 후보",
    desc: "CCI -100 이하 + RSI 30 이하",
    filters: { cci: { max: -100 }, rsi: { max: 30 } },
  },
];

// ─── 결과 테이블에 켜고 끌 수 있는 추가 컬럼 ────────────────
const EXTRA_COLUMNS = [
  { key: "marketCap", label: "시가총액", unit: "" },
  { key: "volume", label: "거래량", unit: "" },
  { key: "eps", label: "EPS", unit: "" },
  { key: "bps", label: "BPS", unit: "" },
];

// ─── 지표별 셀 색상 판정 (좋음=초록끼 / 나쁨=빨간끼) ────────
// 지표마다 "좋은 방향"이 달라서 (낮을수록 좋은 것 vs 높을수록 좋은 것) 개별 처리
function getCellClass(key, value) {
  if (value == null) return "";
  switch (key) {
    // 낮을수록 좋음 (저평가/안전)
    case "per":
    case "forwardPer":
    case "peg":
    case "pbr":
    case "debtRatio":
    case "pfcf":
      if (key === "per" || key === "forwardPer") return value <= 15 ? "cell-good" : value >= 25 ? "cell-bad" : "";
      if (key === "peg") return value <= 1 ? "cell-good" : value >= 2 ? "cell-bad" : "";
      if (key === "pbr") return value <= 1 ? "cell-good" : value >= 3 ? "cell-bad" : "";
      if (key === "debtRatio") return value < 1 ? "cell-good" : value >= 2 ? "cell-bad" : "";
      if (key === "pfcf") return value <= 10 ? "cell-good" : value >= 20 ? "cell-bad" : "";
      return "";
    // 높을수록 좋음
    case "roe":
    case "roic":
      return value >= 20 ? "cell-good" : value < 10 ? "cell-bad" : "";
    case "gpm":
      return value >= 35 ? "cell-good" : value < 20 ? "cell-bad" : "";
    case "opMargin":
      return value >= 8 ? "cell-good" : "";
    case "instOwn":
      return value >= 50 ? "cell-good" : value < 30 ? "cell-bad" : "";
    // 극단값이 의미 있는 기술적지표
    case "rsi":
      return value <= 30 ? "cell-good" : value >= 70 ? "cell-bad" : "";
    case "cci":
      return value <= -100 ? "cell-good" : value >= 100 ? "cell-bad" : "";
    case "cmf":
      return value >= 0 ? "cell-good" : "cell-bad";
    case "bbPercentB":
      return value < 0 || value > 1 ? "cell-bad" : "";
    case "adx":
      return value >= 25 ? "cell-good" : "";
    case "high52wGap":
      return value >= -5 ? "cell-good" : value <= -20 ? "cell-bad" : "";
    default:
      return "";
  }
}


function ScreenerPage() {
  const [market, setMarket] = useState("both");
  const [category, setCategory] = useState("fundamental"); // 'fundamental' | 'technical'
  const [filters, setFilters] = useState({});
  const [presetSelections, setPresetSelections] = useState({}); // 지표별로 어떤 프리셋을 골랐는지
  const [results, setResults] = useState(null);

  // ⚠️ 아래 상태들 + 함수들은 실제 데이터 연동 테스트용 임시 코드 - 나중에 지울 예정
  const [universeStatus, setUniverseStatus] = useState(null);
  const [kisStatus, setKisStatus] = useState(null);
  const [batchStatus, setBatchStatus] = useState(null);

  const metrics = category === "fundamental" ? FUNDAMENTAL_METRICS : TECHNICAL_METRICS;

  const handleRangeChange = (key, bound, value) => {
    setFilters((prev) => ({
      ...prev,
      [key]: { ...prev[key], [bound]: value === "" ? undefined : Number(value) },
    }));
  };

  const handleSelectChange = (key, value) => {
    setFilters((prev) => ({ ...prev, [key]: value }));
  };

  // 프리셋 드롭다운 선택 처리
  const handlePresetChange = (m, label) => {
    setPresetSelections((prev) => ({ ...prev, [m.key]: label }));

    if (label === "전체") {
      setFilters((prev) => {
        const next = { ...prev };
        delete next[m.key];
        return next;
      });
    } else if (label === "직접입력") {
      // 직접입력으로 바꾸면 값은 비워서 사용자가 새로 입력하게 함
      setFilters((prev) => ({ ...prev, [m.key]: {} }));
    } else {
      const preset = m.presets.find((p) => p.label === label);
      setFilters((prev) => ({ ...prev, [m.key]: { min: preset.min, max: preset.max } }));
    }
  };

  const [loading, setLoading] = useState(false); // 검색 중 로딩 상태
  const [scanInfo, setScanInfo] = useState(null); // 검색 결과 부가정보 (전체 매칭 수, 스캔한 종목 수)
  const [sortConfig, setSortConfig] = useState({ key: null, direction: "asc" }); // 결과 테이블 정렬
  const [visibleExtraCols, setVisibleExtraCols] = useState([]); // 켜져있는 추가 컬럼들

  const handleSearch = async (overrideFilters) => {
    const activeFilters = overrideFilters || filters;
    setLoading(true);
    setResults(null);
    try {
      // filters 상태를 그대로 서버에 보냄 (형태가 이미 {key: {min,max}} 또는 {key: '값'})
      const searchStocks = httpsCallable(functions, "searchStocks");
      const res = await searchStocks({ market, filters: activeFilters });
      setResults(res.data.results);
      setScanInfo({ total: res.data.total, scanned: res.data.scannedCount });
    } catch (e) {
      setResults([]);
      setScanInfo(null);
      alert(`검색 실패: ${e.message}`);
    }
    setLoading(false);
  };

  // ─── 원클릭 프리셋 스크린 (자주 쓰는 필터 조합) ─────────────
  const handleApplyPresetScreen = (screen) => {
    const newFilters = {};
    const newPresetSelections = {};

    Object.entries(screen.filters).forEach(([key, f]) => {
      newFilters[key] = f;
      const metric = ALL_METRICS.find((m) => m.key === key);
      // 값이 기존 프리셋 중 하나랑 정확히 일치하면 그 라벨을 보여주고, 아니면 "직접입력"으로 표시
      const matched = metric?.presets?.find(
        (p) => (p.min ?? null) === (f.min ?? null) && (p.max ?? null) === (f.max ?? null)
      );
      newPresetSelections[key] = matched ? matched.label : "직접입력";
    });

    setFilters(newFilters);
    setPresetSelections(newPresetSelections);
    handleSearch(newFilters); // 세팅과 동시에 바로 검색까지 실행
  };

  // ─── 필터 전체 초기화 ───────────────────────────────────────
  const handleResetAllFilters = () => {
    setFilters({});
    setPresetSelections({});
  };

  // ─── 필터 하나만 제거 (칩의 x 버튼) ─────────────────────────
  const handleRemoveFilter = (key) => {
    setFilters((prev) => {
      const next = { ...prev };
      delete next[key];
      return next;
    });
    setPresetSelections((prev) => {
      const next = { ...prev };
      delete next[key];
      return next;
    });
  };

  // ─── 현재 활성화된 필터 요약 (칩 목록) ──────────────────────
  const activeFilterChips = Object.entries(filters)
    .map(([key, f]) => {
      const metric = ALL_METRICS.find((m) => m.key === key);
      if (!metric) return null;
      if (typeof f === "string") {
        if (f === "전체") return null;
        return { key, text: `${metric.label}: ${f}` };
      }
      if (f.min == null && f.max == null) return null; // 직접입력인데 아직 값 안 채운 경우
      const rangeText =
        f.min != null && f.max != null
          ? `${f.min}~${f.max}`
          : f.min != null
          ? `${f.min} 이상`
          : `${f.max} 이하`;
      return { key, text: `${metric.label}: ${rangeText}` };
    })
    .filter(Boolean);

  // ─── 정렬 처리 ──────────────────────────────────────────────
  const handleSort = (key) => {
    setSortConfig((prev) => ({
      key,
      direction: prev.key === key && prev.direction === "asc" ? "desc" : "asc",
    }));
  };

  const sortedResults = results
    ? [...results].sort((a, b) => {
        if (!sortConfig.key) return 0;
        const av = a[sortConfig.key];
        const bv = b[sortConfig.key];
        if (av == null) return 1; // 값 없는 건 뒤로
        if (bv == null) return -1;
        if (av < bv) return sortConfig.direction === "asc" ? -1 : 1;
        if (av > bv) return sortConfig.direction === "asc" ? 1 : -1;
        return 0;
      })
    : [];

  // ─── 추가 컬럼 켜고 끄기 ────────────────────────────────────
  const toggleExtraColumn = (key) => {
    setVisibleExtraCols((prev) =>
      prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]
    );
  };

  const handleTabChange = (newCategory) => {
    setCategory(newCategory);
  };

  // ⚠️ 임시 테스트 함수 - 종목 리스트 수집 테스트
  const handleRefreshUniverse = async () => {
    setUniverseStatus("불러오는 중...");
    try {
      const refreshStockUniverse = httpsCallable(functions, "refreshStockUniverse");
      const res = await refreshStockUniverse();
      const { us, kr } = res.data;
      setUniverseStatus(
        `미국: ${us.success ? `✅ ${us.count}개` : `❌ ${us.error}`} / ` +
        `한국: ${kr.success ? `✅ ${kr.count}개` : `❌ ${kr.error}`}`
      );
    } catch (e) {
      setUniverseStatus(`❌ 에러: ${e.message}`);
    }
  };

  // ⚠️ 임시 테스트 함수 - KIS 시세 조회 테스트
  const handleTestKis = async () => {
    setKisStatus("불러오는 중...");
    try {
      const testKisStockQuote = httpsCallable(functions, "testKisStockQuote");
      const res = await testKisStockQuote({ ticker: "005930" }); // 삼성전자
      setKisStatus(JSON.stringify(res.data, null, 2));
    } catch (e) {
      setKisStatus(`❌ 에러: ${e.message}`);
    }
  };

  // ⚠️ 임시 테스트 함수 - 배치 1회 실행 테스트
  const handleTestBatch = async () => {
    setBatchStatus("한 배치 처리 중... (몇 분 걸릴 수 있어요)");
    try {
      const testProcessBatch = httpsCallable(functions, "testProcessBatch");
      const res = await testProcessBatch();
      setBatchStatus(JSON.stringify(res.data, null, 2));
    } catch (e) {
      setBatchStatus(`❌ 에러: ${e.message}`);
    }
  };
// ⚠️ 1회용 테스트 함수 - DART 회사코드 매핑
  const [dartMapStatus, setDartMapStatus] = useState(null);
  const handleRefreshDartMap = async () => {
  setDartMapStatus("매핑 중... (몇 분 걸릴 수 있어요)");
  try {
    const refreshDartCorpCodeMap = httpsCallable(functions, "refreshDartCorpCodeMap", {
      timeout: 300000, // 클라이언트도 5분까지 기다리게 (기본값은 훨씬 짧음)
    });
    const res = await refreshDartCorpCodeMap();
      setDartMapStatus(`✅ 저장완료: ${res.data.savedCount}개`);
    } catch (e) {
      setDartMapStatus(`❌ 에러: ${e.message}`);
    }
  };
  
  return (
    <div>
      <h1>🔍 종목 스크리너</h1>

      {/* ⚠️ 임시 테스트 버튼들 - 나중에 지울 예정 */}
      <div style={{ marginBottom: 12 }}>
        <button onClick={handleRefreshUniverse}>[테스트] 종목 리스트 갱신</button>
        <button onClick={handleTestKis} style={{ marginLeft: 8 }}>
          [테스트] KIS 삼성전자 시세
        </button>
        <button onClick={handleTestBatch} style={{ marginLeft: 8 }}>
          [테스트] 배치 1회 실행
        </button>
        <button onClick={handleRefreshDartMap} style={{ marginLeft: 8 }}>
          [1회용] DART 회사코드 매핑
        </button>
      </div>
      {universeStatus && <p>{universeStatus}</p>}
      {kisStatus && <pre>{kisStatus}</pre>}
      {batchStatus && <pre>{batchStatus}</pre>}
      {dartMapStatus && <p>{dartMapStatus}</p>}
      <p className="subtitle">
        핀비즈(Finviz) 스타일로 펀더멘탈/기술적 조건을 걸어서 종목을 찾아줘요.
        지표 이름을 클릭하면 설명이 떠요. (지금은 임시 종목 데이터예요)
      </p>

      <div className="card">
        <label className="field-label">🎯 원클릭 스크린 (자주 쓰는 조합)</label>
        <div className="preset-screen-row">
          {PRESET_SCREENS.map((screen) => (
            <button
              key={screen.name}
              className="preset-screen-btn"
              onClick={() => handleApplyPresetScreen(screen)}
              title={screen.desc}
            >
              {screen.name}
            </button>
          ))}
        </div>

        <label className="field-label">시장 선택</label>
        <select value={market} onChange={(e) => setMarket(e.target.value)}>
          <option value="both">미국 + 한국</option>
          <option value="us">미국만</option>
          <option value="kr">한국만</option>
        </select>

        {/* ─── 활성 필터 요약 칩 + 전체 초기화 ─── */}
        {activeFilterChips.length > 0 && (
          <div className="active-filter-row">
            {activeFilterChips.map((chip) => (
              <span className="filter-chip" key={chip.key}>
                {chip.text}
                <button onClick={() => handleRemoveFilter(chip.key)} title="이 필터 해제">
                  ×
                </button>
              </span>
            ))}
            <button className="reset-filters-btn" onClick={handleResetAllFilters}>
              전체 초기화
            </button>
          </div>
        )}

        {/* ─── 펀더멘탈 / 기술적 탭 ─── */}
        <div className="screener-tabs">
          <button
            className={`screener-tab-btn ${category === "fundamental" ? "active" : ""}`}
            onClick={() => handleTabChange("fundamental")}
          >
            펀더멘탈 분석
          </button>
          <button
            className={`screener-tab-btn ${category === "technical" ? "active" : ""}`}
            onClick={() => handleTabChange("technical")}
          >
            기술적 분석
          </button>
        </div>

        {/* ─── 지표별 필터 (탭에 따라 자동 전환, 값은 탭 바뀌어도 유지) ─── */}
        <div className="metric-filter-grid">
          {metrics.map((m) => (
            <div className="field" key={m.key}>
              <MetricLabel metric={m} />
              {m.type === "select" ? (
                <select
                  value={filters[m.key] || "전체"}
                  onChange={(e) => handleSelectChange(m.key, e.target.value)}
                >
                  {m.options.map((opt) => (
                    <option key={opt} value={opt}>
                      {opt}
                    </option>
                  ))}
                </select>
              ) : (
                <>
                  <select
                    value={presetSelections[m.key] || "전체"}
                    onChange={(e) => handlePresetChange(m, e.target.value)}
                  >
                    {m.presets.map((p) => (
                      <option key={p.label} value={p.label}>
                        {p.label}
                      </option>
                    ))}
                  </select>
                  {presetSelections[m.key] === "직접입력" && (
                    <div className="minmax-row" style={{ marginTop: 6 }}>
                      <input
                        type="number"
                        placeholder="최소"
                        value={filters[m.key]?.min ?? ""}
                        onChange={(e) => handleRangeChange(m.key, "min", e.target.value)}
                      />
                      <span>~</span>
                      <input
                        type="number"
                        placeholder="최대"
                        value={filters[m.key]?.max ?? ""}
                        onChange={(e) => handleRangeChange(m.key, "max", e.target.value)}
                      />
                    </div>
                  )}
                </>
              )}
            </div>
          ))}
        </div>

        <button onClick={() => handleSearch()} disabled={loading}>
  {loading ? "검색 중..." : "검색"}
</button>
      </div>

      {results && (
        <div className="card">
          <h2>
            검색 결과 ({results.length}건 표시
            {scanInfo && scanInfo.total > results.length
              ? ` / 전체 조건 일치 ${scanInfo.total}건`
              : ""}
            )
          </h2>
          {scanInfo && (
            <p className="metric-explain">
              전체 {scanInfo.scanned}개 종목 중에서 조건에 맞는 종목을 찾았어요.
              (수집이 아직 진행 중이면 scanned 수가 점점 늘어나요)
            </p>
          )}
          {results.length === 0 ? (
            <p>조건에 맞는 종목이 없어요.</p>
          ) : (
            <>
              {/* ─── 추가 컬럼 켜고 끄기 ─── */}
              <div className="extra-col-toggle-row">
                <span className="field-label" style={{ marginRight: 4 }}>
                  추가 컬럼:
                </span>
                {EXTRA_COLUMNS.map((c) => (
                  <label key={c.key} className="extra-col-checkbox">
                    <input
                      type="checkbox"
                      checked={visibleExtraCols.includes(c.key)}
                      onChange={() => toggleExtraColumn(c.key)}
                    />
                    {c.label}
                  </label>
                ))}
              </div>

              <div style={{ overflowX: "auto" }}>
                <table className="screener-table">
                  <thead>
                    <tr>
                      <th onClick={() => handleSort("ticker")} className="sortable-th">
                        티커{sortConfig.key === "ticker" ? (sortConfig.direction === "asc" ? " ▲" : " ▼") : ""}
                      </th>
                      <th>종목명</th>
                      <th onClick={() => handleSort("price")} className="sortable-th">
                        현재가{sortConfig.key === "price" ? (sortConfig.direction === "asc" ? " ▲" : " ▼") : ""}
                      </th>
                      {metrics.map((m) => (
                        <th key={m.key} onClick={() => handleSort(m.key)} className="sortable-th">
                          {m.label}
                          {sortConfig.key === m.key ? (sortConfig.direction === "asc" ? " ▲" : " ▼") : ""}
                        </th>
                      ))}
                      {EXTRA_COLUMNS.filter((c) => visibleExtraCols.includes(c.key)).map((c) => (
                        <th key={c.key} onClick={() => handleSort(c.key)} className="sortable-th">
                          {c.label}
                          {sortConfig.key === c.key ? (sortConfig.direction === "asc" ? " ▲" : " ▼") : ""}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {sortedResults.map((s) => (
                      <tr key={s.ticker}>
                        <td>{s.ticker}</td>
                        <td>{s.name}</td>
                        <td>{s.price?.toLocaleString() ?? "-"}</td>
                        {metrics.map((m) => (
                          <td key={m.key} className={getCellClass(m.key, s[m.key])}>
                            {s[m.key] ?? "-"}
                            {s[m.key] != null ? m.unit : ""}
                          </td>
                        ))}
                        {EXTRA_COLUMNS.filter((c) => visibleExtraCols.includes(c.key)).map((c) => (
                          <td key={c.key}>
                            {s[c.key] != null ? s[c.key].toLocaleString() : "-"}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}

export default ScreenerPage;
