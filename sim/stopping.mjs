// How early can the quiz stop without changing the knowledge map's answer?
//
// The knowledge map's main output is one decision per topic: is this a gap (mastery < 50%)?
// For each stopping rule we simulate synthetic new hires with known true mastery and measure:
//   - how many questions the quiz asks, and
//   - how often the gap / no-gap call per topic matches the truth.
// Rules compared:
//   full quiz      : ask every question in the bank (the static onboarding quiz)
//   precision only : stop a topic once std < STOP_STD (RampUp before v4.1)
//   RampUp         : stop a topic once std < STOP_STD, or once we are DECIDE_CONFIDENCE sure
//                    whether it is a gap (after MIN_PER_TOPIC answers): the live default
//   random order   : the RampUp stopping rule, but questions asked in random order
//
// Usage: node sim/stopping.mjs [learners=2000] [topics=3] [questionsPerTopic=10]
// Defaults match the demo bank (3 topics x 10 questions, five difficulty levels).
import {
  newSession, nextQuestion, recordAnswer, stats, pCorrect, difficultyValue, DIFFICULTY, GAP_LINE,
} from '../src/engine.js';

const [N = 2000, T = 3, Q = 10] = process.argv.slice(2).map(Number);

// Small deterministic random number generator, so the numbers in the README are reproducible.
let seed = 11;
const rng = () => ((seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296);

const topics = Array.from({ length: T }, (_, i) => `topic-${i + 1}`);
const levels = Object.keys(DIFFICULTY);
const bank = topics.flatMap((topic) =>
  Array.from({ length: Q }, (_, j) => ({ id: `${topic}-q${j}`, topic, difficulty: levels[j % levels.length] })));

const rules = {
  'full quiz': { stopStd: 0, decideGap: false, maxQuestions: Infinity },
  'precision only': { decideGap: false, maxQuestions: Infinity },
  RampUp: { maxQuestions: Infinity },
  'random order': { strategy: 'random', rng, maxQuestions: Infinity },
};

// The same learners face every rule, so differences come from the rule, not the sample.
const learners = Array.from({ length: N }, () => Object.fromEntries(topics.map((t) => [t, rng()])));

const rows = [];
for (const [name, opts] of Object.entries(rules)) {
  let asked = 0;
  let rightCalls = 0;
  const counts = [];
  for (const truth of learners) {
    const s = newSession(topics);
    for (let q = nextQuestion(s, bank, opts); q; q = nextQuestion(s, bank, opts)) {
      recordAnswer(s, q, rng() < pCorrect(truth[q.topic], difficultyValue(q.difficulty)));
    }
    asked += s.asked.length;
    counts.push(s.asked.length);
    for (const t of topics) {
      const saysGap = stats(s.posteriors[t]).mean < GAP_LINE;
      if (saysGap === (truth[t] < GAP_LINE)) rightCalls++;
    }
  }
  counts.sort((a, b) => a - b);
  rows.push({
    rule: name,
    avgQuestions: +(asked / N).toFixed(1),
    medianQuestions: counts[Math.floor(N / 2)],
    gapCallsRight: `${(100 * rightCalls / (N * T)).toFixed(1)}%`,
  });
}

console.log(`${N} simulated learners · ${T} topics × ${Q} questions (bank = ${bank.length})`);
console.table(rows);
const full = rows[0].avgQuestions;
const live = rows.find((r) => r.rule === 'RampUp');
console.log(`RampUp asks ${live.avgQuestions} of ${full} questions on average (${Math.round(100 * (1 - live.avgQuestions / full))}% fewer than the full quiz).`);
