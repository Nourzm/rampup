// Tests question calibration: the engine math, and how the quiz stores and uses it.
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
      query: () => {
        const state = { prefix: '' };
        const q = {
          where: (_f, cond) => { state.prefix = cond.beginsWith; return q; },
          limit: () => q,
          cursor: () => q,
          getMany: async () => ({
            results: [...store.entries()].filter(([k]) => k.startsWith(state.prefix))
              .map(([key, value]) => ({ key, value: structuredClone(value) })),
          }),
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
mock.module('@forge/resolver', {
  defaultExport: { default: class { define() {} getDefinitions() { return {}; } } },
});

const engine = await import('../src/engine.js');
const { registerQuestions, startQuiz, submitAnswer } = await import('../src/index.js');
const { buildDashboard } = await import('../src/resolver.js');
const {
  calibrate, effectiveDifficulty, difficultyStats, uniformPosterior, update, pCorrect, GRID_SIZE,
} = engine;

// A learner whose mastery we know almost exactly (a sharp posterior around m).
function knownLearner(m) {
  const w = Array.from({ length: GRID_SIZE }, (_, i) => Math.exp(-(((i / (GRID_SIZE - 1)) - m) ** 2) / (2 * 0.03 ** 2)));
  const z = w.reduce((a, b) => a + b, 0);
  return w.map((x) => x / z);
}

test('no answers: the quiz uses the label', () => {
  assert.equal(effectiveDifficulty({ difficulty: 'hard' }, undefined), 0.7);
  assert.equal(effectiveDifficulty({ difficulty: 'easy' }, engine.emptyCalibration()), 0.3);
});

test('strong learners getting a question wrong makes it look harder', () => {
  let c;
  for (let i = 0; i < 5; i++) c = calibrate(c, knownLearner(0.8), false);
  const { mean } = difficultyStats('medium', c);
  assert.ok(mean > 0.65, `learned ${mean.toFixed(2)} should be well above medium (0.5)`);
  assert.equal(c.n, 5);
  assert.equal(c.nCorrect, 0);
});

test('an answer from someone we know nothing about teaches less than one from a known learner', () => {
  const unknown = difficultyStats('medium', calibrate(undefined, uniformPosterior(), false)).mean - 0.5;
  const known = difficultyStats('medium', calibrate(undefined, knownLearner(0.8), false)).mean - 0.5;
  assert.ok(unknown > 0, 'a wrong answer still points (a little) towards harder');
  assert.ok(known > 2 * unknown, `known-learner shift ${known.toFixed(3)} vs unknown ${unknown.toFixed(3)}`);
});

test('with enough answers the learned difficulty converges to the true one', () => {
  let seed = 3;
  const rng = () => ((seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296);
  const trueD = 0.8; // Rovo said "medium" (0.5), but the question is really hard
  let c;
  for (let i = 0; i < 150; i++) {
    const m = rng();
    c = calibrate(c, knownLearner(m), rng() < pCorrect(m, trueD));
  }
  const { mean, std } = difficultyStats('medium', c);
  assert.ok(Math.abs(mean - trueD) < 0.08, `learned ${mean.toFixed(2)}, true ${trueD}`);
  assert.ok(std < 0.05);
});

test('the posterior used for calibration is the one before the answer', () => {
  // Sanity check on the engine API: update() returns a new array and leaves the old one alone.
  const before = uniformPosterior();
  update(before, 'medium', true);
  assert.deepEqual(before, uniformPosterior());
});

// ---- Storage and quiz integration ----
const lead = { principal: { accountId: 'lead-1' } };
const hire = (id) => ({ principal: { accountId: id } });
const questions = (topic) => JSON.stringify(Array.from({ length: 10 }, (_, i) => ({
  topic, difficulty: 'very easy', question: `${topic} q${i}?`, options: ['a', 'b', 'c', 'd'], answerIndex: 0,
})));

async function takeQuiz(ctx, choice, max = 40) {
  let r = await startQuiz({ spaceKey: 'MSD' }, ctx);
  for (let i = 0; i < max && !r.finished; i++) r = await submitAnswer({ choice }, ctx);
  return r;
}

test('every answer teaches the bank, once per person and question', async () => {
  store.clear();
  await registerQuestions({ spaceKey: 'MSD', mode: 'replace', questionsJson: questions('Deploys') }, lead);
  const bankId = store.get('bank:MSD').bankId;
  assert.ok(bankId);

  await takeQuiz(hire('h1'), 'B'); // always wrong
  const after1 = store.get('calib:MSD');
  assert.equal(after1.bankId, bankId);
  const total1 = Object.values(after1.items).reduce((a, c) => a + c.n, 0);
  assert.equal(total1, store.get('session:h1').asked.length);

  const seenBefore = store.get('contrib:MSD:h1').ids;
  await takeQuiz(hire('h1'), 'A'); // the same person retakes it after seeing the answers
  const total2 = Object.values(store.get('calib:MSD').items).reduce((a, c) => a + c.n, 0);
  const h1Second = store.get('session:h1').asked;
  const repeated = h1Second.filter((id) => seenBefore.includes(id)).length;
  assert.ok(repeated > 0, 'the retake repeats some questions');
  assert.equal(total2 - total1, h1Second.length - repeated, 'only questions h1 had not answered before count');

  await takeQuiz(hire('h2'), 'B');
  const total3 = Object.values(store.get('calib:MSD').items).reduce((a, c) => a + c.n, 0);
  assert.equal(total3 - total2, store.get('session:h2').asked.length, 'a new person always counts');
});

test('appending keeps what the bank learned; replacing starts over', async () => {
  const before = store.get('calib:MSD');
  await registerQuestions({ spaceKey: 'MSD', questionsJson: questions('Security') }, lead);
  assert.equal(store.get('bank:MSD').bankId, before.bankId, 'append keeps the bank version');

  await registerQuestions({ spaceKey: 'MSD', mode: 'replace', questionsJson: questions('Testing') }, lead);
  assert.notEqual(store.get('bank:MSD').bankId, before.bankId);
  const d = await buildDashboard('MSD', 'lead-1');
  assert.deepEqual(d.calibration, [], 'old learning is ignored by the new bank');
});

test('the dashboard flags questions that are harder than labelled', async () => {
  store.clear();
  await registerQuestions({ spaceKey: 'MSD', mode: 'replace', questionsJson: questions('Deploys') }, lead);
  // Five new hires get every "very easy" question wrong.
  for (const id of ['h1', 'h2', 'h3', 'h4', 'h5']) await takeQuiz(hire(id), 'B');

  const d = await buildDashboard('MSD', 'lead-1');
  assert.ok(d.calibration.length > 0);
  const top = d.calibration[0];
  assert.equal(top.labelled, 'very easy');
  assert.ok(top.answers >= 3);
  assert.equal(top.percentCorrect, 0);
  assert.equal(top.flag, 'harder than labelled');
  assert.ok(top.shift > 0);
  assert.equal(top.answerIndex, undefined, 'no answer keys in the calibration rows');
});

test('learned difficulty changes which question comes first for the next hire', async () => {
  const bank = store.get('bank:MSD');
  const calib = store.get('calib:MSD').items;
  const cb = engine.calibratedBank(bank.questions, calib);
  const changed = cb.filter((q, i) => q.difficulty !== engine.difficultyValue(bank.questions[i].difficulty));
  assert.ok(changed.length > 0, 'answered questions no longer use the label value');
  assert.ok(changed.every((q) => q.difficulty > 0.15), 'all of them were learned to be harder');
});
