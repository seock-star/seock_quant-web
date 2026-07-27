import { useState } from "react";
import { httpsCallable } from "firebase/functions";
import { functions } from "../firebase";

const STYLE_INFO = {
  value: { label: "💰 가치투자", desc: "PER 낮음 + ROE 높음 - 저평가 우량주 위주" },
  trend: { label: "📈 추세추종", desc: "MACD 골든크로스 + 강한 추세(ADX) - 상승흐름 올라타기" },
  breakout: { label: "🚀 추세돌파", desc: "52주 신고가 근접 + 자금유입(OBV) - 돌파 모멘텀" },
  mixed: { label: "🎯 혼합", desc: "위 조건들을 종합해서 여러 개 겹치는 종목" },
};

function RecommendPage() {
  const [market, setMarket] = useState("both");
  const [loading, setLoading] = useState(false);
  const [results, setResults] = useState(null);
  const [scanInfo, setScanInfo] = useState(null);
  const [error, setError] = useState(null);

  const handleGetRecommendations = async () => {
    setLoading(true);
    setError(null);
    setResults(null);
    try {
      const getRecommendations = httpsCallable(functions, "getRecommendations");
      const res = await getRecommendations({ market, topN: 10 });
      setResults(res.data.results);
      setScanInfo(res.data.scannedCount);
    } catch (e) {
      setError(e.message);
    }
    setLoading(false);
  };

  return (
    <div>
      <h1>🎯 투자성향 기반 추천</h1>
      <p className="subtitle">
        4가지 성향별로 지금 수집된 종목 중 조건에 가장 잘 맞는 상위 10개를 동시에 보여줘요.
        지금 있는 데이터(PER/ROE/MACD/ADX/52주고가/OBV) 기준이라, 참고용으로만 봐주세요.
      </p>

      <div className="card">
        <label className="field-label">시장</label>
        <select value={market} onChange={(e) => setMarket(e.target.value)}>
          <option value="both">미국 + 한국</option>
          <option value="us">미국만</option>
          <option value="kr">한국만</option>
        </select>
        <button onClick={handleGetRecommendations} disabled={loading} style={{ marginTop: 12 }}>
          {loading ? "계산 중... (전체 종목 스캔이라 시간이 좀 걸려요)" : "추천 받기"}
        </button>
      </div>

      {error && (
        <div className="card" style={{ borderLeft: "6px solid #d64545" }}>
          <p style={{ color: "#d64545", margin: 0 }}>⚠️ {error}</p>
        </div>
      )}

      {results && (
        <>
          <p className="metric-explain">전체 {scanInfo}개 종목을 스캔했어요.</p>
          {Object.entries(STYLE_INFO).map(([key, info]) => (
            <div className="card" key={key}>
              <h2>{info.label}</h2>
              <p className="indicator-desc">{info.desc}</p>

              {results[key]?.length > 0 ? (
                <table className="screener-table">
                  <thead>
                    <tr>
                      <th>종목</th>
                      <th>시장</th>
                      <th>현재가</th>
                      <th>점수</th>
                      <th>추천 이유</th>
                    </tr>
                  </thead>
                  <tbody>
                    {results[key].map((r) => (
                      <tr key={`${r.market}_${r.ticker}`}>
                        <td>
                          {r.name} ({r.ticker})
                        </td>
                        <td>{r.market === "kr" ? "한국" : "미국"}</td>
                        <td>{r.price?.toLocaleString() ?? "-"}</td>
                        <td>
                          {r.score}/{r.maxScore}
                        </td>
                        <td style={{ fontSize: 12, color: "#666" }}>{r.reasons.join(" · ")}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <p>조건에 맞는 종목이 아직 없어요.</p>
              )}
            </div>
          ))}
        </>
      )}
    </div>
  );
}

export default RecommendPage;
