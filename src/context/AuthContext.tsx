import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import {
  User,
  getRedirectResult,
  onAuthStateChanged,
  signInWithPopup,
  signInWithRedirect,
  signOut as fbSignOut,
} from 'firebase/auth';
import { auth, googleAuthProvider } from '../lib/firebase';

export interface DbUserProfile {
  id: number;
  uid: string;
  email: string;
  displayName: string;
  role: 'admin' | 'user';
}

interface AuthContextValue {
  firebaseUser: User | null;
  dbUser: DbUserProfile | null;
  loading: boolean;
  isAdmin: boolean;
  authError: string | null;
  signInWithGoogle: () => Promise<void>;
  loginWithAdminPassword: (email: string, password: string) => Promise<{ ok: boolean; error?: string }>;
  claimAdminPassword: (email: string, password: string) => Promise<{ ok: boolean; error?: string }>;
  signOut: () => Promise<void>;
  getAuthToken: () => Promise<string | null>;
  authFetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [dbUser, setDbUser] = useState<DbUserProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [authError, setAuthError] = useState<string | null>(null);
  // Sessão de admin persistente até o próprio admin terminar.
  const adminTokenRef = useRef<string | null>(null);

  const ADMIN_TOKEN_KEY = 'vp-admin-token';
  const ADMIN_USER_KEY = 'vp-admin-user';

  const persistAdmin = (token: string | null, user: DbUserProfile | null) => {
    adminTokenRef.current = token;
    try {
      if (token) localStorage.setItem(ADMIN_TOKEN_KEY, token); else localStorage.removeItem(ADMIN_TOKEN_KEY);
      if (user) localStorage.setItem(ADMIN_USER_KEY, JSON.stringify(user)); else localStorage.removeItem(ADMIN_USER_KEY);
    } catch { /* ignore */ }
  };

  const syncUserWithBackend = useCallback(async (user: User | null) => {
    if (!user) {
      // Não deslogar admin por falta de Firebase; sessão de admin persiste.
      if (!adminTokenRef.current) setDbUser(null);
      return;
    }
    try {
      const token = await user.getIdToken();
      const resp = await fetch('/api/auth/me', {
        headers: {
          Authorization: `Bearer ${token}`,
        },
      });
      if (resp.ok) {
        const data = (await resp.json()) as { user: DbUserProfile };
        setDbUser(data.user);
        setAuthError(null);
      } else if (!adminTokenRef.current) {
        setDbUser(null);
      }
    } catch (err) {
      console.error('Failed to sync user profile:', err);
    }
  }, []);

  useEffect(() => {
    // Restaurar sessão de admin persistente
    try {
      const t = localStorage.getItem(ADMIN_TOKEN_KEY);
      const u = localStorage.getItem(ADMIN_USER_KEY);
      if (t) adminTokenRef.current = t;
      if (t && u) {
        const parsed = JSON.parse(u) as DbUserProfile;
        setDbUser(parsed);
      }
    } catch { /* ignore */ }

    getRedirectResult(auth)
      .then((res) => {
        if (res?.user) {
          return syncUserWithBackend(res.user);
        }
      })
      .catch(() => {});

    const unsubscribe = onAuthStateChanged(auth, async (user) => {
      setFirebaseUser(user);
      await syncUserWithBackend(user);
      setLoading(false);
    });
    return () => unsubscribe();
  }, [syncUserWithBackend]);

  const signInWithGoogle = useCallback(async () => {
    setAuthError(null);
    try {
      const cred = await signInWithPopup(auth, googleAuthProvider);
      await syncUserWithBackend(cred.user);
    } catch (err: unknown) {
      const code = (err as { code?: string } | null)?.code || '';
      if (
        code === 'auth/popup-blocked' ||
        code === 'auth/operation-not-supported-in-this-environment'
      ) {
        try {
          await signInWithRedirect(auth, googleAuthProvider);
          return;
        } catch (redirErr) {
          const rMsg =
            redirErr instanceof Error
              ? redirErr.message
              : 'Não foi possível abrir o login Google.';
          setAuthError(rMsg);
          return;
        }
      }
      const msg =
        code === 'auth/popup-closed-by-user'
          ? 'A janela de login Google foi fechada antes de concluir.'
          : code === 'auth/unauthorized-domain'
            ? 'Este domínio precisa de estar autorizado no Firebase Authentication.'
            : err instanceof Error
              ? err.message
              : 'Erro ao iniciar sessão com Google.';
      setAuthError(msg);
    }
  }, [syncUserWithBackend]);

  const loginWithAdminPassword = useCallback(
    async (email: string, password: string) => {
      setAuthError(null);
      try {
        const resp = await fetch('/api/auth/admin-login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, password }),
        });
        const data = await resp.json();
        if (!resp.ok) {
          const msg = data.error || 'Credenciais inválidas.';
          setAuthError(msg);
          return { ok: false, error: msg };
        }
        adminTokenRef.current = data.token;
        setDbUser(data.user);
        persistAdmin(data.token, data.user);
        return { ok: true };
      } catch {
        const msg = 'Erro de ligação ao autenticar.';
        setAuthError(msg);
        return { ok: false, error: msg };
      }
    },
    []
  );

  const claimAdminPassword = useCallback(
    async (email: string, password: string) => {
      setAuthError(null);
      try {
        const resp = await fetch('/api/auth/admin-claim', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, password }),
        });
        const data = await resp.json();
        if (!resp.ok) {
          const msg = data.error || 'Erro ao definir palavra-passe.';
          setAuthError(msg);
          return { ok: false, error: msg };
        }
        adminTokenRef.current = data.token;
        setDbUser(data.user);
        persistAdmin(data.token, data.user);
        return { ok: true };
      } catch {
        const msg = 'Erro de ligação ao configurar acesso.';
        setAuthError(msg);
        return { ok: false, error: msg };
      }
    },
    []
  );

  const signOut = useCallback(async () => {
    adminTokenRef.current = null;
    persistAdmin(null, null);
    if (auth.currentUser) {
      await fbSignOut(auth);
    }
    setDbUser(null);
    setAuthError(null);
  }, []);

  const getAuthToken = useCallback(async (): Promise<string | null> => {
    if (adminTokenRef.current) {
      return adminTokenRef.current;
    }
    if (auth.currentUser) {
      return await auth.currentUser.getIdToken();
    }
    return null;
  }, []);

  const authFetch = useCallback(
    async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const headers = new Headers(init.headers);
      const token = await getAuthToken();
      if (token) {
        headers.set('Authorization', `Bearer ${token}`);
      }
      const resp = await fetch(input, { ...init, headers });
      const urlStr = typeof input === 'string' ? input : input.toString();
      if (resp.status === 401 && urlStr.includes('/api/admin/')) {
        // Não deslogar à força; só a sessão persistente + 'Sair' termina.
        setAuthError('Sessão administrativa expirada. Entre novamente para continuar.');
      }
      return resp;
    },
    [getAuthToken]
  );

  return (
    <AuthContext.Provider
      value={{
        firebaseUser,
        dbUser,
        loading,
        isAdmin: dbUser?.role === 'admin',
        authError,
        signInWithGoogle,
        loginWithAdminPassword,
        claimAdminPassword,
        signOut,
        getAuthToken,
        authFetch,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
