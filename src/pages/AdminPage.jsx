import { useEffect, useState } from "react";
import { httpsCallable } from "firebase/functions";
import { functions } from "../firebase";

const STATUS_LABEL = {
  pending: "대기",
  running: "실행 중",
  complete: "완료",
  failed: "실패",
  unavailable: "수집 불가",
};

function StatusGroup({ title, values = {} }) {
  return (
    <article className="admin-status-card">
      <h3>{title}</h3>
      <div>
        {Object.entries(values).map(([status, count]) => (
          <span key={status}>
            <b>{count}</b>
            <small>{STATUS_LABEL[status] || status}</small>
          </span>
        ))}
      </div>
    </article>
  );
}

function formatRunTime(value) {
  if (!value) return "-";
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "-"
    : date.toLocaleString("ko-KR", { timeZone: "Asia/Seoul" });
}

export default function AdminPage() {
  const [overview, setOverview] = useState(null);
  const [error, setError] = useState("");
  const [running, setRunning] = useState("");
  const [message, setMessage] = useState("");

  const load = async () => {
    setError("");
    try {
      const response = await httpsCallable(functions, "getAdminOverview")({});
      setOverview(response.data);
    } catch (loadError) {
      setError(loadError.message);
    }
  };

  useEffect(() => {
    const timer = window.setTimeout(load, 0);
    return () => window.clearTimeout(timer);
  }, []);

  const run = async (operation, payload = {}) => {
    setRunning(operation);
    setMessage("");
    try {
      const response = await httpsCallable(functions, "runAdminOperation", {
        timeout: 540000,
      })({ operation, ...payload });
      setMessage(JSON.stringify(response.data, null, 2));
      await load();
    } catch (runError) {
      setMessage(runError.message);
    } finally {
      setRunning("");
    }
  };

  const stopAllScheduled = () =>
    run("set_cost_controls", {
      pauseAllScheduled: true,
      enabledJobs: [],
      reason: "관리자 긴급 중단",
    });

  const resumeKrIndustryOnly = () =>
    run("set_cost_controls", {
      pauseAllScheduled: false,
      enabledJobs: ["scheduledKrIndustrySync"],
      reason: "한국 업종 동기화만 소량 재개",
    });

  const resumeUsInitialSafely = () => {
    if (
      !window.confirm(
        "한국 업종 배치의 48시간 비용·오류 점검을 마쳤나요?\n" +
          "확인하면 한국 업종 작업은 멈추고 미국 초기 배치만 " +
          "회당 10종목·하루 100종목 상한으로 실행됩니다."
      )
    ) {
      return;
    }
    run("configure_us_initial", {
      enable: true,
      batchSize: 10,
      dailyLimit: 100,
    });
  };

  const controls = overview?.costControls;
  const krBatch = overview?.batchOperations?.krIndustry;

  return (
    <div className="admin-page">
      <header className="simple-page-head">
        <span className="eyebrow">OPERATIONS CONSOLE</span>
        <h1>관리자 운영 화면</h1>
        <p>
          장시간 수집 작업과 비용 안전장치를 확인합니다. 실행 버튼은 관리자
          권한이 있는 로그인 사용자에게만 동작합니다.
        </p>
      </header>

      {error && <div className="admin-error">{error}</div>}
      {overview && (
        <>
          <section className="admin-metrics">
            <article>
              <span>사용자 프로필</span>
              <b>{overview.users}</b>
            </article>
            <article>
              <span>유니버스 종목</span>
              <b>{overview.universe?.uniqueTickerCount || 0}</b>
            </article>
            <article>
              <span>월별 스냅샷</span>
              <b>{overview.universe?.snapshotCount || 0}</b>
            </article>
            <article>
              <span>공식 확인 대기</span>
              <b>{overview.lifecycleCandidates}</b>
            </article>
          </section>

          <section className="admin-status-grid">
            <StatusGroup title="과거 가격 백필" values={overview.price} />
            <StatusGroup title="공시 스냅샷 백필" values={overview.fundamental} />
          </section>

          <section className="admin-system-card">
            <div>
              <span>App Check 강제</span>
              <b>{overview.appCheckEnforced ? "ON" : "준비됨 · 아직 OFF"}</b>
            </div>
            <div>
              <span>공식 상장폐지 API</span>
              <b>{overview.officialLifecycleApi}</b>
            </div>
            <div>
              <span>마지막 유니버스</span>
              <b>{overview.universe?.lastObservedDate || "-"}</b>
            </div>
          </section>

          <section className="admin-control-panel" aria-labelledby="batch-control-title">
            <div className="admin-control-heading">
              <div>
                <span className="eyebrow">COST SAFETY</span>
                <h2 id="batch-control-title">정기 배치 안전 제어</h2>
              </div>
              <span
                className={`admin-control-state ${
                  controls?.pauseAllScheduled ? "is-paused" : "is-running"
                }`}
              >
                {controls?.pauseAllScheduled ? "전체 정지" : "제한 실행"}
              </span>
            </div>
            <dl className="admin-control-facts">
              <div>
                <dt>허용 작업</dt>
                <dd>{controls?.enabledJobs?.join(", ") || "없음"}</dd>
              </div>
              <div>
                <dt>설정 출처</dt>
                <dd>{controls?.source || "-"}</dd>
              </div>
              <div>
                <dt>환경 킬 스위치</dt>
                <dd>{controls?.environmentHardPause ? "ON" : "OFF"}</dd>
              </div>
            </dl>
            <div className="admin-safety-actions">
              <button
                className="danger"
                disabled={Boolean(running)}
                onClick={stopAllScheduled}
              >
                {running === "set_cost_controls"
                  ? "설정 반영 중…"
                  : "모든 정기 작업 즉시 중단"}
              </button>
              <button
                disabled={Boolean(running) || controls?.environmentHardPause}
                onClick={resumeKrIndustryOnly}
              >
                한국 업종 동기화만 재개
              </button>
              <button
                disabled={Boolean(running) || controls?.environmentHardPause}
                onClick={resumeUsInitialSafely}
              >
                미국 초기 배치 10/100 재개
              </button>
            </div>
            <p className="admin-control-note">
              재개 시 한국 업종 작업만 하루 한 번, 회당 최대 20종목으로
              실행됩니다. 연속 실패나 높은 실패율이 감지되면 자동으로 다시
              중단됩니다.
            </p>
          </section>

          <section className="admin-control-panel" aria-labelledby="kr-batch-title">
            <div className="admin-control-heading">
              <div>
                <span className="eyebrow">KR INDUSTRY</span>
                <h2 id="kr-batch-title">한국 업종 수집 상태</h2>
              </div>
              <span className="admin-control-state">
                {krBatch?.status || "not_started"}
              </span>
            </div>
            <dl className="admin-control-facts">
              <div>
                <dt>재시도 대기</dt>
                <dd>{krBatch?.retryQueueCount || 0}건</dd>
              </div>
              <div>
                <dt>Dead letter</dt>
                <dd>{krBatch?.deadLetterCount || 0}건</dd>
              </div>
              <div>
                <dt>연속 실패 배치</dt>
                <dd>{krBatch?.consecutiveFailureRuns || 0}회</dd>
              </div>
              <div>
                <dt>최근 성공률</dt>
                <dd>
                  {krBatch?.lastRunMetrics?.successRatePct == null
                    ? "-"
                    : `${krBatch.lastRunMetrics.successRatePct}%`}
                </dd>
              </div>
              <div>
                <dt>최근 외부 호출</dt>
                <dd>{krBatch?.lastRunMetrics?.externalCalls ?? "-"}회</dd>
              </div>
              <div>
                <dt>최근 실행시간</dt>
                <dd>
                  {krBatch?.lastRunMetrics?.durationMs == null
                    ? "-"
                    : `${(
                        krBatch.lastRunMetrics.durationMs / 1000
                      ).toFixed(1)}초`}
                </dd>
              </div>
            </dl>
          </section>

          {overview.batchOperations?.recentRuns?.length > 0 && (
            <section className="admin-run-table-wrap">
              <h2>최근 정기 배치 실행</h2>
              <div className="admin-run-table-scroll">
                <table className="admin-run-table">
                  <thead>
                    <tr>
                      <th>작업</th>
                      <th>상태</th>
                      <th>완료 시각</th>
                      <th>실행시간</th>
                      <th>예상 GB-초</th>
                    </tr>
                  </thead>
                  <tbody>
                    {overview.batchOperations.recentRuns.map((runItem) => (
                      <tr key={runItem.id}>
                        <td>{runItem.taskName}</td>
                        <td>{runItem.status}</td>
                        <td>{formatRunTime(runItem.finishedAt)}</td>
                        <td>{(Number(runItem.durationMs || 0) / 1000).toFixed(1)}초</td>
                        <td>{runItem.estimatedGbSeconds ?? "-"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          <section className="admin-actions">
            <button disabled={Boolean(running)} onClick={() => run("process_backfill")}>
              {running === "process_backfill" ? "실행 중…" : "백필 1건 실행"}
            </button>
            <button disabled={Boolean(running)} onClick={() => run("sync_lifecycles")}>
              {running === "sync_lifecycles"
                ? "동기화 중…"
                : "공식 상장폐지일 동기화"}
            </button>
            <button
              disabled={Boolean(running)}
              onClick={() => run("materialize_memberships")}
            >
              {running === "materialize_memberships"
                ? "갱신 중…"
                : "편입 구간 다시 생성"}
            </button>
            <button
              disabled={Boolean(running)}
              onClick={() => run("refresh_economic_dashboard")}
            >
              {running === "refresh_economic_dashboard"
                ? "경제 날씨 갱신 중…"
                : "경제 날씨·일정 1회 갱신"}
            </button>
            <button disabled={Boolean(running)} onClick={load}>
              상태 새로고침
            </button>
          </section>

          {message && <pre className="admin-message">{message}</pre>}
        </>
      )}
    </div>
  );
}
