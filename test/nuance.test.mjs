/** 뉘앙스 묶음: 등록 검사, 다시 등록하면 장면을 합침, 사람별 진도, 손님, MCP */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { route } from '../server/http.mjs';
import { createMemoryStore } from '../server/store-memory.mjs';
import * as nuance from '../server/nuance.mjs';
import * as users from '../server/users.mjs';
import { InputError } from '../server/service.mjs';
import { assets } from '../dist/web-assets.mjs';

const NOW = Date.parse('2026-12-10T00:00:00Z');
export const REASONABLE = {
  ko: '합리적인', note: '가격·요구·판단이 납득할 만하면 reasonable, 감정보다 이성이면 rational, 현실적으로 현명하면 sensible.',
  members: [
    { text: 'reasonable', nuance_ko: '납득할 만한, 적정한', example: { en: 'a reasonable price', ko: '합리적인 가격' } },
    { text: 'rational', nuance_ko: '감정보다 이성에 근거한', example: { en: 'a rational decision', ko: '이성적인 결정' } },
    { text: 'sensible', nuance_ko: '현실적으로 봤을 때 현명한', example: { en: 'a sensible approach', ko: '현실적으로 타당한 접근법' } },
  ],
  scenarios: [
    { answer: 'reasonable', situation_ko: '회의에서 상대 제안에 동의하며', en: 'That sounds [reasonable] to me.', ko: '그 정도면 합리적인 것 같아요.', why_ko: '제안이 납득할 만하다는 뜻이라 reasonable.' },
    { answer: 'reasonable', situation_ko: '중고 거래 가격을 보고', en: "$200 is a [reasonable] price for that bike.", ko: '그 자전거에 200달러면 적정한 가격이야.', why_ko: '가격이 적정할 때는 reasonable.' },
    { answer: 'rational', situation_ko: '화가 난 동료를 진정시키며', en: "Let's take a breath and make a [rational] decision.", ko: '숨 좀 돌리고 이성적으로 결정하자.', why_ko: '감정이 아니라 이성에 근거한 결정이라 rational.' },
    { answer: 'sensible', situation_ko: '비 오는 날 등산 계획을 듣고', en: 'Bringing a raincoat is the [sensible] thing to do.', ko: '우비를 챙기는 게 현명하지.', why_ko: '현실적으로 현명한 행동이라 sensible.' },
    { answer: 'nope', en: 'x [y]', why_ko: '' },
  ],
};

test('등록: 정답이 표현 중 하나인 장면만, 경고와 함께', async () => {
  const store = createMemoryStore();
  const r = await nuance.addNuance(store, REASONABLE, NOW);
  assert.deepEqual([r.id, r.status, r.scenarios], ['nu-rational-reasonable-sensible', 'created', 4]);
  assert.match(r.warnings.join(' '), /"nope" 이 members 에 없어/);
  // 같은 표현들로 다시 등록하면 장면만 더해진다(같은 문장은 한 번)
  const r2 = await nuance.addNuance(store, { ...REASONABLE, scenarios: [REASONABLE.scenarios[0], { answer: 'sensible', en: 'It was a [sensible] choice.', why_ko: '현명한 선택' }] }, NOW + 1);
  assert.deepEqual([r2.id, r2.status, r2.scenarios], [r.id, 'merged', 5]);
  // 빈칸이 정답과 다르게 써 있어도 [ ] 를 붙인다
  const doc = await store.getDoc('NU', r.id);
  assert.ok(doc.scenarios.every((s) => /\[[^\]]+\]/.test(s.en)));
  await assert.rejects(nuance.addNuance(store, { ko: 'x', members: [{ text: 'a', nuance_ko: 'b' }], scenarios: [] }), InputError, '표현 2개 이상');
  await assert.rejects(nuance.addNuance(store, { ko: 'x', members: [{ text: 'a', nuance_ko: 'b' }, { text: 'c' }], scenarios: [] }), /nuance_ko/);
  await assert.rejects(nuance.addNuance(store, { ko: 'x', members: [{ text: 'a', nuance_ko: 'b' }, { text: 'c', nuance_ko: 'd' }], scenarios: [] }), /장면/);
});

test('API: 누구나 보고, 진도는 사람마다, 손님은 주인의 진도·쓰기 불가', async () => {
  const deps = { store: createMemoryStore(), config: { appKey: 'app', mcpKey: 'mcp', publicRead: true }, assets, now: () => NOW };
  const call = (method, path, key, body) => route({ method, path, headers: key ? { authorization: 'Bearer ' + key } : {}, body: body && JSON.stringify(body) }, deps);
  const { id } = await nuance.addNuance(deps.store, REASONABLE, NOW);
  const inv = await users.createInvite(deps.store, users.OWNER, { name: '민수' }, NOW), f = await users.redeemInvite(deps.store, inv.code, NOW);
  const st = { h: 2, last: NOW, intro: NOW, seen: 1, right: 1, wrong: 0, recent: '1', sq: 0 };
  assert.equal((await call('PATCH', '/api/nuance/' + id, 'app', { st })).status, 200);
  assert.equal(JSON.parse((await call('GET', '/api/nuance', 'app')).body).groups[0].st.right, 1);
  assert.equal(JSON.parse((await call('GET', '/api/nuance', f.token)).body).groups[0].st, null, '친구는 처음부터');
  const guest = JSON.parse((await call('GET', '/api/nuance')).body);
  assert.equal(guest.readOnly, true); assert.equal(guest.groups[0].st.right, 1, '손님은 주인의 진도를 본다');
  assert.equal((await call('PATCH', '/api/nuance/' + id, null, { st })).status, 401);
  assert.equal((await call('PATCH', '/api/nuance/nu-none', 'app', { st })).status, 404);
  assert.equal((await call('PATCH', '/api/nuance/' + id, 'app', { st: { h: -1 } })).status, 400);
  assert.equal((await call('DELETE', '/api/nuance/' + id, f.token)).status, 204);
  assert.equal(JSON.parse((await call('GET', '/api/nuance', 'app')).body).groups.length, 0);
});

test('MCP: add_nuance, find_nuance', async () => {
  const deps = { store: createMemoryStore(), config: { appKey: 'app', mcpKey: 'mcp', publicRead: true }, assets, now: () => NOW };
  const rpc = async (name, args) => JSON.parse((await route({ method: 'POST', path: '/mcp/mcp', headers: {}, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) }, deps)).body).result;
  const r = await rpc('add_nuance', REASONABLE);
  assert.match(r.content[0].text, /"합리적인" \(reasonable \/ rational \/ sensible\) 새로 만듦 · 장면 4개/);
  assert.deepEqual((await rpc('find_nuance', { query: 'sensible' })).structuredContent.groups.map((g) => g.ko), ['합리적인']);
  assert.deepEqual((await rpc('find_nuance', { query: '합리' })).structuredContent.groups.length, 1);
});
