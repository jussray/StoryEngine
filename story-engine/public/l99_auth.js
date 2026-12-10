(() => {
  const LEGACY_STORAGE_KEY = 'l99_api_key';
  let sessionPromise = null;

  function purgeLegacyBootstrapKey() {
    for (const storage of [window.sessionStorage, window.localStorage]) {
      try { storage.removeItem(LEGACY_STORAGE_KEY); } catch {}
    }
  }

  // Older builds persisted the bootstrap credential in web storage. Purge that
  // state immediately. New credentials remain in memory only long enough to be
  // exchanged for the server-issued HttpOnly SameSite session cookie.
  purgeLegacyBootstrapKey();

  const originalFetch = window.fetch.bind(window);

  async function currentSession() {
    const response = await originalFetch('/api/auth/me', {
      method: 'GET',
      credentials: 'same-origin',
      cache: 'no-store'
    });
    if (!response.ok) return null;
    return response.json().catch(() => null);
  }

  // A public visitor never receives a native credential prompt.
  // Only the intentional in-page sign-in flow may exchange an access key.
  async function establishSession() {
    const existing = await currentSession();
    if (existing?.authenticated) {
      purgeLegacyBootstrapKey();
      return existing;
    }
    const error = new Error('Sign in to continue creating.');
    error.code = 'AUTH_REQUIRED';
    throw error;
  }

  // Public account entry uses an explicit, styled sign-in form rather than
  // a browser prompt. The key is exchanged for an HttpOnly SameSite cookie
  // and is never saved in browser storage.
  async function signInWithAccessKey(entered) {
    const key = String(entered || '').trim();
    if (!key) throw new Error('Enter your access key.');
    try {
      const response = await originalFetch('/api/auth/session', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'x-api-key': key, 'Content-Type': 'application/json' },
        body: '{}'
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok || !payload.authenticated) throw new Error('Sign-in failed. Check your access key.');
      sessionPromise = Promise.resolve(payload);
      return payload;
    } finally {
      purgeLegacyBootstrapKey();
    }
  }

  async function signInWithEmail(email, password) {
    if (!document.querySelector('meta[name="storyengine-local-account-preview"], meta[name="storyengine-public-account-enabled"]')) {
      throw new Error('Email sign-in is not available here.');
    }
    const response = await originalFetch('/api/auth/public-account/login', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password })
    });
    if (response.status === 429) throw new Error('Too many attempts. Wait a minute and try again.');
    if (response.status === 401) throw new Error('Check your email and password and make sure your email is confirmed.');
    if (!response.ok) throw new Error('Email sign-in is unavailable. Try again later.');
    const session = await currentSession();
    if (!session?.authenticated || session.session?.role !== 'creator') {
      throw new Error('A creator session could not be verified.');
    }
    sessionPromise = Promise.resolve(session);
    return session;
  }

  function ensureSession() {
    if (!sessionPromise) {
      sessionPromise = establishSession().catch(error => {
        sessionPromise = null;
        throw error;
      });
    }
    return sessionPromise;
  }

  window.L99Auth = {
    ensureSession,
    signInWithAccessKey,
    signInWithEmail,
    signInWithKey: signInWithAccessKey,
    currentSession,
    async logout() {
      await originalFetch('/api/auth/logout', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: '{}'
      }).catch(() => null);
      sessionPromise = null;
      purgeLegacyBootstrapKey();
    }
  };

  window.fetch = async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input?.url || '';
    const sameOriginApi = url.startsWith('/api/') || url.startsWith(`${window.location.origin}/api/`);
    const authBootstrap = url.includes('/api/auth/session') || url.includes('/api/auth/me') || url.includes('/api/auth/logout');

    if (sameOriginApi && !authBootstrap) await ensureSession();

    return originalFetch(input, {
      ...init,
      credentials: init.credentials || 'same-origin'
    });
  };

  if (!document.querySelector('meta[name="storyengine-manual-auth"]')) {
    void ensureSession().catch(() => {});
  }
})();
