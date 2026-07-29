import { getProfile } from "../data/investorProfiles";
import { getDailyTip } from "../data/dailyTips";
import EconomicDashboard from "../components/EconomicDashboard";

export default function HomePage({ profileId, navigate }) {
  const profile = getProfile(profileId);
  const dailyTip = getDailyTip();
  return (
    <div className="home-page">
      <EconomicDashboard navigate={navigate} />
      <section className="home-hero">
        <div>
          <span className="eyebrow">초보자를 위한 규칙 기반 투자</span>
          <h1>감이 아니라,<br />나에게 맞는 원칙으로.</h1>
          <p>설문으로 투자 성향을 찾고, 스크리너와 백테스트로 그 원칙을 직접 검증하세요.</p>
          <div className="hero-actions">
            <button className="primary-action" onClick={() => navigate("screener")}>맞춤 종목 찾기</button>
            <button className="secondary-action" onClick={() => navigate("portfolio-backtest")}>전략 검증하기</button>
          </div>
        </div>
        <article className="profile-spotlight" style={{ "--profile": profile.color }}>
          <span className="persona-icon">{profile.emoji}</span>
          <small>나의 투자 철학</small>
          <h2>{profile.name}</h2>
          <b>{profile.subtitle}</b>
          <p>{profile.summary}</p>
          <button onClick={() => navigate("settings")}>성향 설정 변경 →</button>
        </article>
      </section>

      <section className="daily-tip-card">
        <div>
          <span className="eyebrow">TODAY'S STORY · {dailyTip.category}</span>
          <h2>{dailyTip.title}</h2>
          <p>{dailyTip.summary}</p>
        </div>
        <aside><b>오늘의 한 줄</b><p>{dailyTip.lesson}</p><small>매일 자정에 새로운 이야기가 나옵니다.</small>
          <button onClick={() => navigate("stories")}>이야기 보관함 보기</button></aside>
      </section>

      <section className="starter-grid">
        <article>
          <span>01 · 이해하기</span>
          <h2>{profile.name}은 이렇게 투자해요</h2>
          <ul>{profile.method.map((item) => <li key={item}>{item}</li>)}</ul>
        </article>
        <article>
          <span>02 · 찾기</span>
          <h2>스크리너 활용법</h2>
          <ul>{profile.screener.map((item) => <li key={item}>{item}</li>)}</ul>
        </article>
        <article>
          <span>03 · 검증하기</span>
          <h2>추천 퀀트 설정</h2>
          <dl>
            <div><dt>전략</dt><dd>{profile.preset.strategy}</dd></div>
            <div><dt>리밸런싱</dt><dd>{profile.preset.rebalanceFrequency}</dd></div>
            <div><dt>종목 수</dt><dd>{profile.preset.topN}개</dd></div>
          </dl>
        </article>
      </section>

      <section className="trust-strip">
        <div><b>실제 데이터</b><span>가짜·랜덤 결과를 표시하지 않습니다.</span></div>
        <div><b>시점 데이터</b><span>공시가 알려진 이후에만 사용합니다.</span></div>
        <div><b>비용 반영</b><span>거래비용과 슬리피지를 계산합니다.</span></div>
      </section>
      <p className="investment-disclaimer">
        본 서비스는 학습과 정보 제공을 위한 도구이며 투자자문·투자권유가 아닙니다.
        모든 투자 판단과 손익의 책임은 이용자 본인에게 있습니다.
      </p>
    </div>
  );
}
