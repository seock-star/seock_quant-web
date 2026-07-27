import { useState } from "react";
import "./App.css";
import BacktestPage from "./pages/BacktestPage";
import CrisisPage from "./pages/CrisisPage";
import ScreenerPage from "./pages/ScreenerPage";
import BuyCheckpointPage from "./pages/BuyCheckpointPage";
import PledgePage from "./pages/PledgePage";
import RecommendPage from "./pages/RecommendPage";

const TABS = [
  { key: "backtest", label: "📊 백테스트", component: BacktestPage },
  { key: "crisis", label: "🚨 시장 위기 감지", component: CrisisPage },
  { key: "screener", label: "🔍 스크리너", component: ScreenerPage },
  { key: "checkpoint", label: "🛒 매수 검문소", component: BuyCheckpointPage },
  { key: "pledge", label: "📜 나의 서약서", component: PledgePage },
  { key: "recommend", label: "🎯 성향 추천", component: RecommendPage },
];

function App() {
  const [activeTab, setActiveTab] = useState("backtest");
  const ActiveComponent = TABS.find((t) => t.key === activeTab).component;

  return (
    <div className="app-shell">
      <nav className="tab-nav">
        {TABS.map((tab) => (
          <button
            key={tab.key}
            className={`tab-btn ${activeTab === tab.key ? "active" : ""}`}
            onClick={() => setActiveTab(tab.key)}
          >
            {tab.label}
          </button>
        ))}
      </nav>
      <div className="app-container">
        <ActiveComponent />
      </div>
    </div>
  );
}

export default App;
