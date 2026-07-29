import { useEffect, useMemo, useState } from "react";
import { onAuthStateChanged } from "firebase/auth";
import { httpsCallable } from "firebase/functions";
import { cachedCallable } from "../utils/callableCache";
import { auth, functions } from "../firebase";
import MetricLabel from "../components/MetricLabel";
import TechnicalPreviewChart from "../components/TechnicalPreviewChart";
import { ALL_SCREENER_METRICS, SCREENER_GROUPS } from "../screenerMetrics";

const STORAGE_KEY = "quant-start-screener-presets-v1";
const DEFAULT_STORAGE_KEY = "quant-start-default-screener-v1";
const MARKET_STORAGE_KEY = "quant-start-screener-market-v1";
const MARKETS = [
  { id: "kr", label: "한국", detail: "KRW · KOSPI · KOSDAQ" },
  { id: "us", label: "미국", detail: "USD · NYSE · NASDAQ" },
];
const RESULT_EXTRAS = [
  { key: "marketCap", label: "시가총액" },
  { key: "volume", label: "거래량" },
  { key: "industry", label: "업종" },
];

function available(metric, market) {
  if (metric.group === "technical" && market !== "kr") return false;
  return !metric.supportedMarkets || metric.supportedMarkets.includes(market);
}

function storedMarket() {
  const value = localStorage.getItem(MARKET_STORAGE_KEY);
  return ["kr", "us"].includes(value) ? value : "kr";
}

function normalizeSavedScreen(item) {
  if (!item || typeof item !== "object") return item;
  if (["kr", "us"].includes(item.market)) return item;
  return {
    ...item,
    market: null,
    legacyMarket: item.market === "both" ? "both" : item.legacyMarket || null,
    needsMarketSelection: true,
  };
}

function formatPrice(stock) {
  if (stock.price == null) return "-";
  return stock.market === "us"
    ? `$${Number(stock.price).toLocaleString("en-US", { maximumFractionDigits: 2 })}`
    : `${Math.round(stock.price).toLocaleString("ko-KR")}원`;
}

function formatMarketCap(stock) {
  const value = Number(stock.marketCap);
  if (!Number.isFinite(value)) return "-";
  if (stock.market === "us") {
    if (value >= 1_000_000) return `$${(value / 1_000_000).toFixed(1)}T`;
    if (value >= 1_000) return `$${(value / 1_000).toFixed(1)}B`;
    return `$${value.toFixed(0)}M`;
  }
  return value >= 10000 ? `${(value / 10000).toFixed(1)}조원` : `${Math.round(value).toLocaleString()}억원`;
}

function formatValue(metric, value) {
  if (value == null || value === "") return "-";
  if (typeof value === "string") return value;
  const number = Number(value);
  if (!Number.isFinite(number)) return "-";
  return `${Math.abs(number) >= 1000 ? number.toLocaleString() : number.toFixed(2)}${metric?.unit || ""}`;
}

function readSavedScreens() {
  try {
    const value = JSON.parse(localStorage.getItem(STORAGE_KEY) || "[]");
    return Array.isArray(value) ? value.map(normalizeSavedScreen) : [];
  } catch {
    return [];
  }
}

function mergeSavedScreens(local, remote) {
  const merged = new Map();
  [...local, ...remote].map(normalizeSavedScreen).forEach((item) => {
    if (!item?.id) return;
    const current = merged.get(item.id);
    if (!current || String(item.updatedAt || "") >= String(current.updatedAt || "")) {
      merged.set(item.id, item);
    }
  });
  return [...merged.values()]
    .sort((left, right) => String(right.updatedAt || "").localeCompare(String(left.updatedAt || "")))
    .slice(0, 20);
}

function decodeSharedConfiguration() {
  try {
    const hash = window.location.hash;
    if (!hash.startsWith("#screener=")) return null;
    const encoded = hash.slice("#screener=".length);
    const normalized = encoded.replace(/-/g, "+").replace(/_/g, "/");
    const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "=");
    const json = decodeURIComponent(escape(atob(padded)));
    const value = JSON.parse(json);
    if (!value) return null;
    const validMarket = ["kr", "us"].includes(value.market);
    return {
      market: validMarket ? value.market : null,
      legacyMarket: value.market === "both" ? "both" : null,
      needsMarketSelection: !validMarket,
      group: ["overview", "valuation", "quality", "technical"].includes(value.group) ? value.group : "valuation",
      filters: value.filters && typeof value.filters === "object" ? value.filters : {},
      descriptive: value.descriptive && typeof value.descriptive === "object" ? value.descriptive : {},
      sort: value.sort && typeof value.sort === "object" ? value.sort : { key: "marketCap", direction: "desc" },
      pageSize: [20, 50, 100].includes(Number(value.pageSize)) ? Number(value.pageSize) : 50,
    };
  } catch {
    return null;
  }
}

function encodeSharedConfiguration(value) {
  const encoded = btoa(unescape(encodeURIComponent(JSON.stringify(value))))
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return `${window.location.origin}${window.location.pathname}#screener=${encoded}`;
}

export default function ScreenerPage() {
  const [market, setMarket] = useState(storedMarket);
  const [group, setGroup] = useState("valuation");
  const [filters, setFilters] = useState({});
  const [presetValues, setPresetValues] = useState({});
  const [descriptive, setDescriptive] = useState({ exchange: "", industry: "", sector: "" });
  const [results, setResults] = useState(null);
  const [scanInfo, setScanInfo] = useState(null);
  const [loading, setLoading] = useState(false);
  const [sort, setSort] = useState({ key: "marketCap", direction: "desc" });
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  const [extras, setExtras] = useState(["marketCap", "industry"]);
  const [metadata, setMetadata] = useState(null);
  const [savedScreens, setSavedScreens] = useState(readSavedScreens);
  const [saveName, setSaveName] = useState("");
  const [syncStatus, setSyncStatus] = useState("local");
  const [defaultPresetId, setDefaultPresetId] = useState(
    () => localStorage.getItem(DEFAULT_STORAGE_KEY) || null
  );
  const [shareStatus, setShareStatus] = useState("");
  const [selectedStock, setSelectedStock] = useState(null);
  const [preview, setPreview] = useState(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState("");
  const [marketSelectionPending, setMarketSelectionPending] = useState(null);

  useEffect(() => {
    cachedCallable("getScreenerMetadata", {}, { ttlMs: 5 * 60 * 1000, persist: true })
      .then(setMetadata)
      .catch(() => setMetadata(null));
  }, []);

  useEffect(() => onAuthStateChanged(auth, async (user) => {
    if (!user) {
      setSyncStatus("local");
      return;
    }
    setSyncStatus("syncing");
    try {
      const response = await httpsCallable(functions, "getUserScreenerPresets")({});
      const merged = mergeSavedScreens(readSavedScreens(), response.data.presets || []);
      const remoteDefaultId = response.data.defaultPresetId || localStorage.getItem(DEFAULT_STORAGE_KEY) || null;
      localStorage.setItem(STORAGE_KEY, JSON.stringify(merged));
      if (remoteDefaultId) localStorage.setItem(DEFAULT_STORAGE_KEY, remoteDefaultId);
      else localStorage.removeItem(DEFAULT_STORAGE_KEY);
      setSavedScreens(merged);
      setDefaultPresetId(remoteDefaultId);
      await httpsCallable(functions, "saveUserScreenerPresets")({
        presets: merged,
        defaultPresetId: remoteDefaultId,
      });
      if (!decodeSharedConfiguration() && remoteDefaultId) {
        const defaultPreset = merged.find((item) => item.id === remoteDefaultId);
        if (defaultPreset) applyConfiguration(defaultPreset);
      }
      setSyncStatus("synced");
    } catch {
      setSyncStatus("error");
    }
  // Subscribe once; re-subscribing on render would duplicate the auth listener.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }), []);

  const metrics = useMemo(
    () => ALL_SCREENER_METRICS.filter((metric) => metric.group === group && available(metric, market)),
    [group, market]
  );
  const marketMetadata = metadata?.markets?.[market];
  const exchangeOptions = useMemo(() => {
    return marketMetadata?.exchanges || [];
  }, [marketMetadata]);
  const industryOptions = marketMetadata?.industries || [];
  const sectorOptions = marketMetadata?.sectors || [];

  const activeChips = useMemo(() => {
    const chips = Object.entries(filters).map(([key, filter]) => {
      const metric = ALL_SCREENER_METRICS.find((item) => item.key === key);
      if (!metric) return null;
      if (typeof filter === "string") return filter === "전체" ? null : { key, text: `${metric.label}: ${filter}` };
      const text = filter.min != null && filter.max != null
        ? `${filter.min}~${filter.max}`
        : filter.min != null ? `${filter.min} 이상` : `${filter.max} 이하`;
      return { key, text: `${metric.label}: ${text}` };
    }).filter(Boolean);
    if (descriptive.exchange) chips.push({ key: "_exchange", text: `거래소: ${descriptive.exchange}` });
    if (descriptive.industry) chips.push({ key: "_industry", text: `업종: ${descriptive.industry}` });
    if (descriptive.sector) chips.push({ key: "_sector", text: `섹터: ${descriptive.sector}` });
    return chips;
  }, [filters, descriptive]);

  async function search(nextFilters = filters, overrides = {}) {
    const requestPage = overrides.page ?? page;
    const requestPageSize = overrides.pageSize ?? pageSize;
    const requestSort = {
      key: overrides.sortBy ?? sort.key,
      direction: overrides.sortDirection ?? sort.direction,
    };
    const requestDescriptive = overrides.descriptive ?? descriptive;
    const requestMarket = overrides.market ?? market;
    setLoading(true);
    try {
      const data = await cachedCallable("searchStocks", {
        market: requestMarket,
        filters: nextFilters,
        descriptive: requestDescriptive,
        page: requestPage,
        cursor: overrides.cursor || undefined,
        pageSize: requestPageSize,
        sortBy: requestSort.key,
        sortDirection: requestSort.direction,
      }, { ttlMs: 5 * 60 * 1000, persist: true });
      setResults(data.results || []);
      setPage(data.page || requestPage);
      setPageSize(data.pageSize || requestPageSize);
      setScanInfo(data);
    } catch (error) {
      setResults([]);
      setScanInfo(null);
      window.alert(`검색 실패: ${error.message}`);
    } finally {
      setLoading(false);
    }
  }

  function applyConfiguration(item) {
    if (!item) return;
    if (!["kr", "us"].includes(item.market)) {
      setMarketSelectionPending(item);
      setShareStatus("이 조건은 과거 통합 시장 설정입니다. 한국 또는 미국을 선택해 주세요.");
      return;
    }
    setMarketSelectionPending(null);
    const nextMarket = item.market;
    const nextGroup = item.group === "technical" && nextMarket !== "kr"
      ? "overview"
      : item.group || "valuation";
    const nextFilters = item.filters || {};
    const nextDescriptive = {
      exchange: item.descriptive?.exchange || "",
      industry: item.descriptive?.industry || "",
      sector: item.descriptive?.sector || "",
    };
    const nextSort = item.sort || { key: "marketCap", direction: "desc" };
    const nextPageSize = item.pageSize || 50;
    setMarket(nextMarket); setGroup(nextGroup); setFilters(nextFilters);
    localStorage.setItem(MARKET_STORAGE_KEY, nextMarket);
    setDescriptive(nextDescriptive); setSort(nextSort);
    setPageSize(nextPageSize); setPage(1); setPresetValues({});
    search(nextFilters, {
      market: nextMarket, descriptive: nextDescriptive,
      page: 1, pageSize: nextPageSize,
      sortBy: nextSort.key, sortDirection: nextSort.direction,
    });
  }

  const setMarketSafe = (next) => {
    if (!["kr", "us"].includes(next)) return;
    setMarket(next);
    localStorage.setItem(MARKET_STORAGE_KEY, next);
    setDescriptive({ exchange: "", industry: "", sector: "" });
    setGroup("valuation");
    setFilters({});
    setPresetValues({});
    setSort({ key: "marketCap", direction: "desc" });
    setPage(1);
    setResults(null);
    setScanInfo(null);
  };

  const resolveLegacyMarket = (nextMarket) => {
    if (!marketSelectionPending) return;
    const migrated = {
      ...marketSelectionPending,
      market: nextMarket,
      legacyMarket: null,
      needsMarketSelection: false,
      updatedAt: new Date().toISOString(),
    };
    const nextSaved = savedScreens.map((item) =>
      item.id === migrated.id ? migrated : item
    );
    if (migrated.id && savedScreens.some((item) => item.id === migrated.id)) {
      persistSavedScreens(nextSaved);
    }
    setMarketSelectionPending(null);
    applyConfiguration(migrated);
  };

  const setPreset = (metric, label) => {
    setPresetValues((current) => ({ ...current, [metric.key]: label }));
    const preset = metric.presets.find((item) => item.label === label);
    setFilters((current) => {
      const next = { ...current };
      if (!preset || label === "전체") delete next[metric.key];
      else next[metric.key] = preset.custom ? {} : { min: preset.min, max: preset.max };
      return next;
    });
  };
  const setRange = (key, bound, raw) => setFilters((current) => ({
    ...current,
    [key]: { ...current[key], [bound]: raw === "" ? undefined : Number(raw) },
  }));
  const removeFilter = (key) => {
    if (key === "_exchange") return setDescriptive((current) => ({ ...current, exchange: "" }));
    if (key === "_industry") return setDescriptive((current) => ({ ...current, industry: "" }));
    if (key === "_sector") return setDescriptive((current) => ({ ...current, sector: "" }));
    setFilters((current) => { const next = { ...current }; delete next[key]; return next; });
    setPresetValues((current) => { const next = { ...current }; delete next[key]; return next; });
  };

  const changeSort = (key) => {
    const direction = sort.key === key && sort.direction === "desc" ? "asc" : "desc";
    setSort({ key, direction });
    setPage(1);
    if (results) search(filters, { page: 1, sortBy: key, sortDirection: direction });
  };
  const sortMark = (key) => sort.key === key ? (sort.direction === "asc" ? " ↑" : " ↓") : "";

  const persistSavedScreens = async (next, nextDefaultId = defaultPresetId) => {
    const validDefaultId = next.some((item) => item.id === nextDefaultId) ? nextDefaultId : null;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    if (validDefaultId) localStorage.setItem(DEFAULT_STORAGE_KEY, validDefaultId);
    else localStorage.removeItem(DEFAULT_STORAGE_KEY);
    setSavedScreens(next);
    setDefaultPresetId(validDefaultId);
    if (!auth.currentUser) {
      setSyncStatus("local");
      return;
    }
    setSyncStatus("syncing");
    try {
      const response = await httpsCallable(functions, "saveUserScreenerPresets")({
        presets: next,
        defaultPresetId: validDefaultId,
      });
      const saved = response.data.presets || next;
      localStorage.setItem(STORAGE_KEY, JSON.stringify(saved));
      setSavedScreens(saved);
      setDefaultPresetId(response.data.defaultPresetId || null);
      setSyncStatus("synced");
    } catch {
      setSyncStatus("error");
    }
  };

  const saveCurrent = () => {
    const name = saveName.trim();
    if (!name) return window.alert("저장할 조건의 이름을 입력해 주세요.");
    const item = { id: `${Date.now()}`, name, market, group, filters, descriptive, sort, pageSize, updatedAt: new Date().toISOString() };
    const next = [item, ...savedScreens.filter((saved) => saved.name !== name)].slice(0, 20);
    persistSavedScreens(next);
    setSaveName("");
  };
  const loadSaved = (id) => {
    const item = savedScreens.find((saved) => saved.id === id);
    applyConfiguration(item);
  };
  const setAsDefault = (id) => {
    const nextDefaultId = defaultPresetId === id ? null : id;
    persistSavedScreens(savedScreens, nextDefaultId);
  };
  const deleteSaved = (id) => {
    const next = savedScreens.filter((saved) => saved.id !== id);
    persistSavedScreens(next, defaultPresetId === id ? null : defaultPresetId);
  };

  const shareCurrent = async () => {
    const link = encodeSharedConfiguration({ market, group, filters, descriptive, sort, pageSize });
    try {
      await navigator.clipboard.writeText(link);
      setShareStatus("링크가 복사됐습니다.");
    } catch {
      window.prompt("아래 링크를 복사해 주세요.", link);
      setShareStatus("공유 링크를 만들었습니다.");
    }
    window.setTimeout(() => setShareStatus(""), 2500);
  };

  useEffect(() => {
    const timer = window.setTimeout(() => {
      const shared = decodeSharedConfiguration();
      if (shared) {
        applyConfiguration(shared);
        setShareStatus("공유받은 조건을 불러왔습니다.");
        return;
      }
      const localDefaultId = localStorage.getItem(DEFAULT_STORAGE_KEY);
      const localDefault = readSavedScreens().find((item) => item.id === localDefaultId);
      if (localDefault) applyConfiguration(localDefault);
    }, 0);
    return () => window.clearTimeout(timer);
  // Shared/default configuration is intentionally hydrated once on mount.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const openPreview = async (stock) => {
    setSelectedStock(stock); setPreview(null); setPreviewError(""); setPreviewLoading(true);
    try {
      const data = await cachedCallable("getStockTechnicalPreview", {
        market: stock.market, ticker: stock.ticker,
      }, { ttlMs: 10 * 60 * 1000, persist: false });
      setPreview(data);
    } catch (error) {
      setPreviewError(error.message || "차트 데이터를 불러오지 못했습니다.");
    } finally {
      setPreviewLoading(false);
    }
  };

  const pageCount = scanInfo?.pageCount || 1;
  const industryProgress = metadata?.industrySync;
  const industryProgressPct = industryProgress?.total
    ? Math.min(100, +((industryProgress.classified / industryProgress.total) * 100).toFixed(1))
    : 0;
  const pageNumbers = Array.from({ length: Math.min(7, pageCount) }, (_, index) => {
    const start = Math.max(1, Math.min(page - 3, pageCount - 6));
    return start + index;
  });

  return (
    <div className="screener-page">
      <header className="screener-header">
        <div><span className="eyebrow">FINVIZ-STYLE STOCK SCREENER</span><h1>종목 스크리너</h1>
          <p>시장·업종·거래소와 실제 수집 지표를 조합해 원하는 기업을 찾습니다.</p></div>
      </header>

      <section className="market-switcher">
        {MARKETS.map((item) => <button key={item.id} className={market === item.id ? "active" : ""} aria-pressed={market === item.id} onClick={() => setMarketSafe(item.id)}>
          <strong>{item.label}</strong><span>{item.detail}</span></button>)}
      </section>

      {marketSelectionPending && <section className="legacy-market-notice" role="alert">
        <div>
          <strong>이 저장 조건은 예전 ‘한국+미국’ 통합 설정입니다.</strong>
          <p>조건은 삭제하지 않았습니다. 적용할 시장을 선택하면 해당 시장 전용 조건으로 안전하게 전환합니다.</p>
        </div>
        <div>
          <button onClick={() => resolveLegacyMarket("kr")}>한국으로 전환</button>
          <button onClick={() => resolveLegacyMarket("us")}>미국으로 전환</button>
          <button onClick={() => setMarketSelectionPending(null)}>나중에</button>
        </div>
      </section>}

      {market === "kr" && <section className="industry-sync-progress">
        <div>
          <strong>한국 업종·섹터 수집</strong>
          <span>{Number(industryProgress?.classified || 0).toLocaleString()} / {Number(industryProgress?.total || 0).toLocaleString()}종목</span>
          <b>{industryProgressPct}%</b>
        </div>
        <i><em style={{ width: `${industryProgressPct}%` }} /></i>
        <small>
          {industryProgress?.completedCycle
            ? "전체 수집 완료 · 이후 변경 종목을 주기적으로 갱신합니다."
            : "30분마다 최대 80종목씩 자동 수집합니다."}
          {industryProgress?.updatedAt && ` · 최근 갱신 ${new Date(industryProgress.updatedAt).toLocaleString("ko-KR")}`}
        </small>
      </section>}

      <section className="screener-panel">
        <div className="saved-screen-toolbar">
          <div className="saved-screen-heading">
            <span aria-hidden="true">☆</span>
            <div>
              <strong>나만의 스크리너 조건</strong>
              <small>자주 쓰는 필터를 저장하거나 링크로 공유해 보세요.</small>
            </div>
          </div>
          <div className="saved-screen-controls">
            <label>
              <span>저장 조건</span>
              <select defaultValue="" onChange={(event) => { if (event.target.value) loadSaved(event.target.value); event.target.value = ""; }}>
                <option value="">저장한 조건 불러오기</option>
                {savedScreens.map((item) => <option key={item.id} value={item.id}>{item.id === defaultPresetId ? "★ " : ""}{item.name}{item.needsMarketSelection || !item.market ? " · 시장 선택 필요" : ` · ${item.market.toUpperCase()}`}</option>)}
              </select>
            </label>
            <label>
              <span>새 조건 이름</span>
              <input value={saveName} onChange={(event) => setSaveName(event.target.value)} placeholder="예: 저PER 우량주" />
            </label>
            <button className="save-screen-button" onClick={saveCurrent}>＋ 현재 조건 저장</button>
            <button className="share-screen-button" onClick={shareCurrent}>↗ 공유 링크</button>
            {savedScreens.length > 0 && <details><summary>저장 조건 관리</summary>
              <div className="saved-screen-list">{savedScreens.map((item) => <div className="saved-screen-item" key={item.id}>
                <b>{item.id === defaultPresetId ? "★ " : ""}{item.name} <small>{item.market ? item.market.toUpperCase() : "시장 선택 필요"}</small></b>
                <span className="saved-screen-actions">
                  <button onClick={() => setAsDefault(item.id)}>{item.id === defaultPresetId ? "기본 해제" : "기본 지정"}</button>
                  <button onClick={() => deleteSaved(item.id)}>삭제</button>
                </span>
              </div>)}</div>
            </details>}
          </div>
          <div className="saved-screen-status">
            <span className={`preset-sync-status ${syncStatus}`}>
              {syncStatus === "synced" ? "☁ 계정 동기화됨" : syncStatus === "syncing" ? "동기화 중..." : syncStatus === "error" ? "동기화 재시도 필요" : "이 기기에 안전하게 저장됩니다"}
            </span>
            {shareStatus && <span className="share-status">{shareStatus}</span>}
          </div>
        </div>

        <div className="descriptive-filter-row">
          <label>거래소<select value={descriptive.exchange} onChange={(e) => setDescriptive((v) => ({ ...v, exchange: e.target.value }))}>
            <option value="">전체 거래소</option>{exchangeOptions.map((item) => <option key={item.value} value={item.value}>{item.label} ({item.count})</option>)}
          </select></label>
          <label>업종<select value={descriptive.industry} onChange={(e) => setDescriptive((v) => ({ ...v, industry: e.target.value }))}>
            <option value="">전체 업종</option>{industryOptions.map((item) => <option key={item.value || item} value={item.value || item}>{item.label || item}{item.count ? ` (${item.count})` : ""}</option>)}
          </select></label>
          <label>섹터<select value={descriptive.sector} onChange={(e) => setDescriptive((v) => ({ ...v, sector: e.target.value }))}>
            <option value="">전체 섹터</option>{sectorOptions.map((item) => <option key={item.value || item} value={item.value || item}>{item.label || item}{item.count ? ` (${item.count})` : ""}</option>)}
          </select></label>
          <small>{marketMetadata ? `${marketMetadata.total?.toLocaleString() || 0}개 종목 기준` : "전체 시장 기준"}</small>
        </div>

        <div className="screener-tabs finviz-tabs">
          {SCREENER_GROUPS.filter((item) => !item.markets || item.markets.includes(market)).map((item) =>
            <button key={item.id} className={group === item.id ? "active" : ""} onClick={() => setGroup(item.id)}>{item.label}</button>)}
        </div>

        {group === "technical" && marketMetadata?.technicalCoverage && <div className="coverage-panel">
          <div><strong>기술지표 데이터 수집률</strong><small>값이 있는 종목만 해당 조건 검색에 포함됩니다.</small></div>
          <div className="coverage-grid">{metrics.map((metric) => {
            const coverage = marketMetadata.technicalCoverage[metric.key] || { count: 0, total: marketMetadata.total, pct: 0 };
            return <div className="coverage-item" key={metric.key}><span>{metric.label}</span><b>{coverage.pct}%</b>
              <i><em style={{ width: `${coverage.pct}%` }} /></i><small>{coverage.count?.toLocaleString()}/{coverage.total?.toLocaleString()}</small></div>;
          })}</div>
        </div>}

        <div className="metric-filter-grid">
          {metrics.map((metric) => <div className="filter-cell" key={metric.key}>
            <div className="filter-label-row"><MetricLabel metric={metric} />{metric.source && <small>{metric.source}</small>}</div>
            {metric.type === "select" ? <select value={filters[metric.key] || "전체"} onChange={(e) => setFilters((v) => ({ ...v, [metric.key]: e.target.value }))}>
              {metric.options.map((option) => <option key={option}>{option}</option>)}</select> : <>
              <select value={presetValues[metric.key] || "전체"} onChange={(e) => setPreset(metric, e.target.value)}>
                {metric.presets.map((preset) => <option key={preset.label}>{preset.label}</option>)}</select>
              {presetValues[metric.key] === "직접 입력" && <div className="minmax-row">
                <input type="number" placeholder="최소" value={filters[metric.key]?.min ?? ""} onChange={(e) => setRange(metric.key, "min", e.target.value)} />
                <span>~</span><input type="number" placeholder="최대" value={filters[metric.key]?.max ?? ""} onChange={(e) => setRange(metric.key, "max", e.target.value)} />
              </div>}</>}
          </div>)}
        </div>

        <div className="filter-action-row">
          <div className="active-filter-row">{activeChips.length === 0 && <span className="empty-filter">선택한 조건 없음</span>}
            {activeChips.map((chip) => <span className="filter-chip" key={chip.key}>{chip.text}<button onClick={() => removeFilter(chip.key)}>×</button></span>)}</div>
          <button className="clear-filter-btn" onClick={() => { setFilters({}); setPresetValues({}); setDescriptive({ exchange: "", industry: "", sector: "" }); }}>초기화</button>
          <button className="search-stocks-btn" disabled={loading} onClick={() => { setPage(1); search(filters, { page: 1 }); }}>{loading ? "검색 중..." : "조건 검색"}</button>
        </div>
      </section>

      {results && <section className="screener-results">
        <div className="result-toolbar"><div><span className="eyebrow">RESULTS</span>
          <h2>{Number(scanInfo?.total || 0).toLocaleString()}개 기업</h2>
          <p>{Number(scanInfo?.scannedCount || 0).toLocaleString()}개 종목 검색 · {page}/{pageCount} 페이지 · 행을 누르면 기술 차트를 봅니다.</p></div>
          <div className="column-toggles">{RESULT_EXTRAS.map((column) => <label key={column.key}>
            <input type="checkbox" checked={extras.includes(column.key)} onChange={() => setExtras((v) => v.includes(column.key) ? v.filter((key) => key !== column.key) : [...v, column.key])} />{column.label}</label>)}</div>
        </div>
        {results.length === 0 ? <div className="empty-results">조건에 맞는 종목이 없습니다. 조건을 완화해 보세요.</div> :
          <div className="screener-table-wrap"><table className="screener-table"><thead><tr>
            <th>시장</th><th onClick={() => changeSort("ticker")} className="sortable-th">티커{sortMark("ticker")}</th><th>종목명</th>
            <th onClick={() => changeSort("price")} className="numeric sortable-th">현재가{sortMark("price")}</th>
            {metrics.map((metric) => <th key={metric.key} onClick={() => changeSort(metric.key)} className="numeric sortable-th">{metric.label}{sortMark(metric.key)}</th>)}
            {RESULT_EXTRAS.filter((column) => extras.includes(column.key)).map((column) => <th key={column.key} onClick={() => changeSort(column.key)} className="numeric sortable-th">{column.label}{sortMark(column.key)}</th>)}
          </tr></thead><tbody>{results.map((stock) => <tr key={`${stock.market}_${stock.ticker}`} className="previewable-row" onClick={() => openPreview(stock)}>
            <td><span className={`market-badge ${stock.market}`}>{stock.market === "us" ? "US" : "KR"}</span></td><td className="symbol-cell">{stock.ticker}</td>
            <td className="company-cell">{stock.name}</td><td className="numeric price-cell">{formatPrice(stock)}</td>
            {metrics.map((metric) => <td key={metric.key} className="numeric">{formatValue(metric, stock[metric.key])}</td>)}
            {RESULT_EXTRAS.filter((column) => extras.includes(column.key)).map((column) => <td key={column.key} className="numeric">
              {column.key === "marketCap" ? formatMarketCap(stock) : stock[column.key]?.toLocaleString?.() || stock[column.key] || "-"}</td>)}
          </tr>)}</tbody></table></div>}
        <div className="pagination-row">
          <label>페이지당 <select value={pageSize} onChange={(e) => { const size = Number(e.target.value); setPageSize(size); search(filters, { page: 1, pageSize: size }); }}>
            {[20, 50, 100].map((size) => <option key={size}>{size}</option>)}</select></label>
          <button disabled={page <= 1 || loading} onClick={() => search(filters, {
            page: page - 1,
            cursor: scanInfo?.previousCursor,
          })}>이전</button>
          {pageNumbers.map((number) => <button key={number} className={number === page ? "active" : ""} disabled={loading} onClick={() => search(filters, { page: number })}>{number}</button>)}
          <button disabled={page >= pageCount || loading} onClick={() => search(filters, {
            page: page + 1,
            cursor: scanInfo?.nextCursor,
          })}>다음</button>
        </div>
      </section>}

      {selectedStock && <div className="technical-preview-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) setSelectedStock(null); }}>
        <section className="technical-preview-modal"><button className="preview-close" onClick={() => setSelectedStock(null)}>×</button>
          <header><span className={`market-badge ${selectedStock.market}`}>{selectedStock.market.toUpperCase()}</span>
            <div><h2>{selectedStock.name} <small>{selectedStock.ticker}</small></h2><p>최근 가격 · 거래량 · 이동평균선 미리보기</p></div></header>
          {previewLoading && <div className="preview-state">차트 데이터를 불러오는 중...</div>}
          {previewError && <div className="preview-state error">{previewError}</div>}
          {preview && <><TechnicalPreviewChart data={preview.series || []} />
            <div className="preview-indicators">{Object.entries(preview.indicators || {}).map(([key, value]) => {
              const metric = ALL_SCREENER_METRICS.find((item) => item.key === key);
              return <div key={key}><span>{metric?.label || key}</span><strong>{formatValue(metric, value)}</strong></div>;
            })}</div><p className="preview-source">데이터 {preview.series?.length || 0}일 · 출처: {preview.source || "stockData"}</p></>}
        </section>
      </div>}
    </div>
  );
}
