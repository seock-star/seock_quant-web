import { useMemo, useState } from "react";
import {
  INVESTOR_PROFILES,
  SURVEY_QUESTIONS,
  matchInvestorProfiles,
} from "../data/investorProfiles";

export default function OnboardingPage({ onComplete, onSkip }) {
  const [step, setStep] = useState(0);
  const [answers, setAnswers] = useState({});
  const [results, setResults] = useState(null);
  const question = SURVEY_QUESTIONS[step];
  const progress = results ? 100 : (step / SURVEY_QUESTIONS.length) * 100;
  const answered = Object.keys(answers).length;
  const currentSelection = answers[question?.id];
  const ranked = useMemo(
    () => (results ? matchInvestorProfiles(answers) : []),
    [answers, results]
  );

  const choose = (score) => {
    const next = { ...answers, [question.id]: score };
    setAnswers(next);
    if (step === SURVEY_QUESTIONS.length - 1) setResults(true);
    else setTimeout(() => setStep((value) => value + 1), 120);
  };

  if (results) {
    const primary = ranked[0];
    return (
      <main className="onboarding-shell">
        <section className="survey-card result-card">
          <span className="brand-mark">QUANT START</span>
          <div className="persona-icon" style={{ background: `${primary.color}18` }}>
            {primary.emoji}
          </div>
          <p className="result-kicker">당신과 가장 가까운 투자 철학</p>
          <h1>{primary.name}</h1>
          <p className="result-subtitle">{primary.subtitle} · 적합도 {primary.match}%</p>
          <p className="result-summary">{primary.summary}</p>
          <div className="runner-ups">
            {ranked.slice(1, 4).map((profile) => (
              <div key={profile.id}>
                <span>{profile.emoji}</span>
                <b>{profile.name}</b>
                <small>{profile.match}%</small>
                <p>{profile.summary}</p>
              </div>
            ))}
          </div>
          <button className="primary-action" onClick={() => onComplete(primary.id, ranked)}>
            내 맞춤 대시보드 시작하기
          </button>
          <small className="educational-note">
            결과는 교육용 성향 분류이며 실제 인물의 조언·보증 또는 투자 권유가 아닙니다.
          </small>
        </section>
      </main>
    );
  }

  return (
    <main className="onboarding-shell">
      <section className="survey-card">
        <div className="survey-topline">
          <span className="brand-mark">QUANT START</span>
          <button className="text-button" onClick={onSkip}>나중에 하기</button>
        </div>
        <div className="progress-track"><span style={{ width: `${progress}%` }} /></div>
        <p className="question-count">{step + 1} / {SURVEY_QUESTIONS.length}</p>
        <h1>{question.text}</h1>
        <div className="answer-list">
          {question.options.map(([label, score]) => (
            <button
              key={label}
              className={currentSelection === score ? "selected" : ""}
              onClick={() => choose(score)}
            >
              <span>{label}</span><b>→</b>
            </button>
          ))}
        </div>
        <div className="survey-navigation">
          <button
            className="text-button"
            disabled={step === 0}
            onClick={() => setStep((value) => Math.max(0, value - 1))}
          >
            ← 이전
          </button>
          <small>{answered}개 답변 저장됨</small>
        </div>
        <div className="survey-profile-preview">
          <span>이 설문이 비교하는 투자 철학</span>
          <div>
            {INVESTOR_PROFILES.slice((step % 5) * 2, (step % 5) * 2 + 2).map((profile) => (
              <article key={profile.id}>
                <b>{profile.emoji} {profile.name}</b>
                <small>{profile.summary}</small>
              </article>
            ))}
          </div>
        </div>
      </section>
    </main>
  );
}
