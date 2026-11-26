import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  uniformPosterior, update, stats, pCorrect, newSession, nextQuestion,
  recordAnswer, knowledgeMap, expectedVarianceAfter, MAX_QUESTIONS,
} from '../src/engine.js';

const bank = [];
for (const topic of ['deploys', 'oncall', 'codebase']) {
  for (const difficulty of ['easy', 'medium', 'hard', 'easy', 'medium', 'hard', 'medium', 'medium']) {
    bank.push({ id: `${topic}-${bank.length}`, topic, difficulty });
  }
}

test('uniform prior has mean 0.5 and std ~0.29', () => {
  const s = stats(uniformPosterior());
  assert.ok(Math.abs(s.mean - 0.5) < 1e-9);
  assert.ok(Math.abs(s.std - 0.29) < 0.01);
});

test('posterior stays normalised', () => {
  const p = update(uniformPosterior(), 'hard', true);
  assert.ok(Math.abs(p.reduce((a, b) => a + b, 0) - 1) < 1e-9);
});

test('a correct answer raises the mean, a wrong one lowers it', () => {
  assert.ok(stats(update(uniformPosterior(), 'medium', true)).mean > 0.5);
  assert.ok(stats(update(uniformPosterior(), 'medium', false)).mean < 0.5);
});

test('the response model accounts for guessing', () => {
  assert.ok(pCorrect(0, 0.7) >= 0.25);
  assert.ok(pCorrect(1, 0.3) > 0.95);
});

test('asking a question never increases expected variance', () => {
  const prior = uniformPosterior();
  for (const d of ['easy', 'medium', 'hard']) {
    assert.ok(expectedVarianceAfter(prior, d) <= stats(prior).std ** 2 + 1e-12);
  }
});

test('the adaptive quiz stops and never repeats a question', () => {
  const s = newSession(['deploys', 'oncall', 'codebase']);
  let q;
  let n = 0;
  while ((q = nextQuestion(s, bank)) && n < 100) {
    recordAnswer(s, q, q.difficulty !== 'hard');
    n++;
  }
  assert.ok(n <= MAX_QUESTIONS);
  assert.equal(new Set(s.asked).size, s.asked.length);
});

test('the knowledge map ranks weak topics first', () => {
  const s = newSession(['deploys', 'oncall']);
  for (const q of bank.filter((x) => x.topic === 'deploys').slice(0, 5)) recordAnswer(s, q, true);
  for (const q of bank.filter((x) => x.topic === 'oncall').slice(0, 5)) recordAnswer(s, q, false);
  const map = knowledgeMap(s);
  assert.equal(map[0].topic, 'oncall');
  assert.ok(map[1].mastery > map[0].mastery);
});
