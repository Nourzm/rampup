// Does the question bank get better as more new hires take the quiz?
//
// Setup: Rovo labels each question's difficulty, but the labels are noisy: the true difficulty
// is the label's value plus Gaussian noise (sd = NOISE). New hires arrive one after another and
// take the normal adaptive quiz (same stopping rule as production). We compare three banks:
//   - "labels":     the quiz always trusts Rovo's labels (RampUp before calibration)
//   - "calibrated": every answer updates the question's learned difficulty (RampUp now)
//   - "oracle":     the quiz knows the true difficulties (the best possible case)
// and report (1) how far the bank's difficulties are from the truth and (2) how accurate each
// new hire's mastery estimate is, as the number of earlier new hires grows.
//
// Usage: node sim/calibration.mjs [runs=30] [hires=100] [topics=4] [questionsPerTopic=10] [noise=0.15]
import {
  newSession, nextQuestion, recordAnswer, stats, pCorrect, calibrate, calibratedBank, DIFFICULTY,
} from '../src/engine.js';
import { writeFileSync, mkdirSync } from 'node:fs';

const [RUNS = 30, H = 100, T = 4, Q = 10, NOISE = 0.15] = process.argv.slice(2).map(Number);
let seed = 11;
const rng = () => ((seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296);
const gauss = () => Math.sqrt(-2 * Math.log(rng() || 1e-12)) * Math.cos(2 * Math.PI * rng());
const clip = (x) => Math.min(0.95, Math.max(0.05, x));

const labels = Object.keys(DIFFICULTY);
const topics = Array.from({ length: T }, (_, i) => `topic-${i + 1}`);
const modes = ['labels', 'calibrated', 'oracle'];
// Per hire index: average difficulty error of the bank and average mastery error of the hire.
const diffErr = Array(H).fill(0);
const labelDiffErr = Array(H).fill(0);
const mastErr = Object.fromEntries(modes.map((m) => [m, Array(H).fill(0)]));
const asked = Object.fromEntries(modes.map((m) => [m, Array(H).fill(0)]));

for (let run = 0; run < RUNS; run++) {
  const bank = topics.flatMap((topic) => Array.from({ length: Q }, (_, j) => {
    const difficulty = labels[j % labels.length];
    return { id: `${topic}-q${j}`, topic, difficulty, truth: clip(DIFFICULTY[difficulty] + NOISE * gauss()) };
  }));
  const truthBank = bank.map((q) => ({ ...q, difficulty: q.truth }));
  const calibrations = {};

  for (let h = 0; h < H; h++) {
    const mastery = Object.fromEntries(topics.map((t) => [t, rng()]));
    // The same hire, with the same answer luck, takes the quiz once per bank mode.
    const luck = Array.from({ length: bank.length * 2 }, rng);
    for (const mode of modes) {
      const quizBank = mode === 'labels' ? bank : mode === 'oracle' ? truthBank : calibratedBank(bank, calibrations);
      const s = newSession(topics);
      let k = 0;
      for (let q = nextQuestion(s, quizBank); q; q = nextQuestion(s, quizBank)) {
        const truth = bank.find((b) => b.id === q.id).truth;
        const correct = luck[k++] < pCorrect(mastery[q.topic], truth);
        if (mode === 'calibrated') calibrations[q.id] = calibrate(calibrations[q.id], s.posteriors[q.topic], correct);
        recordAnswer(s, q, correct);
      }
      mastErr[mode][h] += topics.reduce((a, t) => a + Math.abs(stats(s.posteriors[t]).mean - mastery[t]), 0) / T / RUNS;
      asked[mode][h] += s.asked.length / RUNS;
    }
    const cb = calibratedBank(bank, calibrations);
    diffErr[h] += cb.reduce((a, q, i) => a + Math.abs(q.difficulty - bank[i].truth), 0) / bank.length / RUNS;
    labelDiffErr[h] += bank.reduce((a, q) => a + Math.abs(DIFFICULTY[q.difficulty] - q.truth), 0) / bank.length / RUNS;
  }
}

const avg = (arr, from, to) => arr.slice(from, to).reduce((a, b) => a + b, 0) / (to - from);
console.log(`${RUNS} runs · ${H} new hires each · ${T} topics × ${Q} questions · label noise sd ${NOISE}`);
console.log('\nHow far the bank\'s difficulties are from the truth (mean absolute error):');
console.log(`  Rovo's labels only:         ${avg(labelDiffErr, 0, H).toFixed(3)}`);
for (const h of [1, 5, 10, 20, 50, 100].filter((x) => x <= H)) {
  const pct = Math.round(100 * (1 - diffErr[h - 1] / labelDiffErr[h - 1]));
  console.log(`  after ${String(h).padStart(3)} new hire(s):     ${diffErr[h - 1].toFixed(3)}  (${pct}% closer than the labels)`);
}
console.log('\nMastery error of each new hire (lower is better), by arrival order:');
const windows = [[0, 10], [10, 30], [30, 60], [60, H]].filter(([a, b]) => b <= H && a < b);
console.log(`  hires        labels   calibrated   oracle   questions (labels / calibrated)`);
for (const [a, b] of windows) {
  console.log(`  ${String(a + 1).padStart(3)}-${String(b).padEnd(3)}     ${avg(mastErr.labels, a, b).toFixed(3)}    ${avg(mastErr.calibrated, a, b).toFixed(3)}       ${avg(mastErr.oracle, a, b).toFixed(3)}    ${avg(asked.labels, a, b).toFixed(1)} / ${avg(asked.calibrated, a, b).toFixed(1)}`);
}
const last = windows[windows.length - 1];
const gap = avg(mastErr.labels, ...last) - avg(mastErr.oracle, ...last);
const closed = gap > 0 ? Math.round(100 * (avg(mastErr.labels, ...last) - avg(mastErr.calibrated, ...last)) / gap) : 0;
console.log(`\nFor hires ${last[0] + 1}-${last[1]}, calibration closes ${closed}% of the gap between trusting the labels and knowing the true difficulties.`);

mkdirSync(new URL('./out/', import.meta.url), { recursive: true });
writeFileSync(new URL(`./out/calibration_T${T}_Q${Q}_noise${NOISE}.json`, import.meta.url),
  JSON.stringify({ RUNS, H, T, Q, NOISE, diffErr, labelDiffErr, mastErr, asked }));
