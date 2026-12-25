import { createContext, useCallback, useContext, useEffect, useRef, useState, ReactNode } from "react";
import { api, ApiError, errorMessage, Role, setUnauthorizedListener } from "./client";

interface AuthState {
  username: string | null;
  role: Role | null;
  mustChangePassword: boolean;
  loading: boolean;
  // Set when the first session check got no usable answer: we don't know
  // whether the user is logged in, which is not the same as logged out.
  loadError: string | null;
  retryLoad: () => void;
  sessionExpired: boolean;
  login: (username: string, password: string) => Promise<{ mfaRequired: boolean }>;
  viewerLogin: (username: string, password: string) => Promise<void>;
  verifyMfa: (code: string) => Promise<void>;
  logout: () => Promise<void>;
  completeFirstLogin: (username: string) => void;
}

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [username, setUsername] = useState<string | null>(null);
  const [role, setRole] = useState<Role | null>(null);
  const [mustChangePassword, setMustChangePassword] = useState(false);
  const [loading, setLoading] = useState(true);

  const [loadError, setLoadError] = useState<string | null>(null);
  const [sessionExpired, setSessionExpired] = useState(false);

  const clearUser = useCallback(() => {
    setUsername(null);
    setRole(null);
    setMustChangePassword(false);
  }, []);

  const loadUser = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const u = await api.get<{ username: string; role: Role; mustChangePassword: boolean }>("/auth/me");
      setUsername(u.username);
      setRole(u.role);
      setMustChangePassword(u.mustChangePassword);
    } catch (err) {
      clearUser();
      if (!(err instanceof ApiError && err.status === 401)) setLoadError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [clearUser]);

  useEffect(() => {
    loadUser();
  }, [loadUser]);

  // A session can end while a page is open (24h limit, password changed
  // elsewhere, viewer deleted). Any 401 triggers one check against /auth/me,
  // which only answers 401 when there is really no session left.
  const usernameRef = useRef(username);
  usernameRef.current = username;
  useEffect(() => {
    let checking = false;
    setUnauthorizedListener(async () => {
      if (checking || !usernameRef.current) return;
      checking = true;
      try {
        await api.get("/auth/me");
      } catch (err) {
        if (err instanceof ApiError && err.status === 401 && usernameRef.current) {
          clearUser();
          setSessionExpired(true);
        }
      } finally {
        checking = false;
      }
    });
    return () => setUnauthorizedListener(null);
  }, [clearUser]);

  async function login(u: string, p: string) {
    const res = await api.post<{ mfaRequired?: boolean; username?: string; mustChangePassword?: boolean }>(
      "/auth/login",
      { username: u, password: p }
    );
    if (res.mfaRequired) return { mfaRequired: true };
    setSessionExpired(false);
    setUsername(res.username!);
    setRole("admin");
    setMustChangePassword(res.mustChangePassword!);
    return { mfaRequired: false };
  }

  async function viewerLogin(u: string, p: string) {
    const res = await api.post<{ username: string }>("/auth/viewer-login", { username: u, password: p });
    setSessionExpired(false);
    setUsername(res.username);
    setRole("viewer");
    setMustChangePassword(false);
  }

  async function verifyMfa(code: string) {
    const res = await api.post<{ username: string; mustChangePassword: boolean }>("/auth/mfa/login", { code });
    setSessionExpired(false);
    setUsername(res.username);
    setRole("admin");
    setMustChangePassword(res.mustChangePassword);
  }

  async function logout() {
    await api.post("/auth/logout");
    clearUser();
  }

  function completeFirstLogin(newUsername: string) {
    setUsername(newUsername);
    setRole("admin");
    setMustChangePassword(false);
  }

  return (
    <AuthContext.Provider
      value={{
        username,
        role,
        mustChangePassword,
        loading,
        loadError,
        retryLoad: loadUser,
        sessionExpired,
        login,
        viewerLogin,
        verifyMfa,
        logout,
        completeFirstLogin,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used within AuthProvider");
  return ctx;
}

export { ApiError };
