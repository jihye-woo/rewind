/** Google 로그인: 시작 → 콜백(가짜 토큰 서버) → 주인 / 연결 대기 → 초대 코드로 연결 → 다시 로그인 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { route } from '../server/http.mjs';
import { createMemoryStore } from '../server/store-memory.mjs';
import * as users from '../server/users.mjs';
import { assets } from '../dist/web-assets.mjs';

const NOW = Date.parse('2026-12-10T00:00:00Z');
const config = { appKey: 'app-key-123', mcpKey: 'mcp-456', publicRead: true, basePath: '/english',
  googleClientId: 'cid.apps.googleusercontent.com', googleClientSecret: 'shh', ownerEmails: ['owner@gmail.com'] };
const host = { host: 'orangedogg.com', 'x-forwarded-proto': 'https' };
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const idToken = (claims) => `${b64({ alg: 'RS256' })}.${b64({ iss: 'https://accounts.google.com', aud: config.googleClientId, exp: NOW / 1000 + 3600, email_verified: true, ...claims })}.sig`;

function setup(claims) {
  const calls = [];
  const fetch = async (url, init) => { calls.push({ url, body: new URLSearchParams(init.body) }); return { ok: true, json: async () => ({ id_token: idToken(claims()) }) }; };
  const deps = { store: createMemoryStore(), config, assets, now: () => NOW, fetch };
  const get = (path, { query = '', cookie = '' } = {}) => route({ method: 'GET', path, query, headers: { ...host, ...(cookie ? { cookie } : {}) } }, deps);
  const cookieVal = (res, name) => { const c = (res.cookies || []).find((x) => x.startsWith(name + '=')); return c ? c.split(';')[0].slice(name.length + 1) : null; };
  async function login() {
    const s = await get('/auth/google/start');
    assert.equal(s.status, 302);
    const u = new URL(s.headers.location), state = u.searchParams.get('state');
    const oauth = cookieVal(s, 'rewind_oauth');
    const cb = await get('/auth/google/callback', { query: `state=${state}&code=abc`, cookie: `rewind_oauth=${oauth}` });
    return { s, u, cb, oauth, state };
  }
  return { deps, get, login, calls, cookieVal };
}

test('시작: Google 로 보내고, 리디렉션 주소·PKCE·state 쿠키', async () => {
  const t = setup(() => ({}));
  const { s, u, oauth } = await t.login();
  assert.equal(u.origin + u.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
  assert.equal(u.searchParams.get('redirect_uri'), 'https://orangedogg.com/english/auth/google/callback');
  assert.equal(u.searchParams.get('scope'), 'openid email profile');
  assert.equal(u.searchParams.get('code_challenge_method'), 'S256');
  assert.match(s.cookies[0], /^rewind_oauth=.+; Path=\/english\/auth\/; Max-Age=600; HttpOnly; Secure; SameSite=Lax$/);
  // 토큰 교환에 같은 리디렉션 주소와, challenge 에 맞는 verifier 를 보낸다
  const body = t.calls[0].body;
  assert.equal(body.get('redirect_uri'), 'https://orangedogg.com/english/auth/google/callback');
  assert.equal(createHash('sha256').update(body.get('code_verifier')).digest('base64url'), u.searchParams.get('code_challenge'));
  assert.equal(body.get('client_secret'), 'shh');
  assert.ok(oauth);
});

test('주인 이메일이면 주인으로 로그인 쿠키', async () => {
  const t = setup(() => ({ sub: 's-owner', email: 'Owner@Gmail.com', name: '지혜' }));
  const { cb } = await t.login();
  assert.equal(cb.headers.location, '/english/#google=ok');
  const key = t.cookieVal(cb, 'rewind_key');
  assert.ok(key);
  const me = await route({ method: 'GET', path: '/api/me', headers: { cookie: 'rewind_key=' + key } }, t.deps);
  assert.equal(JSON.parse(me.body).role, 'owner');
});

test('처음 보는 계정 → 초대 코드로 연결 → 다음부터 Google 로그인만으로 친구', async () => {
  const t = setup(() => ({ sub: 's-friend', email: 'friend@gmail.com', name: '민수' }));
  let { cb } = await t.login();
  assert.equal(cb.headers.location, '/english/#google=unregistered');
  assert.equal(t.cookieVal(cb, 'rewind_key'), null, '로그인시키지 않는다');
  const pending = t.cookieVal(cb, 'rewind_gpending');
  const inv = await users.createInvite(t.deps.store, users.OWNER, { name: '민수' }, NOW);
  const r = await route({ method: 'POST', path: '/api/invites/redeem', headers: { cookie: 'rewind_gpending=' + pending }, body: JSON.stringify({ code: inv.code }) }, t.deps);
  assert.equal(JSON.parse(r.body).google, 'friend@gmail.com');
  assert.ok(r.cookies.some((c) => c.startsWith('rewind_gpending=;')), '연결 대기 쿠키를 지운다');
  // 다른 기기에서 Google 로 로그인 → 같은 사람
  ({ cb } = await t.login());
  assert.equal(cb.headers.location, '/english/#google=ok');
  const me = JSON.parse((await route({ method: 'GET', path: '/api/me', headers: { cookie: 'rewind_key=' + t.cookieVal(cb, 'rewind_key') } }, t.deps)).body);
  assert.deepEqual([me.role, me.name], ['friend', '민수']);
  // 접속을 끊으면 Google 로그인도 막힌다
  await users.revokeUser(t.deps.store, me.uid, NOW);
  ({ cb } = await t.login());
  assert.equal(cb.headers.location, '/english/#google=revoked');
});

test('막는 경우: state 불일치, 다른 앱의 토큰, 인증 안 된 이메일, 취소, 설정 없음, 위조한 연결 대기 쿠키', async () => {
  let t = setup(() => ({ sub: 'x', email: 'owner@gmail.com' }));
  const s = await t.get('/auth/google/start'), oauth = t.cookieVal(s, 'rewind_oauth');
  assert.equal((await t.get('/auth/google/callback', { query: 'state=forged&code=abc', cookie: `rewind_oauth=${oauth}` })).headers.location, '/english/#google=state');
  assert.equal((await t.get('/auth/google/callback', { query: 'error=access_denied' })).headers.location, '/english/#google=cancelled');
  t = setup(() => ({ sub: 'x', email: 'owner@gmail.com', aud: 'someone-else' }));
  assert.equal((await t.login()).cb.headers.location, '/english/#google=token');
  t = setup(() => ({ sub: 'x', email: 'owner@gmail.com', email_verified: false }));
  assert.equal((await t.login()).cb.headers.location, '/english/#google=unverified');
  const off = { ...t.deps, config: { ...config, googleClientId: '' } };
  assert.equal((await route({ method: 'GET', path: '/auth/google/start', headers: host }, off)).headers.location, '/english/#google=off');
  // 위조한 연결 대기 쿠키로는 아무 계정도 연결되지 않는다
  const inv = await users.createInvite(t.deps.store, users.OWNER, { name: 'x' }, NOW);
  const forged = Buffer.from(JSON.stringify({ sub: 'evil', email: 'e@x.com', exp: NOW + 1e6 })).toString('base64url') + '.bad';
  const r = await route({ method: 'POST', path: '/api/invites/redeem', headers: { cookie: 'rewind_gpending=' + forged }, body: JSON.stringify({ code: inv.code }) }, t.deps);
  assert.equal(JSON.parse(r.body).google, null);
  assert.equal(await t.deps.store.getDoc('GOOGLE', 'evil'), null);
});
