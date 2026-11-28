import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  uniformPosterior, update, stats, pCorrect, newSession, nextQuestion,
  recordAnswer, knowledgeMap, expectedVarianceAfter, MAX_QUESTIONS,
  isTopicDone, gapProbability, MIN_PER_TOPIC, DECIDE_CONFIDENCE,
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

// A 10-question topic bank across the five difficulty levels, like the demo bank.
const topicBank = (topic) => ['very easy', 'easy', 'medium', 'hard', 'very hard']
  .flatMap((difficulty, i) => [0, 1].map((j) => ({ id: `${topic}-${i}-${j}`, topic, difficulty })));

test('a topic is never settled by the gap rule before MIN_PER_TOPIC answers', () => {
  const s = newSession(['deploys']);
  const tb = topicBank('deploys');
  for (let i = 0; i < MIN_PER_TOPIC - 1; i++) {
    const q = nextQuestion(s, tb);
    assert.ok(q, `question ${i + 1} is asked`);
    recordAnswer(s, q, false);
    assert.equal(isTopicDone(s, 'deploys'), false);
  }
});

test('a clear gap stops early: the quiz asks well under the whole topic bank', () => {
  const s = newSession(['deploys']);
  const tb = topicBank('deploys');
  let q;
  while ((q = nextQuestion(s, tb))) recordAnswer(s, q, false); // gets everything wrong
  assert.ok(s.asked.length >= MIN_PER_TOPIC);
  assert.ok(s.asked.length < tb.length, `stopped after ${s.asked.length} of ${tb.length}`);
  assert.ok(gapProbability(s.posteriors.deploys) >= DECIDE_CONFIDENCE, 'it stopped because it is sure this is a gap');
  assert.equal(knowledgeMap(s)[0].settled, true);
});

test('a clear strength stops early too', () => {
  const s = newSession(['deploys']);
  const tb = topicBank('deploys');
  let q;
  while ((q = nextQuestion(s, tb))) recordAnswer(s, q, true);
  assert.ok(s.asked.length < tb.length, `stopped after ${s.asked.length} of ${tb.length}`);
  assert.ok(gapProbability(s.posteriors.deploys) <= 1 - DECIDE_CONFIDENCE);
});

test('with decideGap off, only the precision rule stops a topic (as the simulations use)', () => {
  // Three hard questions right: clearly not a gap, but the estimate is not yet precise
  // (std ≈ 0.16 > STOP_STD), so only the gap rule would stop here.
  const s = newSession(['deploys']);
  for (const q of topicBank('deploys').filter((x) => x.difficulty === 'hard').concat(topicBank('deploys')[6])) {
    recordAnswer(s, q, true);
  }
  assert.equal(s.answers.length, MIN_PER_TOPIC);
  assert.equal(isTopicDone(s, 'deploys'), true, 'the gap rule has settled it');
  assert.equal(isTopicDone(s, 'deploys', { decideGap: false }), false, 'the precision rule alone has not');
});

test('the knowledge map ranks weak topics first', () => {
  const s = newSession(['deploys', 'oncall']);
  for (const q of bank.filter((x) => x.topic === 'deploys').slice(0, 5)) recordAnswer(s, q, true);
  for (const q of bank.filter((x) => x.topic === 'oncall').slice(0, 5)) recordAnswer(s, q, false);
  const map = knowledgeMap(s);
  assert.equal(map[0].topic, 'oncall');
  assert.ok(map[1].mastery > map[0].mastery);
});
