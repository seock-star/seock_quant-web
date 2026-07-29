import { useEffect, useState } from "react";
import { cachedCallable } from "../utils/callableCache";
import TermHelp from "./TermHelp";

const MARKET_LABELS = { kr: "한국", us: "미국" };
const STATUS_LABELS = { safe: "안정", caution: "주의", danger: "위험" };

function formatKoreaTime(value) {
  if (!value) return "시간 미정";
  return new Intl.DateTimeFormat("ko-KR", {
    timeZone: "Asia/Seoul",
    month: "numeric",
    day: "numeric",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(value));
}

function formatRemaining(value, now) {
  if (!now) return "계산 중";
  const milliseconds = new Date(value).getTime() - now;
  if (milliseconds <= 0) return "발표 완료";
  const hours = Math.floor(milliseconds / 3_600_000);
  const days = Math.floor(hours / 24);
  if (days > 0) return `${days}일 ${hours % 24}시간 전`;
  if (hours > 0) return `${hours}시간 전`;
  return `${Math.max(1, Math.ceil(milliseconds / 60_000))}분 전`;
}

function WeatherCard({ market, data, navigate }) {
  if (!data?.available) {
    return (
      <article className="economic-weather-card unavailable">
        <div><span className="weather-icon" aria-hidden="true">—</span>
          <div><small>{MARKET_LABELS[market]} 경제 날씨</small><h3>데이터 준비 중</h3></div>
        </div>
        <p>안정적으로 확인된 지표가 아직 충분하지 않습니다.</p>
      </article>
    );
  }
  const deltaText = data.delta == null
    ? "첫 관측"
    : `${data.delta > 0 ? "+" : ""}${data.delta.toFixed(1)}점`;
  return (
    <article className={`economic-weather-card ${data.weather.level}`}>
      <div className="weather-card-heading">
        <span className="weather-icon" aria-hidden="true">{data.weather.icon}</span>
        <div>
          <small>{MARKET_LABELS[market]} 경제 날씨</small>
          <h3>{data.weather.label}</h3>
        </div>
        <strong aria-label={`위험 점수 ${data.score}점`}>{data.score}<small>/100</small></strong>
      </div>
      <div className="weather-meta">
        <span>직전 관측 대비 {deltaText}</span>
        <span>데이터 확보 {data.coveragePct}%</span>
        {data.delayed && <b>일부 데이터 지연</b>}
      </div>
      <ul className="weather-drivers">
        {data.drivers?.map((driver) => (
          <li key={driver.key}>
            <span>{driver.label}</span>
            <b className={driver.status}>{STATUS_LABELS[driver.status]}</b>
            <small>{Number(driver.value).toLocaleString("ko-KR", { maximumFractionDigits: 2 })}</small>
          </li>
        ))}
      </ul>
      <footer>
        <small>기준 {data.latestDataDate || data.asOf?.slice(0, 10) || "확인 중"}</small>
        <button onClick={() => navigate("crisis")}>시장 위기 상세 보기</button>
      </footer>
    </article>
  );
}

function EconomicCalendar({ calendar, now }) {
  const events = calendar?.events || [];
  return (
    <section className="home-economic-calendar" aria-labelledby="economic-calendar-title">
      <header>
        <div>
          <span className="eyebrow">WEEKLY ECONOMIC CALENDAR</span>
          <h2 id="economic-calendar-title">이번 주 주요 경제 일정</h2>
        </div>
        <small>표시 시간: 한국 표준시(KST)</small>
      </header>
      {events.length === 0 ? (
        <div className="economic-calendar-empty">
          이번 주에 캐시된 주요 발표가 없거나 공식 일정을 갱신 중입니다.
        </div>
      ) : (
        <div className="economic-calendar-list">
          {events.slice(0, 10).map((event) => (
            <article key={event.id} className={event.status}>
              <div>
                <span className={`country-badge ${event.country.toLowerCase()}`}>
                  {event.country}
                </span>
                <b>{event.name}</b>
                <em className={`importance ${event.importance}`}>
                  {event.importance === "high" ? "중요" : "보통"}
                </em>
              </div>
              <time dateTime={event.scheduledAt}>
                {formatKoreaTime(event.scheduledAt)}
                {event.timePrecision === "standard" ? " (통상 시각)" : event.timePrecision === "derived" ? " (규칙 기반)" : ""}
              </time>
              <dl>
                <div><dt>이전</dt><dd>{event.previous ?? "—"}</dd></div>
                <div><dt>예상</dt><dd>{event.estimate ?? "—"}</dd></div>
                <div><dt>실제</dt><dd>{event.actual ?? "—"}</dd></div>
              </dl>
              <footer>
                <span>{formatRemaining(event.scheduledAt, now)}</span>
                <a href={event.sourceUrl} target="_blank" rel="noreferrer">
                  {event.source}
                </a>
              </footer>
            </article>
          ))}
        </div>
      )}
    </section>
  );
}

export default function EconomicDashboard({ navigate }) {
  const [dashboard, setDashboard] = useState(null);
  const [state, setState] = useState("loading");
  const [now, setNow] = useState(0);

  useEffect(() => {
    cachedCallable(
      "getEconomicDashboard",
      {},
      { ttlMs: 15 * 60 * 1000, persist: true }
    )
      .then((data) => {
        setDashboard(data);
        setState(data.available ? "ready" : "unavailable");
      })
      .catch(() => setState("error"));
  }, []);

  useEffect(() => {
    const initialTimer = window.setTimeout(() => setNow(Date.now()), 0);
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => {
      window.clearTimeout(initialTimer);
      window.clearInterval(timer);
    };
  }, []);

  const refreshMessage = dashboard?.refreshedAt
    ? new Intl.DateTimeFormat("ko-KR", {
        timeZone: "Asia/Seoul",
        dateStyle: "short",
        timeStyle: "short",
      }).format(new Date(dashboard.refreshedAt))
    : null;

  if (state === "loading") {
    return <section className="economic-dashboard-state" role="status">오늘의 경제 날씨를 불러오는 중입니다.</section>;
  }
  if (state === "error") {
    return <section className="economic-dashboard-state error" role="alert">경제 날씨 캐시를 불러오지 못했습니다. 기존 투자 기능은 정상적으로 사용할 수 있습니다.</section>;
  }
  return (
    <section className="home-economic-dashboard" aria-labelledby="economic-weather-title">
      <header className="economic-dashboard-header">
        <div>
          <span className="eyebrow">TODAY&apos;S ECONOMIC WEATHER</span>
          <h2 id="economic-weather-title">오늘의 경제 날씨</h2>
          <p>
            시장 상승·하락 예측이 아니라 현재 위험 환경을 요약합니다.{" "}
            <TermHelp
              term="경제 날씨"
              description="관측 가능한 시장 위험 지표를 가중 평균한 설명용 요약입니다. 매수·매도 신호가 아닙니다."
            />
          </p>
        </div>
        {refreshMessage && <small>캐시 갱신 {refreshMessage}</small>}
      </header>
      <div className="economic-weather-grid">
        <WeatherCard market="kr" data={dashboard?.krWeather} navigate={navigate} />
        <WeatherCard market="us" data={dashboard?.usWeather} navigate={navigate} />
      </div>
      <p className="economic-weather-disclaimer">
        날씨 아이콘은 시장 위험 신호의 설명용 요약이며 투자 조언이나 수익률 예측이 아닙니다.
      </p>
      <EconomicCalendar calendar={dashboard?.calendar} now={now} />
    </section>
  );
}
