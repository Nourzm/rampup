// Learning-curve comparison, with no stopping rule and no cap:
// the mean absolute error of the mastery estimate after k questions, adaptive vs random order.
// Then: how many questions each needs to match the accuracy of the full static quiz.
// Usage: node sim/curve.mjs [learners=400] [topics=5] [questionsPerTopic=10] [levels=3|5]
import { newSession, nextQuestion, recordAnswer, stats, pCorrect, difficultyValue } from '../src/engine.js';
import { writeFileSync, mkdirSync } from 'node:fs';

const [N = 400, T = 5, Q = 10, L = 3] = process.argv.slice(2).map(Number);
let seed = 7;
const rng = () => ((seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296);

const topics = Array.from({ length: T }, (_, i) => `topic-${i + 1}`);
const levels = L === 5 ? [0.15, 0.3, 0.5, 0.7, 0.85] : [0.3, 0.5, 0.7];
const bank = topics.flatMap((topic) =>
  Array.from({ length: Q }, (_, j) => ({ id: `${topic}-q${j}`, topic, difficulty: levels[j % levels.length] })));
const B = bank.length;
const opts = (strategy) => ({ strategy, rng, stopStd: 0, decideGap: false, maxQuestions: Infinity }); // never stop early

const curves = { adaptive: Array(B).fill(0), random: Array(B).fill(0) };
for (let i = 0; i < N; i++) {
  const truth = Object.fromEntries(topics.map((t) => [t, rng()]));
  for (const strategy of ['adaptive', 'random']) {
    const s = newSession(topics);
    for (let k = 0; k < B; k++) {
      const q = nextQuestion(s, bank, opts(strategy));
      recordAnswer(s, q, rng() < pCorrect(truth[q.topic], difficultyValue(q.difficulty)));
      curves[strategy][k] += topics.reduce((a, t) => a + Math.abs(stats(s.posteriors[t]).mean - truth[t]), 0) / T / N;
    }
  }
}

const target = curves.random[B - 1]; // the full static quiz asks every question, so its error equals the curve's last point
const firstBelow = (c, t = target * 1.02) => { const i = c.findIndex((e) => e <= t); return i < 0 ? B : i + 1; }; // within 2% of the full quiz's error
const nA = firstBelow(curves.adaptive);
const nR = firstBelow(curves.random);
console.log(`${N} learners · ${T} topics · ${Q} q/topic · ${levels.length} difficulty levels · bank=${B}`);
console.log(`Full static quiz: ${B} questions, error ${target.toFixed(3)}`);
console.log(`Adaptive reaches the same accuracy after ${nA} questions (${Math.round(100 * (1 - nA / B))}% fewer)`);
console.log(`Random order needs ${nR} questions (${Math.round(100 * (1 - nR / B))}% fewer)`);
for (const k of [5, 10, 15, 20, 30].filter((k) => k <= B)) {
  console.log(`  after ${String(k).padStart(2)} q: adaptive ${curves.adaptive[k - 1].toFixed(3)}  random ${curves.random[k - 1].toFixed(3)}`);
}
for (const k of [10, 20].filter((k) => k <= B)) {
  const r = firstBelow(curves.random, curves.adaptive[k - 1]);
  console.log(`  random order needs ${r} questions to match adaptive's accuracy at ${k} (${Math.round(100 * (1 - k / r))}% fewer for adaptive)`);
}
mkdirSync(new URL('./out/', import.meta.url), { recursive: true });
writeFileSync(new URL(`./out/curve_T${T}_Q${Q}_L${levels.length}.json`, import.meta.url), JSON.stringify({ N, T, Q, levels, curves, target, nA, nR }));
