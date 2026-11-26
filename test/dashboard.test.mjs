// Tests the dashboard resolver logic with Forge storage and Confluence faked in memory.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';

const store = new Map();
const editors = new Set(['lead-1']);
const json = (body) => ({ ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) });

mock.module('@forge/kvs', {
  namedExports: {
    WhereConditions: { beginsWith: (p) => ({ beginsWith: p }) },
    kvs: {
      get: async (k) => structuredClone(store.get(k)),
      set: async (k, v) => { store.set(k, structuredClone(v)); },
      // Minimal query fake: prefix filter + cursor paging, like the real API.
      query: () => {
        const state = { prefix: '', limit: 10, after: 0 };
        const q = {
          where: (_f, cond) => { state.prefix = cond.beginsWith; return q; },
          limit: (n) => { state.limit = n; return q; },
          cursor: (c) => { state.after = Number(c); return q; },
          getMany: async () => {
            const all = [...store.entries()].filter(([k]) => k.startsWith(state.prefix)).sort();
            const page = all.slice(state.after, state.after + state.limit);
            const next = state.after + state.limit < all.length ? String(state.after + state.limit) : undefined;
            return { results: page.map(([key, value]) => ({ key, value: structuredClone(value) })), nextCursor: next };
          },
        };
        return q;
      },
    },
  },
});
mock.module('@forge/api', {
  defaultExport: {
    asUser: () => ({
      requestConfluence: async (path, init) => {
        if (path.includes('/permission/check')) return json({ hasPermission: editors.has(JSON.parse(init.body).subject.identifier) });
        return json({ results: [{ id: '1', key: 'MSD', homepageId: '42' }] });
      },
    }),
  },
  namedExports: { route: (s, ...v) => s.reduce((a, p, i) => a + p + (i < v.length ? v[i] : ''), '') },
});
// Mirror the real package shape (CommonJS: the class sits on .default) so the interop code is tested.
mock.module('@forge/resolver', {
  defaultExport: { default: class { define() {} getDefinitions() { return {}; } } },
});

const { registerQuestions, startQuiz, submitAnswer } = await import('../src/index.js');
const { buildDashboard } = await import('../src/resolver.js');

const levels = ['very easy', 'easy', 'medium', 'hard', 'very hard'];
const batch = (topic) => JSON.stringify(Array.from({ length: 10 }, (_, i) => ({
  topic, difficulty: levels[i % 5], question: `${topic} q${i}?`, options: ['a', 'b', 'c', 'd'], answerIndex: 0,
})));

test('team lead sees every new hire of this space, with per-topic mastery', async () => {
  const lead = { principal: { accountId: 'lead-1' } };
  await registerQuestions({ spaceKey: 'MSD', mode: 'replace', questionsJson: batch('Stack') }, lead);
  await registerQuestions({ spaceKey: 'MSD', questionsJson: batch('Compliance') }, lead);

  // hire-1 always answers A (= correct), hire-2 always answers B (= wrong)
  for (const [id, choice] of [['hire-1', 'A'], ['hire-2', 'B']]) {
    const ctx = { principal: { accountId: id } };
    let r = await startQuiz({ spaceKey: 'MSD' }, ctx);
    for (let i = 0; i < 6 && !r.finished; i++) r = await submitAnswer({ choice }, ctx);
  }
  // a session for another space must not leak into this dashboard
  store.set('session:other-1', { spaceKey: 'XYZ', posteriors: {}, asked: [], answers: [] });

  const d = await buildDashboard('MSD', 'lead-1');
  assert.equal(d.allowed, true);
  assert.equal(d.bank.totalQuestions, 20);
  assert.deepEqual(d.learners.map((l) => l.accountId).sort(), ['hire-1', 'hire-2']);
  const h1 = d.learners.find((l) => l.accountId === 'hire-1');
  const h2 = d.learners.find((l) => l.accountId === 'hire-2');
  assert.ok(h1.correct > 0 && h2.correct === 0);
  for (const t of ['Stack', 'Compliance']) {
    if (h1.topics[t] && h2.topics[t]) assert.ok(h1.topics[t].mastery > h2.topics[t].mastery);
  }
  assert.equal(d.topicAverages.length, 2);
  assert.ok(d.topicAverages.every((t) => t.questions === 10));
});

test('a new hire cannot open the dashboard', async () => {
  const d = await buildDashboard('MSD', 'hire-1');
  assert.equal(d.allowed, false);
  assert.equal(d.learners, undefined, 'no results are returned');
});
