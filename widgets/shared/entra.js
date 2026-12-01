// Inloggning med Entra ID: auktoriseringskod med PKCE i ett popupfönster, utan bibliotek (npm fungerar inte här).
// Appregistreringen måste ha plattformen "Single-page application" med entra-callback.html som omdirigerings-URI,
// annars nekar Entra tokenutbytet från webbläsaren (CORS). Se README "Backend".
//
// Token sparas i sessionStorage: inloggningen gäller fliken, och Platsvy och widgetarna i den delar den.
// ponytail: popup och sessionStorage räcker för en prototyp. Tyst inloggning (iframe/SSO) → MSAL.js om det behövs.
import config from './config.js';

const KEY = 'arbete-token';
const authority = () => `https://login.microsoftonline.com/${config.tenantId}/oauth2/v2.0`;
const redirectUri = new URL('./entra-callback.html', import.meta.url).href;
const b64url = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const random = () => b64url(crypto.getRandomValues(new Uint8Array(32)));
const read = () => { try { return JSON.parse(sessionStorage.getItem(KEY)); } catch { return null; } };

export const needsSignIn = () => !!config.api && !config.devUser;
export const signedInAs = () => (config.devUser ?? read()?.user ?? null);
export function signOut() { sessionStorage.removeItem(KEY); }

// Giltig åtkomsttoken, eller null om man måste logga in. Förnyar tyst med refresh-token när det går.
export async function getToken() {
  if (config.devUser) return `dev:${config.devUser}`;
  const t = read();
  if (t?.expires > Date.now() + 60e3) return t.access;
  if (t?.refresh) {
    try { return (await exchange({ grant_type: 'refresh_token', refresh_token: t.refresh })).access; } catch { signOut(); }
  }
  return null;
}

// Måste anropas direkt i en klickhändelse, annars stoppas popupfönstret.
export function signIn() {
  const verifier = random(), state = random();
  const popup = window.open('about:blank', 'entra-login', 'width=500,height=640');
  if (!popup) return Promise.reject(new Error('The sign-in window was blocked. Allow pop-ups for this site.'));
  return crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)).then((hash) => {
    const q = new URLSearchParams({
      client_id: config.clientId, response_type: 'code', redirect_uri: redirectUri, response_mode: 'query',
      scope: `${config.scope} offline_access openid profile`, state, code_challenge: b64url(hash), code_challenge_method: 'S256',
    });
    popup.location.href = `${authority()}/authorize?${q}`;
    return new Promise((resolve, reject) => {
      // Svaret kommer från entra-callback.html, via opener.postMessage eller (om Entra kapat kopplingen) localStorage.
      const done = (search) => {
        removeEventListener('message', onMessage);
        removeEventListener('storage', onStorage);
        clearTimeout(timer);
        const r = new URLSearchParams(search);
        if (r.get('state') !== state) return reject(new Error('Sign-in failed (state did not match).'));
        if (r.get('error')) return reject(new Error(r.get('error_description') ?? r.get('error')));
        exchange({ grant_type: 'authorization_code', code: r.get('code'), redirect_uri: redirectUri, code_verifier: verifier }).then(resolve, reject);
      };
      const onMessage = (e) => { if (e.origin === location.origin && e.data?.entraCallback != null) done(e.data.entraCallback); };
      const onStorage = (e) => { if (e.key === 'arbete-auth-callback' && e.newValue) { localStorage.removeItem(e.key); done(e.newValue); } };
      addEventListener('message', onMessage);
      addEventListener('storage', onStorage);
      // popup.closed går inte att lita på: Entra kan koppla loss fönstret (COOP), och då ser det stängt ut direkt.
      const timer = setTimeout(() => { removeEventListener('message', onMessage); removeEventListener('storage', onStorage); reject(new Error('Sign-in timed out.')); }, 5 * 60e3);
    });
  });
}

async function exchange(params) {
  const res = await fetch(`${authority()}/token`, {
    method: 'POST',
    body: new URLSearchParams({ client_id: config.clientId, scope: `${config.scope} offline_access openid profile`, ...params }),
  });
  const r = await res.json();
  if (!res.ok) throw new Error(r.error_description ?? r.error ?? `Entra answered ${res.status}`);
  const claims = r.id_token ? JSON.parse(atob(r.id_token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))) : {};
  const t = { access: r.access_token, refresh: r.refresh_token ?? read()?.refresh, expires: Date.now() + r.expires_in * 1000, user: claims.preferred_username ?? read()?.user };
  sessionStorage.setItem(KEY, JSON.stringify(t));
  return t;
}
