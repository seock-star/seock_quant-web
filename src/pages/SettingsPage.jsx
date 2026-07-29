import { INVESTOR_PROFILES, getProfile } from "../data/investorProfiles";

export default function SettingsPage({ profileId, onChange, onRetake }) {
  const selected = getProfile(profileId);
  return (
    <div className="settings-page">
      <header className="simple-page-head">
        <span className="eyebrow">MY INVESTMENT STYLE</span>
        <h1>내 설정 변경</h1>
        <p>투자 경험과 상황이 달라지면 언제든 투자 철학을 바꿀 수 있습니다.</p>
      </header>
      <div className="profile-grid">
        {INVESTOR_PROFILES.map((profile) => (
          <button
            key={profile.id}
            className={`profile-choice ${profile.id === selected.id ? "active" : ""}`}
            onClick={() => onChange(profile.id)}
            style={{ "--profile": profile.color }}
          >
            <span>{profile.emoji}</span>
            <div>
              <b>{profile.name}</b>
              <small>{profile.subtitle}</small>
              <p>{profile.summary}</p>
            </div>
            {profile.id === selected.id && <em>현재 설정</em>}
          </button>
        ))}
      </div>
      <button className="secondary-action" onClick={onRetake}>12문항 설문 다시 하기</button>
      <p className="educational-note">
        인물명은 공개적으로 알려진 투자 철학을 쉽게 설명하기 위한 교육용 아키타입입니다.
      </p>
    </div>
  );
}
