import { useState, useEffect } from "react";
import {
  collection,
  addDoc,
  getDocs,
  doc,
  getDoc,
  deleteDoc,
  updateDoc,
  serverTimestamp,
} from "firebase/firestore";
import { db } from "../firebase";

const STOCK_TYPES = ["가치주", "턴어라운드", "고성장주"];

const SIGNAL_COLOR = { hold: "#2e9e44", takeProfit: "#6d5bd0", stopLoss: "#d64545" };
const SIGNAL_LABEL = { hold: "보유 유지", takeProfit: "🎯 익절 검토", stopLoss: "🚨 손절 검토" };

// ─── 매도/손절 신호 판정 (지금 있는 데이터로 가능한 것만) ────
function computeExitSignal(pledge, stock) {
  const reasons = [];
  let signal = "hold";

  if (!stock || stock.price == null) {
    return { signal: "hold", reasons: ["최신 시세 데이터가 아직 없어요."] };
  }

  const gainPct = ((stock.price - pledge.buyPrice) / pledge.buyPrice) * 100;

  // ─── 손절 체크 (익절보다 먼저 확인 - 리스크관리 우선) ───
  if (pledge.stopLossPrice && stock.price <= pledge.stopLossPrice) {
    signal = "stopLoss";
    reasons.push(`손절가(${pledge.stopLossPrice}) 도달 - 현재가 ${stock.price}`);
  }
  if (stock.bbPosition === "하단 이탈" && stock.adx != null && stock.adx >= 20) {
    signal = "stopLoss";
    reasons.push("볼린저밴드 하단 이탈 + ADX 강한 추세 (하락추세 강화 신호)");
  }

  // ─── 익절 체크 (손절 신호가 없을 때만) ───
  if (signal !== "stopLoss") {
    if (pledge.stockType === "가치주") {
      if (gainPct >= 30) {
        signal = "takeProfit";
        reasons.push(`목표수익률 도달 (+${gainPct.toFixed(1)}%)`);
      } else if (stock.gpmTrend === "하락") {
        signal = "takeProfit";
        reasons.push("매출총이익률(GPM) 추세가 꺾이고 있어요");
      }
    } else if (pledge.stockType === "고성장주") {
      const overheat =
        stock.rsi != null && stock.rsi >= 70 &&
        stock.cci != null && stock.cci >= 100 &&
        stock.macdSignal === "데드크로스" &&
        stock.obvTrend === "하락";
      if (overheat) {
        signal = "takeProfit";
        reasons.push("RSI 과열 + CCI 과열 + MACD 데드크로스 + OBV 하락 동시 발생");
      }
    } else if (pledge.stockType === "턴어라운드") {
      reasons.push("턴어라운드 종목은 시장 컨센서스 판별 로직이 아직 없어요. 직접 뉴스/공시를 확인해주세요.");
    }
  }

  if (reasons.length === 0) {
    reasons.push(`현재 수익률 ${gainPct >= 0 ? "+" : ""}${gainPct.toFixed(1)}% - 특별한 신호 없음`);
  }

  return { signal, reasons, gainPct };
}

function PledgePage() {
  const [pledges, setPledges] = useState([]);
  const [loading, setLoading] = useState(true);
  const [checking, setChecking] = useState({}); // ticker별 체크 중 상태
  const [signals, setSignals] = useState({}); // ticker별 계산된 신호

  const [form, setForm] = useState({
    market: "kr",
    ticker: "",
    name: "",
    buyPrice: "",
    targetPrice: "",
    stopLossPrice: "",
    stockType: "가치주",
    reason: "",
  });

  const loadPledges = async () => {
    setLoading(true);
    const snap = await getDocs(collection(db, "investmentPledges"));
    setPledges(snap.docs.map((d) => ({ id: d.id, ...d.data() })).filter((p) => p.status !== "closed"));
    setLoading(false);
  };

  useEffect(() => {
    loadPledges();
  }, []);

  const handleFormChange = (key, value) => {
    setForm((prev) => ({ ...prev, [key]: value }));
  };

  const handleAddPledge = async () => {
    if (!form.ticker.trim() || !form.buyPrice) {
      alert("티커랑 매수가는 꼭 입력해주세요.");
      return;
    }
    await addDoc(collection(db, "investmentPledges"), {
      market: form.market,
      ticker: form.ticker.trim(),
      name: form.name.trim(),
      buyPrice: Number(form.buyPrice),
      targetPrice: form.targetPrice ? Number(form.targetPrice) : null,
      stopLossPrice: form.stopLossPrice ? Number(form.stopLossPrice) : null,
      stockType: form.stockType,
      reason: form.reason,
      status: "holding",
      createdAt: serverTimestamp(),
    });
    setForm({
      market: "kr",
      ticker: "",
      name: "",
      buyPrice: "",
      targetPrice: "",
      stopLossPrice: "",
      stockType: "가치주",
      reason: "",
    });
    loadPledges();
  };

  const handleClosePledge = async (id) => {
    if (!confirm("이 서약서를 종료(청산 완료) 처리할까요?")) return;
    await updateDoc(doc(db, "investmentPledges", id), { status: "closed" });
    loadPledges();
  };

  const handleCheckSignal = async (pledge) => {
    setChecking((prev) => ({ ...prev, [pledge.id]: true }));
    try {
      const stockRef = doc(db, "stockData", `${pledge.market}_${pledge.ticker}`);
      const stockSnap = await getDoc(stockRef);
      const stock = stockSnap.exists() ? stockSnap.data() : null;
      const result = computeExitSignal(pledge, stock);
      setSignals((prev) => ({ ...prev, [pledge.id]: result }));
    } catch (e) {
      setSignals((prev) => ({ ...prev, [pledge.id]: { signal: "hold", reasons: [`오류: ${e.message}`] } }));
    }
    setChecking((prev) => ({ ...prev, [pledge.id]: false }));
  };

  return (
    <div>
      <h1>📜 나의 투자 서약서</h1>
      <p className="subtitle">
        매수할 때 "왜 샀는지"를 기록해두면, 주가가 흔들릴 때 이 화면이 그 다짐을 다시 보여줘요.
        감정적인 판단 대신 기계적인 원칙을 지키는 데 도움을 줄 거예요.
      </p>

      {/* ─── 새 서약서 작성 ─── */}
      <div className="card">
        <h2>새 서약서 작성</h2>
        <div className="row">
          <div className="field">
            <label className="field-label">시장</label>
            <select value={form.market} onChange={(e) => handleFormChange("market", e.target.value)}>
              <option value="kr">한국</option>
              <option value="us">미국</option>
            </select>
          </div>
          <div className="field">
            <label className="field-label">종목 티커</label>
            <input
              type="text"
              value={form.ticker}
              onChange={(e) => handleFormChange("ticker", e.target.value)}
              placeholder={form.market === "kr" ? "예: 005930" : "예: AAPL"}
            />
          </div>
          <div className="field">
            <label className="field-label">종목명 (선택)</label>
            <input
              type="text"
              value={form.name}
              onChange={(e) => handleFormChange("name", e.target.value)}
              placeholder="예: 삼성전자"
            />
          </div>
        </div>

        <div className="row">
          <div className="field">
            <label className="field-label">매수가</label>
            <input
              type="number"
              value={form.buyPrice}
              onChange={(e) => handleFormChange("buyPrice", e.target.value)}
            />
          </div>
          <div className="field">
            <label className="field-label">목표가 (선택)</label>
            <input
              type="number"
              value={form.targetPrice}
              onChange={(e) => handleFormChange("targetPrice", e.target.value)}
            />
          </div>
          <div className="field">
            <label className="field-label">손절가 (선택)</label>
            <input
              type="number"
              value={form.stopLossPrice}
              onChange={(e) => handleFormChange("stopLossPrice", e.target.value)}
            />
          </div>
        </div>

        <label className="field-label">기업 유형 (매도 시나리오 판단 기준)</label>
        <select value={form.stockType} onChange={(e) => handleFormChange("stockType", e.target.value)}>
          {STOCK_TYPES.map((t) => (
            <option key={t} value={t}>{t}</option>
          ))}
        </select>

        <label className="field-label">왜 샀는가? (매수 이유)</label>
        <textarea
          value={form.reason}
          onChange={(e) => handleFormChange("reason", e.target.value)}
          rows={3}
          style={{ width: "100%", padding: 10, borderRadius: 8, border: "1px solid #ccc", fontSize: 14 }}
          placeholder="예: 높은 매출총이익률을 5년째 유지 중이고, ROE 18%로 우량함. PER도 업종평균 대비 저평가."
        />

        <button onClick={handleAddPledge} style={{ marginTop: 14 }}>서약서 저장</button>
      </div>

      {/* ─── 보유중인 서약서 목록 ─── */}
      <div className="card">
        <h2>보유중인 서약서 ({pledges.length}건)</h2>
        {loading ? (
          <p>불러오는 중...</p>
        ) : pledges.length === 0 ? (
          <p>아직 작성된 서약서가 없어요.</p>
        ) : (
          pledges.map((p) => {
            const sig = signals[p.id];
            return (
              <div
                key={p.id}
                className="card"
                style={{
                  marginBottom: 12,
                  borderLeft: sig ? `6px solid ${SIGNAL_COLOR[sig.signal]}` : undefined,
                }}
              >
                <div className="page-header">
                  <div>
                    <h3 style={{ margin: 0 }}>
                      {p.name || p.ticker} ({p.ticker}) · {p.stockType}
                    </h3>
                    <p className="indicator-desc">
                      매수가 {p.buyPrice} / 목표가 {p.targetPrice ?? "-"} / 손절가 {p.stopLossPrice ?? "-"}
                    </p>
                  </div>
                  <div>
                    <button
                      className="secondary-btn"
                      onClick={() => handleCheckSignal(p)}
                      disabled={checking[p.id]}
                    >
                      {checking[p.id] ? "확인 중..." : "신호 확인"}
                    </button>
                    <button
                      className="secondary-btn"
                      style={{ marginLeft: 6 }}
                      onClick={() => handleClosePledge(p.id)}
                    >
                      청산 완료
                    </button>
                  </div>
                </div>

                {sig && (
                  <div
                    className="metric-explain"
                    style={{
                      borderLeftColor: SIGNAL_COLOR[sig.signal],
                      background: sig.signal === "hold" ? "#f7f6fc" : "#fff8ec",
                    }}
                  >
                    <strong style={{ color: SIGNAL_COLOR[sig.signal] }}>
                      {SIGNAL_LABEL[sig.signal]}
                    </strong>
                    <ul style={{ margin: "6px 0 0", paddingLeft: 18 }}>
                      {sig.reasons.map((r, i) => (
                        <li key={i}>{r}</li>
                      ))}
                    </ul>
                    {sig.signal !== "hold" && p.reason && (
                      <p style={{ marginTop: 10, fontStyle: "italic" }}>
                        📌 당신이 다짐했던 매수 이유: "{p.reason}"
                        <br />
                        원칙을 지킬 때인지, 근거가 여전히 유효한지 다시 한번 확인해보세요.
                      </p>
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}

export default PledgePage;
