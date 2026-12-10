/**
 * 뉘앙스 묶음: 같은 한국어 뜻을 가진 영어 표현들의 쓰임 차이를 익히는 별도 기능.
 * 단어장(표현 → 뜻)과 따로 저장하고, 진도도 따로 쌓는다. 학습 세션에는 섞이지 않는다.
 *
 *   NU/<묶음 ID>     { id, ko, note, members: [{ text, nuance_ko, example: { en, ko } }],
 *                     scenarios: [{ key, answer, situation_ko, en(빈칸은 [ ]), ko, why_ko }], createdAt, updatedAt }
 *   NUST#<uid>/<묶음 ID>   { st }   사람마다의 진도 (Core.applyResult 와 같은 모양)
 *
 * 퀴즈: 장면(상황 + 빈칸 문장)을 보고 묶음 안의 표현 중 가장 자연스러운 것을 고른다.
 * 묶음 ID 는 표현들을 정렬해 이은 것이라, 같은 표현들로 다시 등록하면 장면이 합쳐진다.
 */
import { Core } from '../shared/core.js';
import { InputError } from './service.mjs';

const MAX_MEMBERS = 5, MAX_SCENARIOS = 30;
const str = (v, max) => String(v == null ? '' : v).trim().slice(0, max);
export const NU_ID = /^nu-[a-z0-9-]{1,120}$/;

export function groupId(members) {
  return 'nu-' + members.map((m) => Core.slug(m.text)).sort().join('-').slice(0, 120);
}

/** 등록 내용을 검사하고 저장 모양으로. 장면의 정답은 묶음 안의 표현이어야 한다 */
export function normalize(raw) {
  const errors = [], warnings = [];
  if (!raw || typeof raw !== 'object') throw new InputError('본문이 비어 있습니다.');
  const ko = str(raw.ko, 40);
  if (!ko) throw new InputError('ko(한국어 뜻)가 필요합니다. 예: "합리적인"');
  const seen = new Set();
  const members = (Array.isArray(raw.members) ? raw.members : []).map((m) => m && {
    text: str(m.text, 80), nuance_ko: str(m.nuance_ko, 200),
    example: { en: str(m.example && m.example.en, 300), ko: str(m.example && m.example.ko, 300) },
  }).filter((m) => m && m.text && !seen.has(Core.normText(m.text)) && seen.add(Core.normText(m.text)));
  if (members.length < 2) throw new InputError('members 는 서로 다른 표현 2개 이상이어야 합니다.');
  if (members.length > MAX_MEMBERS) throw new InputError(`members 는 ${MAX_MEMBERS}개까지입니다.`);
  members.forEach((m) => { if (!m.nuance_ko) errors.push(`${m.text}: nuance_ko(뉘앙스 설명)가 없습니다.`); });
  if (errors.length) throw new InputError(errors.join(' '));
  const byText = new Map(members.map((m) => [Core.normText(m.text), m.text]));
  const scenarios = [];
  for (const sc of Array.isArray(raw.scenarios) ? raw.scenarios.slice(0, MAX_SCENARIOS) : []) {
    const answer = sc && byText.get(Core.normText(sc.answer));
    let en = str(sc && sc.en, 300);
    if (!answer) { warnings.push(`정답 "${str(sc && sc.answer, 40)}" 이 members 에 없어 그 장면은 넣지 않았습니다.`); continue; }
    en = Core.autoMark(en, answer);
    if (!Core.exFill(en)) { warnings.push(`"${en}": 빈칸으로 만들 [ ] 가 없어 넣지 않았습니다.`); continue; }
    scenarios.push({ key: Core.exKey(en), answer, situation_ko: str(sc.situation_ko, 200), en, ko: str(sc.ko, 300), why_ko: str(sc.why_ko, 300) });
  }
  const per = new Map(); scenarios.forEach((s) => per.set(s.answer, (per.get(s.answer) || 0) + 1));
  members.forEach((m) => { if (!per.get(m.text)) warnings.push(`${m.text}: 정답이 이 표현인 장면이 없습니다. 표현마다 장면 2개 이상을 권합니다.`); });
  return { group: { id: groupId(members), ko, note: str(raw.note, 400), members, scenarios }, warnings };
}

/** 등록. 같은 표현들의 묶음이 있으면 설명은 새 값으로, 장면은 더한다 */
export async function addNuance(store, raw, now = Date.now()) {
  const { group, warnings } = normalize(raw);
  const old = await store.getDoc('NU', group.id);
  let doc, status;
  if (old) {
    const keys = new Set(old.scenarios.map((s) => s.key));
    const scenarios = old.scenarios.concat(group.scenarios.filter((s) => !keys.has(s.key))).slice(-MAX_SCENARIOS);
    doc = { ...old, ko: group.ko, note: group.note || old.note, members: group.members, scenarios, updatedAt: now };
    status = 'merged';
  } else {
    doc = { ...group, createdAt: now, updatedAt: now };
    status = 'created';
  }
  if (!doc.scenarios.length) throw new InputError('퀴즈로 낼 장면(scenarios)이 하나도 없습니다. 표현마다 상황과 빈칸 문장을 2개 이상 넣어 주세요.');
  await store.putDoc('NU', doc.id, doc);
  return { id: doc.id, status, ko: doc.ko, members: doc.members.map((m) => m.text), scenarios: doc.scenarios.length, warnings };
}

/** 묶음 목록과 그 사람의 진도. 손님(uid 없음)은 주인의 진도를 본다(읽기 전용 화면과 같게) */
export async function listNuance(store, user) {
  const uid = user && user.uid ? user.uid : 'owner';
  const [groups, rows] = await Promise.all([store.listDocs('NU'), store.listDocs('NUST#' + uid)]);
  const st = new Map(rows.map((r) => [r.id, r.st]));
  return groups.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)).map((g) => ({ ...g, st: st.get(g.id) || null }));
}

export async function findNuance(store, query) {
  const q = Core.normText(query || '');
  return (await store.listDocs('NU')).filter((g) => !q || g.ko.includes(query.trim()) || g.members.some((m) => Core.normText(m.text).includes(q)))
    .map((g) => ({ id: g.id, ko: g.ko, members: g.members.map((m) => m.text), scenarios: g.scenarios.length }));
}

export async function patchProgress(store, user, id, st) {
  if (!NU_ID.test(id)) throw new InputError('묶음 ID가 올바르지 않습니다.');
  if (!(await store.getDoc('NU', id))) return null;
  if (!st || typeof st !== 'object' || !(st.h > 0 && st.h <= 400)) throw new InputError('st 가 올바르지 않습니다.');
  const clean = { h: st.h, last: Number(st.last) || null, intro: Number(st.intro) || null, seen: Math.max(0, st.seen | 0), right: Math.max(0, st.right | 0), wrong: Math.max(0, st.wrong | 0), recent: String(st.recent || '').replace(/[^01]/g, '').slice(-5), sq: 0 };
  await store.putDoc('NUST#' + user.uid, id, { id, st: clean });
  return clean;
}

export async function deleteNuance(store, id) {
  if (!NU_ID.test(id)) throw new InputError('묶음 ID가 올바르지 않습니다.');
  await store.deleteDoc('NU', id);
}
