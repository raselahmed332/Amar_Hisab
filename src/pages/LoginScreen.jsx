import { Icon } from "../ui/Icon.jsx";
import { useEffect, useState } from "react";
import { api } from "../api.js";
import { useToast } from "../components/Toast.jsx";
import {
  ensureOfflineCryptoKey,
  initializeOfflineCrypto,
  loadOfflineSessionSnapshot,
  validateOfflineCredential,
} from "../utils/offlineDb.js";
import { isNetworkOfflineError } from "../utils/syncEngine.js";

const REMEMBER_KEY = "hisab_remember_login";

// "Remember me" stores the USERNAME only. The PIN is never written to
// localStorage/sessionStorage: anything persisted there is readable by any
// script on the page and survives on a shared machine.
function loadRemembered() {
  const fallback = { username: "", remember: true };
  try {
    const raw = localStorage.getItem(REMEMBER_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) || {};
    // Drop any PIN written by an older build of the app. Deleting the key from
    // the parsed object is not enough - that object is a throwaway copy, so the
    // PIN would stay on disk until the next successful login. Write the
    // sanitised record back out, and remove the key outright if it held a PIN,
    // since a remembered PIN alone has no use.
    if (parsed.pin !== undefined) {
      if (parsed.username) {
        localStorage.setItem(REMEMBER_KEY, JSON.stringify({ username: parsed.username, remember: parsed.remember !== false }));
      } else {
        localStorage.removeItem(REMEMBER_KEY);
      }
    }
    return {
      username: typeof parsed.username === "string" ? parsed.username : "",
      remember: parsed.remember !== false,
    };
  } catch {
    return fallback;
  }
}

export default function LoginScreen({ onLogin, onReady }) {
  const remembered = loadRemembered();
  const [username, setUsername] = useState(remembered.username);
  const [password, setPassword] = useState("");
  const [remember, setRemember] = useState(remembered.remember);
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const toast = useToast();

  useEffect(() => {
    onReady?.();
  }, [onReady]);

  const handleLoginSubmit = (e) => {
    e.preventDefault();
    const normalizedUsername = username.trim();
    if (submitting) return;
    setSubmitting(true);
    api.login(normalizedUsername, password)
      .then((res) => {
        if (res.status === 'SUCCESS') {
          if (remember) {
            localStorage.setItem(REMEMBER_KEY, JSON.stringify({ username: normalizedUsername, remember: true }));
          } else {
            localStorage.removeItem(REMEMBER_KEY);
          }
          onLogin(res.user, res.token, password);
          return;
        }
        toast.error(res.message);
      })
      .catch(async (err) => {
        const message = String(err && err.message ? err.message : err);
        let offlineValid = false;
        try {
          // The credential record lives in a sensitive store and may be
          // encrypted with the per-install device key, so that key has to be
          // loaded before the verifier can be read.
          await ensureOfflineCryptoKey();
          offlineValid = await validateOfflineCredential(normalizedUsername, password);
        } catch {
          offlineValid = false;
        }
        if (offlineValid && (isNetworkOfflineError(err) || /timeout|সংযোগ|উত্তর দিতে/i.test(message))) {
          await initializeOfflineCrypto(normalizedUsername, password);
          const snapshot = await loadOfflineSessionSnapshot(normalizedUsername, password);
          const offlineUser = snapshot || {
            username: normalizedUsername,
            role: "USER",
            permissions: [],
            walletAccess: [],
            fullName: normalizedUsername,
          };
          if (remember) {
            localStorage.setItem(REMEMBER_KEY, JSON.stringify({ username: normalizedUsername, remember: true }));
          } else {
            localStorage.removeItem(REMEMBER_KEY);
          }
          onLogin(
            {
              username: offlineUser.username || normalizedUsername,
              role: offlineUser.role || "USER",
              permissions: Array.isArray(offlineUser.permissions) ? offlineUser.permissions : [],
              walletAccess: Array.isArray(offlineUser.walletAccess) ? offlineUser.walletAccess : [],
              fullName: offlineUser.fullName || offlineUser.username || normalizedUsername,
            },
            "offline-local-auth",
            password,
          );
          return;
        }
        toast.error(message || "Login failed");
      })
      .finally(() => setSubmitting(false));
  };

  return (
    <div
      className="min-h-screen flex items-center justify-center p-4"
      style={{
        background:
          "linear-gradient(150deg, var(--ah-header) 0%, var(--ah-header-2) 60%, #04120d 100%)",
      }}
    >
      <div className="w-full max-w-sm">
        <div
          className="rounded-3xl p-6"
          style={{
            background: "var(--ah-surface)",
            border: "1px solid var(--ah-border)",
            boxShadow: "var(--ah-shadow-lg)",
          }}
        >
          <div className="text-center mb-6">
            <div
              className="w-16 h-16 rounded-2xl flex items-center justify-center text-2xl mx-auto mb-3"
              style={{
                background: "linear-gradient(140deg, var(--ah-brand), var(--ah-header))",
                color: "#fff",
                boxShadow: "var(--ah-shadow-brand)",
              }}
            >
              <Icon name="wallet" />
            </div>
            <h2 className="text-xl font-bold text-ink">মাই পার্সোনাল হিসাব</h2>
            <p className="text-xs text-ink-3 mt-1">
              আপনার ব্যক্তিগত ও ফ্যামিলি আয়-ব্যয় ম্যানেজার
            </p>
          </div>

          <form onSubmit={handleLoginSubmit} className="space-y-4">
            <div>
              <label className="label">ইউজারনেম (Username)</label>
              <input
                type="text"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="Enter username"
                className="input"
                autoComplete="username"
                required
              />
            </div>
            <div>
              <label className="label">পাসওয়ার্ড (Password)</label>
              <div className="relative">
                <input
                  type={showPassword ? "text" : "password"}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="input pr-11"
                  placeholder="••••••••"
                  inputMode="text"
                  autoCapitalize="none"
                  spellCheck={false}
                  autoComplete="current-password"
                  required
                />
                <button
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  tabIndex={-1}
                  title={showPassword ? "পাসওয়ার্ড লুকান" : "পাসওয়ার্ড দেখান"}
                  className="absolute right-2 top-1/2 -translate-y-1/2 px-1.5 py-1 text-ink-3 hover:text-brand"
                >
                  <Icon name={showPassword ? "eye-off" : "eye"} className="text-sm" />
                </button>
              </div>
            </div>

            <label className="flex items-center gap-2 text-xs text-ink-2 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={remember}
                onChange={(e) => setRemember(e.target.checked)}
                className="w-4 h-4"
                style={{ accentColor: "var(--ah-brand)" }}
              />
              <span>
                <Icon name="bookmark" className="me-1 text-brand text-[12px]" />
                মনে রাখুন (Remember Username)
              </span>
            </label>

            <button
              type="submit"
              disabled={submitting}
              className="btn btn-primary btn-block"
            >
              {submitting ? (
                <>
                  <Icon name="loader-circle" /> লগইন হচ্ছে...
                </>
              ) : (
                <>
                  <Icon name="log-in" /> লগইন করুন (Login)
                </>
              )}
            </button>
          </form>
        </div>

        <p
          className="text-center text-[13px] mt-4"
          style={{ color: "var(--ah-header-text-2)" }}
        >
          আপনার তথ্য সুরক্ষিত ও সম্পূর্ণ আপনার নিয়ন্ত্রণে
        </p>
      </div>
    </div>
  );
}
