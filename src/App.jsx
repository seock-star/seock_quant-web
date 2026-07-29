import { lazy, Suspense, useEffect, useState } from "react";
import { onAuthStateChanged } from "firebase/auth";
import { httpsCallable } from "firebase/functions";
import "./App.css";
import { auth, functions } from "./firebase";
import { PAGE_GUIDES } from "./data/pageGuides";

const HomePage = lazy(() => import("./pages/HomePage"));
const OnboardingPage = lazy(() => import("./pages/OnboardingPage"));
const SettingsPage = lazy(() => import("./pages/SettingsPage"));
const AuthPage = lazy(() => import("./pages/AuthPage"));
const LegalPage = lazy(() => import("./pages/LegalPage"));
const AdminPage = lazy(() => import("./pages/AdminPage"));
const BacktestPage = lazy(() => import("./pages/BacktestPage"));
const CrisisPage = lazy(() => import("./pages/CrisisPage"));
const ScreenerPage = lazy(() => import("./pages/ScreenerPage"));
const BuyCheckpointPage = lazy(() => import("./pages/BuyCheckpointPage"));
const PortfolioBacktestPage = lazy(() => import("./pages/PortfolioBacktestPage"));
const StoriesPage = lazy(() => import("./pages/StoriesPage"));
const PageGuideModal = lazy(() => import("./components/PageGuideModal"));

const MAIN_NAV = [
  ["home", "홈"],
  ["screener", "종목 스크리너"],
  ["portfolio-backtest", "포트폴리오 백테스트"],
  ["backtest", "단일종목 백테스트"],
  ["crisis", "시장 위기"],
  ["checkpoint", "매수 체크"],
];

const PAGES = {
  home: HomePage,
  screener: ScreenerPage,
  "portfolio-backtest": PortfolioBacktestPage,
  backtest: BacktestPage,
  crisis: CrisisPage,
  checkpoint: BuyCheckpointPage,
  settings: SettingsPage,
  account: AuthPage,
  disclaimer: LegalPage,
  privacy: LegalPage,
  terms: LegalPage,
  sources: LegalPage,
  admin: AdminPage,
  stories: StoriesPage,
};

function PageLoading() {
  return (
    <div className="page-loading" role="status" aria-live="polite">
      <span aria-hidden="true" />
      페이지를 불러오는 중입니다.
    </div>
  );
}

function storedProfile() {
  try {
    return JSON.parse(localStorage.getItem("quantInvestorProfile") || "null");
  } catch {
    return null;
  }
}

export default function App() {
  const initial = storedProfile();
  const [profile, setProfile] = useState(initial);
  const [showSurvey, setShowSurvey] = useState(
    !initial && !window.location.hash.startsWith("#screener=")
  );
  const [activePage, setActivePage] = useState(
    () => window.location.hash.startsWith("#screener=") ? "screener" : "home"
  );
  const [account, setAccount] = useState(null);
  const [isAdmin, setIsAdmin] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);
  const ActivePage = PAGES[activePage] || HomePage;

  useEffect(() => {
    window.scrollTo({ top: 0, behavior: "smooth" });
  }, [activePage]);

  useEffect(() => onAuthStateChanged(auth, async (user) => {
    setAccount(user);
    if (!user) {
      setIsAdmin(false);
      return;
    }
    const token = await user.getIdTokenResult();
    setIsAdmin(token.claims.admin === true);
    try {
      const response = await httpsCallable(functions, "getUserProfile")({});
      if (response.data.profile?.profileId) {
        const next = {
          id: response.data.profile.profileId,
          updatedAt: response.data.profile.updatedAt,
        };
        localStorage.setItem("quantInvestorProfile", JSON.stringify(next));
        setProfile(next);
        setShowSurvey(false);
      }
    } catch {
      // Local profile remains available when the network is offline.
    }
  }), []);

  const saveProfile = (id, matches = null) => {
    const next = { id, matches, updatedAt: new Date().toISOString() };
    localStorage.setItem("quantInvestorProfile", JSON.stringify(next));
    setProfile(next);
    setShowSurvey(false);
    setActivePage("home");
    if (auth.currentUser) {
      let consent = {};
      try {
        consent = JSON.parse(localStorage.getItem("quantLegalConsent") || "{}");
      } catch { /* noop */ }
      httpsCallable(functions, "saveUserProfile")({
        profileId: id,
        consent,
      }).catch(() => {});
    }
  };

  if (showSurvey) {
    return (
      <Suspense fallback={<PageLoading />}>
        <OnboardingPage
          onComplete={saveProfile}
          onSkip={() => saveProfile("bogle")}
        />
      </Suspense>
    );
  }

  const navigate = (page) => setActivePage(page);
  const pageProps =
    activePage === "home"
      ? { profileId: profile?.id, navigate }
      : activePage === "settings"
        ? {
            profileId: profile?.id,
            onChange: (id) => saveProfile(id),
            onRetake: () => setShowSurvey(true),
          }
        : activePage === "account"
          ? { navigate, account }
          : ["disclaimer", "privacy", "terms", "sources"].includes(activePage)
            ? { type: activePage }
            : {};

  return (
    <div className="app-shell">
      <header className="site-header">
        <button className="site-logo" onClick={() => navigate("home")}>
          <span>Q</span><b>Quant Start</b>
        </button>
        <nav className="main-navigation" aria-label="주요 메뉴">
          {MAIN_NAV.map(([key, label]) => (
            <button
              key={key}
              className={activePage === key ? "active" : ""}
              onClick={() => navigate(key)}
            >
              {label}
            </button>
          ))}
        </nav>
        <div className="header-actions">
          {PAGE_GUIDES[activePage] && (
            <button
              className="guide-open-button"
              onClick={() => setGuideOpen(true)}
              aria-label="현재 페이지 가이드 열기"
            >
              <span className="guide-label-desktop">페이지 가이드</span>
              <span className="guide-label-mobile">가이드</span>
            </button>
          )}
          <button onClick={() => navigate("settings")}>내 설정</button>
          {isAdmin && <button onClick={() => navigate("admin")}>관리</button>}
          <button className="account-button" onClick={() => navigate("account")}>
            {account ? "내 계정" : "로그인"}
          </button>
        </div>
      </header>
      <main className="site-content">
        <Suspense fallback={<PageLoading />}>
          <ActivePage {...pageProps} />
        </Suspense>
      </main>
      <footer className="site-footer">
        <div><b>Quant Start</b><p>초보자를 위한 데이터 기반 투자 학습 도구</p></div>
        <nav>
          <button onClick={() => navigate("disclaimer")}>면책조항</button>
          <button onClick={() => navigate("privacy")}>개인정보처리방침</button>
          <button onClick={() => navigate("terms")}>이용약관</button>
          <button onClick={() => navigate("sources")}>데이터 출처</button>
        </nav>
        <p>데이터 제공: FRED · Finnhub · 공공데이터포털 · OpenDART · KIS · KRX/KODEX</p>
        <small>투자 조언이 아니며 모든 투자 판단과 책임은 이용자 본인에게 있습니다.</small>
      </footer>
      {guideOpen && (
        <Suspense fallback={null}>
          <PageGuideModal
            key={activePage}
            guide={PAGE_GUIDES[activePage]}
            onClose={() => setGuideOpen(false)}
          />
        </Suspense>
      )}
    </div>
  );
}
