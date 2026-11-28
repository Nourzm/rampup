// RampUp active-learning engine — pure functions, no Forge dependencies.
//
// Each topic's mastery m ∈ [0,1] has a posterior on a discrete grid (starting uniform).
// Response model (4-option MCQ, so a guess is right 25% of the time):
//   P(correct | m, d) = g + (1 - g) * sigmoid(k * (m - d))
// We pick the question whose answer is expected to shrink the posterior variance of its
// topic the most. A topic stops getting questions once we know what the knowledge map needs
// to know about it (see isTopicDone), and the quiz stops when every topic is done.

export const GRID_SIZE = 101;
export const GUESS = 0.25;
export const SLOPE = 10;
export const STOP_STD = 0.12;
export const MAX_QUESTIONS = 30;
// The knowledge map's real job is one decision per topic: is it a gap (mastery below 50%)?
// Once the posterior is at least DECIDE_CONFIDENCE sure of that answer, either way, more
// questions on the topic would not change the reading path, so we stop asking. MIN_PER_TOPIC
// keeps one lucky guess from settling a topic. In simulation (sim/stopping.mjs) this asks
// about half of a 30-question bank and gets the gap calls right as often as asking all 30.
export const GAP_LINE = 0.5;
export const DECIDE_CONFIDENCE = 0.9;
export const MIN_PER_TOPIC = 3;
// Five levels: in the simulation (sim/curve.mjs), five levels beat three on question savings.
export const DIFFICULTY = { 'very easy': 0.15, easy: 0.3, medium: 0.5, hard: 0.7, 'very hard': 0.85 };

const GRID = Array.from({ length: GRID_SIZE }, (_, i) => i / (GRID_SIZE - 1));

export function uniformPosterior() {
  return Array(GRID_SIZE).fill(1 / GRID_SIZE);
}

export function difficultyValue(d) {
  if (typeof d === 'number') return Math.min(1, Math.max(0, d));
  return DIFFICULTY[d] ?? DIFFICULTY.medium;
}

export function pCorrect(m, d, guess = GUESS, slope = SLOPE) {
  return guess + (1 - guess) / (1 + Math.exp(-slope * (m - d)));
}

export function stats(post) {
  let mean = 0;
  for (let i = 0; i < GRID_SIZE; i++) mean += GRID[i] * post[i];
  let v = 0;
  for (let i = 0; i < GRID_SIZE; i++) v += (GRID[i] - mean) ** 2 * post[i];
  return { mean, std: Math.sqrt(v) };
}

export function update(post, difficulty, correct) {
  const d = difficultyValue(difficulty);
  const next = post.map((p, i) => {
    const pc = pCorrect(GRID[i], d);
    return p * (correct ? pc : 1 - pc);
  });
  const z = next.reduce((a, b) => a + b, 0);
  return next.map((p) => p / z);
}

// Expected posterior variance after asking a question of difficulty d.
export function expectedVarianceAfter(post, difficulty) {
  const d = difficultyValue(difficulty);
  let pc = 0;
  for (let i = 0; i < GRID_SIZE; i++) pc += post[i] * pCorrect(GRID[i], d);
  const vRight = stats(update(post, d, true)).std ** 2;
  const vWrong = stats(update(post, d, false)).std ** 2;
  return pc * vRight + (1 - pc) * vWrong;
}

export function newSession(topics) {
  const posteriors = {};
  for (const t of topics) posteriors[t] = uniformPosterior();
  return { posteriors, asked: [], answers: [] };
}

function ensureTopic(session, topic) {
  if (!session.posteriors[topic]) session.posteriors[topic] = uniformPosterior();
}

// Probability that the learner's mastery of a topic is below the gap line.
export function gapProbability(post) {
  let p = 0;
  for (let i = 0; i < GRID_SIZE; i++) if (GRID[i] < GAP_LINE) p += post[i];
  return p;
}

// How many questions on this topic the learner has answered so far.
function answeredOn(session, topic) {
  return (session.answers || []).filter((a) => a.topic === topic).length;
}

// A topic is done when either:
//   - its mastery estimate is precise (std < stopStd), or
//   - (decideGap) after at least MIN_PER_TOPIC answers, we are DECIDE_CONFIDENCE sure whether
//     it is a gap or not. This is what the reading path depends on.
// The simulations pass decideGap: false to measure the precision rule on its own.
export function isTopicDone(session, topic, { stopStd = STOP_STD, decideGap = true } = {}) {
  const post = session.posteriors[topic];
  if (stats(post).std < stopStd) return true;
  if (!decideGap || answeredOn(session, topic) < MIN_PER_TOPIC) return false;
  const pGap = gapProbability(post);
  return pGap >= DECIDE_CONFIDENCE || pGap <= 1 - DECIDE_CONFIDENCE;
}

// Returns the next question, or null when the quiz should stop.
// bank: [{ id, topic, difficulty, ... }]
// strategy: 'adaptive' (default) or 'random' (the baseline used in the simulation)
export function nextQuestion(
  session,
  bank,
  {
    strategy = 'adaptive', rng = Math.random, stopStd = STOP_STD, decideGap = true,
    maxQuestions = MAX_QUESTIONS,
  } = {},
) {
  if (session.asked.length >= maxQuestions) return null;
  const asked = new Set(session.asked);
  const candidates = bank.filter((q) => {
    if (asked.has(q.id)) return false;
    ensureTopic(session, q.topic);
    return !isTopicDone(session, q.topic, { stopStd, decideGap });
  });
  if (candidates.length === 0) return null;
  if (strategy === 'random') return candidates[Math.floor(rng() * candidates.length)];

  let best = null;
  let bestGain = -Infinity;
  for (const q of candidates) {
    const post = session.posteriors[q.topic];
    const gain = stats(post).std ** 2 - expectedVarianceAfter(post, q.difficulty);
    if (gain > bestGain) {
      bestGain = gain;
      best = q;
    }
  }
  return best;
}

export function recordAnswer(session, question, correct) {
  ensureTopic(session, question.topic);
  session.posteriors[question.topic] = update(session.posteriors[question.topic], question.difficulty, correct);
  session.asked.push(question.id);
  session.answers.push({ id: question.id, topic: question.topic, correct });
  return session;
}

// ---------------------------------------------------------------------------------------------
// Question calibration: the bank learns each question's real difficulty from the team's answers.
//
// Rovo labels each question "easy", "hard" and so on when it writes it, but that is a guess.
// We treat a question's difficulty d as unknown too, with its own posterior on a grid:
//   prior      = a bell curve centred on the label's value (sd CALIB_PRIOR_SD)
//   likelihood = for each answer: P(answer | d) = Σ_m P(m) · P(answer | m, d)
// where P(m) is the learner's mastery posterior for that topic *just before* the answer (so the
// same answer is not counted twice). This is an online, approximate form of IRT item calibration:
// every answer makes the difficulty estimate a little sharper, and the quiz then uses it.
//
// Storage format per question: { n, nCorrect, loglik: [...] }. We keep the summed log-likelihood
// instead of the posterior because it only ever adds up (no rounding drift towards zero), and the
// prior can be re-applied at read time.
// ---------------------------------------------------------------------------------------------

export const CALIB_GRID_SIZE = 51; // difficulty resolution of 0.02 is plenty
export const CALIB_PRIOR_SD = 0.15; // how much we trust Rovo's label before any answers
export const CALIB_MIN_ANSWERS = 3; // below this, the dashboard says "collecting answers"

const CALIB_GRID = Array.from({ length: CALIB_GRID_SIZE }, (_, i) => i / (CALIB_GRID_SIZE - 1));

export function emptyCalibration() {
  return { n: 0, nCorrect: 0, loglik: Array(CALIB_GRID_SIZE).fill(0) };
}

// Posterior over the difficulty grid: prior from the label × exp(summed log-likelihood).
export function difficultyPosterior(label, calib) {
  const centre = difficultyValue(label);
  const logPost = CALIB_GRID.map((d, i) => -((d - centre) ** 2) / (2 * CALIB_PRIOR_SD ** 2) + (calib?.loglik?.[i] || 0));
  const max = Math.max(...logPost); // subtract the max before exp() to avoid underflow
  const w = logPost.map((l) => Math.exp(l - max));
  const z = w.reduce((a, b) => a + b, 0);
  return w.map((x) => x / z);
}

export function difficultyStats(label, calib) {
  const post = difficultyPosterior(label, calib);
  let mean = 0;
  for (let i = 0; i < CALIB_GRID_SIZE; i++) mean += CALIB_GRID[i] * post[i];
  let v = 0;
  for (let i = 0; i < CALIB_GRID_SIZE; i++) v += (CALIB_GRID[i] - mean) ** 2 * post[i];
  return { mean, std: Math.sqrt(v) };
}

// Adds one answer to a question's calibration. masteryPost is the learner's topic posterior
// before this answer was recorded. Returns a new object (the input is not modified).
export function calibrate(calib, masteryPost, correct) {
  const base = calib || emptyCalibration();
  const loglik = CALIB_GRID.map((d, j) => {
    let pc = 0;
    for (let i = 0; i < GRID_SIZE; i++) pc += masteryPost[i] * pCorrect(GRID[i], d);
    const p = correct ? pc : 1 - pc;
    return Math.round((base.loglik[j] + Math.log(Math.max(p, 1e-12))) * 1e4) / 1e4; // 4 decimals keeps storage small
  });
  return { n: base.n + 1, nCorrect: base.nCorrect + (correct ? 1 : 0), loglik };
}

// The difficulty the quiz should use: the learned estimate when the question has answers,
// otherwise the label's value.
export function effectiveDifficulty(question, calib) {
  if (!calib || !calib.n) return difficultyValue(question.difficulty);
  return difficultyStats(question.difficulty, calib).mean;
}

// Returns a copy of the bank with each question's difficulty replaced by its learned value.
// calibrations: { [questionId]: { n, nCorrect, loglik } }
export function calibratedBank(questions, calibrations = {}) {
  return questions.map((q) => ({ ...q, difficulty: effectiveDifficulty(q, calibrations[q.id]) }));
}

// Turns a numeric difficulty back into the nearest label, for display.
export function nearestLabel(value) {
  return Object.entries(DIFFICULTY).reduce((best, [name, v]) =>
    (Math.abs(v - value) < Math.abs(DIFFICULTY[best] - value) ? name : best), 'medium');
}

export function masteryLabel(mean) {
  if (mean >= 0.75) return 'strong';
  if (mean >= 0.5) return 'working knowledge';
  if (mean >= 0.3) return 'gap';
  return 'new to this';
}

export function knowledgeMap(session) {
  return Object.entries(session.posteriors)
    .map(([topic, post]) => {
      const { mean, std } = stats(post);
      return {
        topic,
        mastery: Math.round(mean * 100),
        confidence: Math.round(Math.max(0, 1 - std / 0.29) * 100), // 0.29 ≈ std of the uniform prior
        label: masteryLabel(mean),
        // true once the quiz has stopped asking about this topic (see isTopicDone)
        settled: isTopicDone(session, topic),
        questionsAnswered: answeredOn(session, topic),
      };
    })
    .sort((a, b) => a.mastery - b.mastery);
}
