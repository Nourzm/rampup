// Tests the question-bank batching in src/index.js with Forge storage replaced by an in-memory map.
// Run with: node --test --experimental-test-module-mocks "test/*.test.mjs"
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';

const store = new Map();
mock.module('@forge/kvs', {
  namedExports: {
    kvs: {
      get: async (k) => structuredClone(store.get(k)),
      set: async (k, v) => { store.set(k, structuredClone(v)); },
    },
  },
});
// Fake Confluence: one space "MD" with homepage 42; `editors` decides who passes the permission check.
const editors = new Set(['lead-1']);
const calls = [];
const json = (body) => ({ ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) });
mock.module('@forge/api', {
  defaultExport: {
    asUser: () => ({
      requestConfluence: async (path, init) => {
        calls.push(path);
        if (path.includes('/permission/check')) {
          const { subject } = JSON.parse(init.body);
          return json({ hasPermission: editors.has(subject.identifier) });
        }
        if (path.includes('/wiki/api/v2/spaces?keys=')) return json({ results: [{ id: '1', key: 'MD', homepageId: '42' }] });
        if (path.includes('/pages?')) {
          return json({
            _links: { base: 'https://site.test/wiki' },
            results: [
              { title: 'Deploy guide', _links: { webui: '/p/1' }, body: { storage: { value: '<p>Use blue-green deploys.</p>' } } },
              { title: 'Template - Meeting notes', _links: { webui: '/p/2' }, body: { storage: { value: '<p>Date:</p>' } } },
            ],
          });
        }
        return json({ results: [] });
      },
    }),
  },
  // route is a tagged template: rebuild the string so the fake can inspect the path
  namedExports: { route: (s, ...v) => s.reduce((a, p, i) => a + p + (i < v.length ? v[i] : ''), '') },
});
const lead = { principal: { accountId: 'lead-1' } };
const newHire = { principal: { accountId: 'hire-1' } };

const { registerQuestions, startQuiz, submitAnswer, TARGET_PER_TOPIC } = await import('../src/index.js');

const levels = ['very easy', 'easy', 'medium', 'hard', 'very hard'];
const batch = (topic, n, offset = 0) => JSON.stringify(Array.from({ length: n }, (_, i) => ({
  topic,
  difficulty: levels[i % 5],
  question: `${topic} question ${i + offset}?`,
  options: ['a', 'b', 'c', 'd'],
  answerIndex: i % 4,
  sourceTitle: `${topic} page`,
  sourceUrl: `https://example.test/${encodeURIComponent(topic)}`,
})));

test('batches accumulate per topic and report what is still missing', async () => {
  store.clear();
  let r = await registerQuestions({ spaceKey: 'MD', mode: 'replace', questionsJson: batch('Deploys', 12) }, lead);
  assert.equal(r.added, 12);
  assert.deepEqual(r.topicsNeedingMore, []);

  r = await registerQuestions({ spaceKey: 'MD', questionsJson: batch('On-call', 6) }, lead);
  assert.equal(r.totalInBank, 18);
  assert.deepEqual(r.topicsNeedingMore, [{ topic: 'On-call', have: 6, need: TARGET_PER_TOPIC - 6 }]);

  r = await registerQuestions({ spaceKey: 'MD', mode: 'append', questionsJson: batch('On-call', 5, 6) }, lead);
  assert.equal(r.perTopic['On-call'], 11);
  assert.deepEqual(r.topicsNeedingMore, []);
});

test('duplicates are skipped and ids stay unique', async () => {
  const r = await registerQuestions({ spaceKey: 'MD', questionsJson: batch('Deploys', 3) }, lead);
  assert.ok(r.error, 'all three are duplicates, so nothing new is added');
  const ids = store.get('bank:MD').questions.map((q) => q.id);
  assert.equal(new Set(ids).size, ids.length);
});

test('replace starts a fresh bank', async () => {
  const r = await registerQuestions({ spaceKey: 'MD', mode: 'replace', questionsJson: batch('Security', 10) }, lead);
  assert.equal(r.totalInBank, 10);
  assert.deepEqual(Object.keys(r.perTopic), ['Security']);
});

test('a new hire who cannot edit the space cannot build or read sources', async () => {
  const before = structuredClone(store.get('bank:MD'));
  const r = await registerQuestions({ spaceKey: 'MD', mode: 'replace', questionsJson: batch('Leaked', 10) }, newHire);
  assert.equal(r.permissionDenied, true);
  assert.deepEqual(store.get('bank:MD'), before, 'the bank is untouched');
  const s = await (await import('../src/index.js')).listSources({ spaceKey: 'MD' }, newHire);
  assert.equal(s.permissionDenied, true);
  assert.ok(calls.some((p) => p === '/wiki/rest/api/content/42/permission/check'), 'checked against the space homepage');
});

test('sources skip blank template pages and strip HTML', async () => {
  const s = await (await import('../src/index.js')).listSources({ spaceKey: 'MD' }, lead);
  assert.deepEqual(s.sources.map((x) => x.title), ['Deploy guide']);
  assert.equal(s.sources[0].text, 'Use blue-green deploys.');
  assert.equal(s.sources[0].url, 'https://site.test/wiki/p/1');
});

test('a full quiz runs on the stored bank without leaking answers', async () => {
  const ctx = newHire; // taking a quiz needs no edit access
  let r = await startQuiz({ spaceKey: 'MD' }, ctx);
  assert.ok(r.next.question);
  assert.equal(r.next.answerIndex, undefined);
  assert.match(r.progress, /^Question 1 · \d+ questions in the bank · 0 of \d+ topics already settled$/);
  let n = 0;
  while (!r.finished && n < 50) {
    r = await submitAnswer({ choice: 'A' }, ctx);
    if (r.next) {
      assert.equal(r.next.answerIndex, undefined);
      assert.match(r.progress, new RegExp(`^Question ${r.next.number} · `)); // progress matches the question shown
    }
    n++;
  }
  assert.ok(r.finished);
  assert.ok(r.questionsAsked <= 10);
  assert.match(r.summary, new RegExp(`^Finished after ${r.questionsAsked} of ${r.totalAvailable} questions`));
});

test('the user id must come from the context', async () => {
  await assert.rejects(() => startQuiz({ spaceKey: 'MD' }, {}), /current user/);
});
