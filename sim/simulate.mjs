// Simulates synthetic new hires to measure RampUp's impact claim:
// how many questions adaptive selection needs, compared with a random-order quiz under the
// same stopping rule and with the full static quiz, and how accurate each estimate is.
// Usage: node sim/simulate.mjs [learners=500] [topics=5] [questionsPerTopic=10]
import {
  newSession, nextQuestion, recordAnswer, stats, pCorrect, difficultyValue,
} from '../src/engine.js';

const [N = 500, T = 5, Q = 10] = process.argv.slice(2).map(Number);

let seed = 42;
const rng = () => ((seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296);

const topics = Array.from({ length: T }, (_, i) => `topic-${i + 1}`);
const diffs = ['easy', 'medium', 'hard'];
const bank = topics.flatMap((topic) =>
  Array.from({ length: Q }, (_, j) => ({ id: `${topic}-q${j}`, topic, difficulty: diffs[j % 3] })));

function runQuiz(truth, strategy) {
  const s = newSession(topics);
  let q;
  while ((q = nextQuestion(s, bank, { strategy, rng }))) {
    recordAnswer(s, q, rng() < pCorrect(truth[q.topic], difficultyValue(q.difficulty)));
  }
  const err = topics.reduce((a, t) => a + Math.abs(stats(s.posteriors[t]).mean - truth[t]), 0) / T;
  return { n: s.asked.length, err };
}

function runStatic(truth) {
  const s = newSession(topics);
  for (const q of bank) recordAnswer(s, q, rng() < pCorrect(truth[q.topic], difficultyValue(q.difficulty)));
  const err = topics.reduce((a, t) => a + Math.abs(stats(s.posteriors[t]).mean - truth[t]), 0) / T;
  return { n: bank.length, err };
}

const acc = { adaptive: { n: 0, err: 0 }, random: { n: 0, err: 0 }, static: { n: 0, err: 0 } };
for (let i = 0; i < N; i++) {
  const truth = Object.fromEntries(topics.map((t) => [t, rng()]));
  for (const [k, r] of [['adaptive', runQuiz(truth, 'adaptive')], ['random', runQuiz(truth, 'random')], ['static', runStatic(truth)]]) {
    acc[k].n += r.n;
    acc[k].err += r.err;
  }
}

const row = (k) => ({ strategy: k, avgQuestions: +(acc[k].n / N).toFixed(1), meanAbsError: +(acc[k].err / N).toFixed(3) });
const rows = ['adaptive', 'random', 'static'].map(row);
console.log(`${N} simulated learners, ${T} topics, ${Q} questions per topic (bank = ${bank.length})`);
console.table(rows);
const saved = 1 - rows[0].avgQuestions / rows[2].avgQuestions;
console.log(`Adaptive asks ${(saved * 100).toFixed(0)}% fewer questions than the full static quiz.`);
console.log(`Adaptive vs random order (same stopping rule): ${(100 * (1 - rows[0].avgQuestions / rows[1].avgQuestions)).toFixed(0)}% fewer questions.`);
