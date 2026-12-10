/**
 * Google 로그인 (OpenID Connect, 인증 코드 + PKCE). 보안 비밀은 서버(Lambda 환경 변수)에만 있다.
 *
 *   GET /auth/google/start      Google 로그인 화면으로 보낸다. state 와 PKCE 값을 짧은 쿠키(10분)에 담는다
 *   GET /auth/google/callback   Google 이 돌려보낸 코드로 토큰을 받아 이메일을 확인한다
 *     - 주인 이메일(OWNER_EMAILS)이면 주인, 초대 코드로 연결된 계정이면 그 사람 → 로그인 쿠키(rewind_key)
 *     - 처음 보는 계정이면 로그인시키지 않고 "초대 코드를 넣으면 연결된다"고 안내한다.
 *       그 계정 정보를 서명한 쿠키(10분)에 담아 두고, 그 사이 초대 코드를 넣으면 이 계정이 그 사람에 연결된다
 *
 * id_token 은 Google 토큰 엔드포인트에서 HTTPS 로 직접 받은 것이므로 서명 대신 iss·aud·exp·email_verified 를 확인한다
 * (OpenID Connect Core 3.1.3.7). 결과는 화면 주소의 #google=… 로 알려 준다.
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export const STATE_COOKIE = 'rewind_oauth';
export const PENDING_COOKIE = 'rewind_gpending';
const TEN_MIN = 600;
const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';

export const enabled = (config) => !!(config.googleClientId && config.googleClientSecret);

/** 서버 비밀로 서명한 짧은 값. 위조·변조를 막는다 */
export function sign(config, obj) {
  const body = Buffer.from(JSON.stringify(obj)).toString('base64url');
  return body + '.' + createHmac('sha256', config.appKey).update(body).digest('base64url');
}
export function unsign(config, value, now) {
  const [body, mac] = String(value || '').split('.');
  if (!body || !mac) return null;
  const want = createHmac('sha256', config.appKey).update(body).digest('base64url');
  if (mac.length !== want.length || !timingSafeEqual(Buffer.from(mac), Buffer.from(want))) return null;
  try { const o = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')); return o.exp > now ? o : null; } catch { return null; }
}

/** 이 요청이 들어온 주소 기준의 콜백 주소 (실서비스: https://orangedogg.com/english/…, 로컬: http://localhost:8787/…) */
export function redirectUri(req, config) {
  const proto = String(req.headers['x-forwarded-proto'] || 'http').split(',')[0].trim();
  return `${proto}://${req.headers.host}${config.basePath || ''}/auth/google/callback`;
}

export function start(req, config, now) {
  const state = randomBytes(16).toString('base64url'), verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const q = new URLSearchParams({
    client_id: config.googleClientId, redirect_uri: redirectUri(req, config), response_type: 'code',
    scope: 'openid email profile', state, code_challenge: challenge, code_challenge_method: 'S256', prompt: 'select_account',
  });
  return { location: `${AUTH_URL}?${q}`, cookie: sign(config, { state, verifier, exp: now + TEN_MIN * 1000 }) };
}

/** @returns {{ok: true, sub, email, name}} 또는 {{ok: false, reason}} */
export async function callback(req, config, query, stateCookie, now, fetchImpl = fetch) {
  const saved = unsign(config, stateCookie, now);
  if (query.get('error')) return { ok: false, reason: 'cancelled' };
  if (!saved || !query.get('state') || query.get('state') !== saved.state || !query.get('code')) return { ok: false, reason: 'state' };
  const res = await fetchImpl(TOKEN_URL, {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code: query.get('code'), client_id: config.googleClientId, client_secret: config.googleClientSecret,
      redirect_uri: redirectUri(req, config), grant_type: 'authorization_code', code_verifier: saved.verifier,
    }),
  });
  if (!res.ok) return { ok: false, reason: 'token' };
  const tok = await res.json().catch(() => null);
  let claims;
  try { claims = JSON.parse(Buffer.from(String(tok && tok.id_token).split('.')[1], 'base64url').toString('utf8')); } catch { return { ok: false, reason: 'token' }; }
  if (!['accounts.google.com', 'https://accounts.google.com'].includes(claims.iss) || claims.aud !== config.googleClientId || !(claims.exp * 1000 > now)) return { ok: false, reason: 'token' };
  if (!claims.sub || !claims.email || claims.email_verified !== true) return { ok: false, reason: 'unverified' };
  return { ok: true, sub: String(claims.sub), email: String(claims.email).toLowerCase(), name: String(claims.name || '') };
}
