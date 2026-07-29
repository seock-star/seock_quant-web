import { useState } from "react";
import {
  createUserWithEmailAndPassword,
  sendEmailVerification,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signOut,
} from "firebase/auth";
import { httpsCallable } from "firebase/functions";
import { auth, functions } from "../firebase";

const AUTH_ERROR_MESSAGES = {
  "auth/email-already-in-use": "이미 가입된 이메일입니다. 로그인하거나 비밀번호를 재설정해주세요.",
  "auth/invalid-credential": "이메일 또는 비밀번호가 올바르지 않습니다.",
  "auth/invalid-email": "이메일 형식을 확인해주세요.",
  "auth/missing-password": "비밀번호를 입력해주세요.",
  "auth/weak-password": "비밀번호는 6자 이상으로 만들어주세요.",
  "auth/too-many-requests": "요청이 너무 많습니다. 잠시 후 다시 시도해주세요.",
  "auth/network-request-failed": "네트워크 연결을 확인하고 다시 시도해주세요.",
  "auth/user-disabled": "사용이 중지된 계정입니다.",
  "auth/operation-not-allowed": "이메일 로그인이 아직 서버에서 활성화되지 않았습니다.",
};

function friendlyAuthError(error) {
  return (
    AUTH_ERROR_MESSAGES[error?.code] ||
    "처리 중 오류가 발생했습니다. 잠시 후 다시 시도해주세요."
  );
}

export default function AuthPage({ navigate, account }) {
  const [mode, setMode] = useState("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [consents, setConsents] = useState({
    terms: false,
    privacy: false,
    disclaimer: false,
  });
  const [status, setStatus] = useState({
    loading: false,
    error: "",
    success: "",
  });

  const normalizedEmail = email.trim().toLowerCase();
  const ready =
    normalizedEmail.length > 3 &&
    (mode === "reset" ||
      (password.length >= 6 &&
        (mode !== "signup" ||
          (password === confirmPassword &&
            Object.values(consents).every(Boolean)))));

  const changeMode = (nextMode) => {
    setMode(nextMode);
    setPassword("");
    setConfirmPassword("");
    setStatus({ loading: false, error: "", success: "" });
  };

  const submit = async (event) => {
    event.preventDefault();
    if (!ready) return;
    setStatus({ loading: true, error: "", success: "" });
    try {
      if (mode === "reset") {
        await sendPasswordResetEmail(auth, normalizedEmail);
        setStatus({
          loading: false,
          error: "",
          success: "비밀번호 재설정 메일을 보냈습니다. 메일함과 스팸함을 확인해주세요.",
        });
        return;
      }

      if (mode === "signup") {
        if (password !== confirmPassword) {
          setStatus({
            loading: false,
            error: "비밀번호 확인이 일치하지 않습니다.",
            success: "",
          });
          return;
        }
        const credential = await createUserWithEmailAndPassword(
          auth,
          normalizedEmail,
          password
        );
        const consent = {
          ...consents,
          version: "2026-07-28",
          acceptedAt: new Date().toISOString(),
        };
        localStorage.setItem("quantLegalConsent", JSON.stringify(consent));
        let profileId = "bogle";
        try {
          profileId =
            JSON.parse(localStorage.getItem("quantInvestorProfile") || "{}").id ||
            profileId;
        } catch {
          // A malformed local profile must not block account creation.
        }
        await httpsCallable(functions, "saveUserProfile")({
          profileId,
          consent,
        });
        await sendEmailVerification(credential.user).catch(() => {});
        setStatus({
          loading: false,
          error: "",
          success: "가입이 완료됐습니다. 이메일 인증 메일도 보냈어요.",
        });
      } else {
        await signInWithEmailAndPassword(auth, normalizedEmail, password);
        setStatus({
          loading: false,
          error: "",
          success: "로그인했습니다.",
        });
      }
    } catch (error) {
      setStatus({
        loading: false,
        error: friendlyAuthError(error),
        success: "",
      });
    }
  };

  const resendVerification = async () => {
    setStatus({ loading: true, error: "", success: "" });
    try {
      await sendEmailVerification(auth.currentUser);
      setStatus({
        loading: false,
        error: "",
        success: "인증 메일을 다시 보냈습니다.",
      });
    } catch (error) {
      setStatus({
        loading: false,
        error: friendlyAuthError(error),
        success: "",
      });
    }
  };

  if (account) {
    return (
      <div className="auth-page">
        <section className="auth-card">
          <span className="brand-mark">MY ACCOUNT</span>
          <h1>로그인되어 있습니다</h1>
          <p>{account.email}</p>
          <div className={`auth-verification ${account.emailVerified ? "verified" : ""}`}>
            <strong>{account.emailVerified ? "이메일 인증 완료" : "이메일 인증 대기"}</strong>
            <span>
              {account.emailVerified
                ? "계정 복구와 설정 동기화를 안전하게 사용할 수 있어요."
                : "메일함의 인증 링크를 눌러 계정 보호를 완료해주세요."}
            </span>
          </div>
          {status.error && <p className="form-error">{status.error}</p>}
          {status.success && <p className="form-success">{status.success}</p>}
          {!account.emailVerified && (
            <button
              className="secondary-action"
              disabled={status.loading}
              onClick={resendVerification}
            >
              인증 메일 다시 보내기
            </button>
          )}
          <button
            className="secondary-action"
            onClick={() => navigate("settings")}
          >
            투자 성향 설정
          </button>
          <button className="text-button" onClick={() => signOut(auth)}>
            로그아웃
          </button>
        </section>
      </div>
    );
  }

  return (
    <div className="auth-page">
      <form className="auth-card" onSubmit={submit}>
        <span className="brand-mark">QUANT START</span>
        <div className="auth-tabs" role="tablist" aria-label="계정 메뉴">
          <button
            type="button"
            className={mode === "signin" ? "active" : ""}
            onClick={() => changeMode("signin")}
          >
            로그인
          </button>
          <button
            type="button"
            className={mode === "signup" ? "active" : ""}
            onClick={() => changeMode("signup")}
          >
            회원가입
          </button>
        </div>
        <h1>
          {mode === "signup"
            ? "내 투자 설정을 안전하게 저장하세요"
            : mode === "reset"
              ? "비밀번호 재설정"
              : "다시 만나서 반가워요"}
        </h1>
        <p>
          {mode === "reset"
            ? "가입한 이메일로 비밀번호 재설정 링크를 보내드립니다."
            : "로그인하면 투자 성향과 스크리너 조건을 여러 기기에서 이어서 사용할 수 있습니다."}
        </p>
        <label>
          이메일
          <input
            type="email"
            required
            autoComplete="email"
            inputMode="email"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
          />
        </label>
        {mode !== "reset" && (
          <label>
            비밀번호
            <input
              type="password"
              required
              minLength="6"
              autoComplete={mode === "signup" ? "new-password" : "current-password"}
              value={password}
              onChange={(event) => setPassword(event.target.value)}
            />
          </label>
        )}
        {mode === "signup" && (
          <>
            <label>
              비밀번호 확인
              <input
                type="password"
                required
                minLength="6"
                autoComplete="new-password"
                value={confirmPassword}
                onChange={(event) => setConfirmPassword(event.target.value)}
              />
              {confirmPassword && password !== confirmPassword && (
                <small className="field-error">비밀번호가 일치하지 않습니다.</small>
              )}
            </label>
            <div className="consent-list">
              {[
                ["terms", "이용약관에 동의합니다.", "terms"],
                ["privacy", "개인정보처리방침에 동의합니다.", "privacy"],
                [
                  "disclaimer",
                  "투자 정보 이용 안내 및 면책조항을 확인했습니다.",
                  "disclaimer",
                ],
              ].map(([key, label, page]) => (
                <label key={key}>
                  <input
                    type="checkbox"
                    checked={consents[key]}
                    onChange={(event) =>
                      setConsents((current) => ({
                        ...current,
                        [key]: event.target.checked,
                      }))
                    }
                  />
                  <span>{label}</span>
                  <button type="button" onClick={() => navigate(page)}>
                    보기
                  </button>
                </label>
              ))}
            </div>
          </>
        )}
        {status.error && <p className="form-error">{status.error}</p>}
        {status.success && <p className="form-success">{status.success}</p>}
        <button className="primary-action" disabled={!ready || status.loading}>
          {status.loading
            ? "처리 중..."
            : mode === "signup"
              ? "동의하고 가입하기"
              : mode === "reset"
                ? "재설정 메일 보내기"
                : "로그인"}
        </button>
        {mode === "signin" && (
          <button
            type="button"
            className="text-button"
            onClick={() => changeMode("reset")}
          >
            비밀번호를 잊으셨나요?
          </button>
        )}
        {mode === "reset" && (
          <button
            type="button"
            className="text-button"
            onClick={() => changeMode("signin")}
          >
            로그인으로 돌아가기
          </button>
        )}
      </form>
    </div>
  );
}
