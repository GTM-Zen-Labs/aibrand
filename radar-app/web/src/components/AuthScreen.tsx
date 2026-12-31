import { useState, type FormEvent } from "react";
import {
  auth,
  createUserWithEmailAndPassword,
  isFirebaseConfigured,
  signInWithEmailAndPassword
} from "../lib/firebase";
import { LanguageSwitch, useLocale, type LocaleMessages } from "../locales";

function mapFirebaseError(err: unknown, t: LocaleMessages): string {
  const e = err as { code?: string; message?: string };
  switch (e?.code) {
    case "auth/invalid-email":
      return t.auth.errors.invalidEmail;
    case "auth/user-not-found":
    case "auth/wrong-password":
    case "auth/invalid-credential":
      return t.auth.errors.invalidCredential;
    case "auth/email-already-in-use":
      return t.auth.errors.emailInUse;
    case "auth/weak-password":
      return t.auth.errors.weakPassword;
    default:
      return e?.message || t.auth.errors.generic;
  }
}

export function AuthScreen() {
  const { t } = useLocale();
  const [isSignUp, setIsSignUp] = useState(false);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!isFirebaseConfigured) {
      setError(t.auth.errors.notConfigured);
      return;
    }
    setError(null);
    setLoading(true);
    try {
      if (isSignUp) {
        await createUserWithEmailAndPassword(auth, email.trim(), password);
      } else {
        await signInWithEmailAndPassword(auth, email.trim(), password);
      }
    } catch (err) {
      setError(mapFirebaseError(err, t));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="auth-screen">
      <div className="auth-card">
        <div>
          <div className="auth-head">
            <h1>Radar App</h1>
            <LanguageSwitch />
          </div>
          <p className="auth-subtitle">
            {isSignUp ? t.auth.signUpSubtitle : t.auth.signInSubtitle}
          </p>
        </div>

        {!isFirebaseConfigured && (
          <div className="auth-error">{t.auth.configMissing}</div>
        )}

        {error && <div className="auth-error">{error}</div>}

        <form onSubmit={(e) => void handleSubmit(e)} className="auth-form">
          <label className="field-stack field-label">
            {t.auth.emailLabel}
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder={t.auth.emailPlaceholder}
              autoComplete="email"
              required
              autoFocus
            />
          </label>
          <label className="field-stack field-label">
            {t.auth.passwordLabel}
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••••"
              autoComplete={isSignUp ? "new-password" : "current-password"}
              required
            />
          </label>
          <button
            type="submit"
            className="btn-primary"
            disabled={loading || !isFirebaseConfigured}
          >
            {loading
              ? t.auth.processing
              : isSignUp
                ? t.auth.signUpBtn
                : t.auth.signInBtn}
          </button>
        </form>

        <div className="auth-toggle">
          {isSignUp ? t.auth.hasAccount : t.auth.noAccount}{" "}
          <button
            type="button"
            className="link-btn"
            onClick={() => {
              setIsSignUp((prev) => !prev);
              setError(null);
            }}
          >
            {isSignUp ? t.auth.switchToSignIn : t.auth.switchToSignUp}
          </button>
        </div>
      </div>
    </div>
  );
}
