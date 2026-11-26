// Backend for the "RampUp onboarding" space page (the manager dashboard).
//
// Security model:
// - The space key comes from the platform's extension context (where the page is open),
//   never from the browser payload, so a user can't ask for another space's results.
// - Only people who can edit the space see the dashboard: it shows every new hire's
//   results, so it uses the same Confluence permission check as the quiz builder.
import ResolverModule from '@forge/resolver';
import { kvs, WhereConditions } from '@forge/kvs';
import {
  knowledgeMap, difficultyStats, difficultyValue, nearestLabel, CALIB_MIN_ANSWERS,
} from './engine.js';
import { requireSpaceEditor, loadCalibrations } from './index.js';

// A question is flagged when its learned difficulty is at least this far from Rovo's label
// (0.15 is roughly one step on the five-level scale).
const SHIFT_FLAG = 0.15;

// One row per question that has answers: what Rovo said vs what the team's answers show.
// Questions with the biggest surprise come first, because those are the ones a team lead
// should look at (a much harder question may be ambiguous, or have a wrong answer key).
function questionCalibration(questions, calibrations) {
  return questions
    .filter((q) => calibrations[q.id]?.n > 0)
    .map((q) => {
      const c = calibrations[q.id];
      const { mean } = difficultyStats(q.difficulty, c);
      const shift = mean - difficultyValue(q.difficulty);
      const enough = c.n >= CALIB_MIN_ANSWERS;
      let flag = null;
      if (enough && shift >= SHIFT_FLAG) flag = 'harder than labelled';
      if (enough && shift <= -SHIFT_FLAG) flag = 'easier than labelled';
      return {
        id: q.id,
        topic: q.topic,
        question: q.question.length > 90 ? `${q.question.slice(0, 87)}...` : q.question,
        labelled: q.difficulty,
        learned: enough ? nearestLabel(mean) : null, // null = still collecting answers
        learnedValue: Math.round(mean * 100),
        answers: c.n,
        percentCorrect: Math.round((100 * c.nCorrect) / c.n),
        shift: Math.round(shift * 100),
        flag,
      };
    })
    .sort((a, b) => (b.learned !== null) - (a.learned !== null) || Math.abs(b.shift) - Math.abs(a.shift));
}

// @forge/resolver is CommonJS (exports.default = Resolver). Under "type": "module" the default import
// is the whole exports object, so take .default when it is there.
const Resolver = ResolverModule.default ?? ResolverModule;
const resolver = new Resolver();

// Reads every stored quiz session (key "session:<accountId>"), page by page.
async function allSessions() {
  const out = [];
  let cursor;
  do {
    let q = kvs.query().where('key', WhereConditions.beginsWith('session:')).limit(100);
    if (cursor) q = q.cursor(cursor);
    const page = await q.getMany();
    out.push(...page.results);
    cursor = page.nextCursor;
  } while (cursor);
  return out;
}

export async function buildDashboard(spaceKey, accountId) {
  const auth = await requireSpaceEditor(spaceKey, { principal: { accountId } });
  if (auth.error) return { allowed: false, message: auth.error };

  const bank = await kvs.get(`bank:${spaceKey}`);
  const perTopic = {};
  for (const q of bank?.questions || []) perTopic[q.topic] = (perTopic[q.topic] || 0) + 1;
  const topics = Object.keys(perTopic);

  const learners = (await allSessions())
    .filter((r) => r.value?.spaceKey === spaceKey)
    .map((r) => {
      const map = knowledgeMap(r.value);
      return {
        accountId: r.key.slice('session:'.length),
        startedAt: r.value.startedAt || null,
        finished: Boolean(r.value.finishedAt),
        questionsAsked: r.value.asked?.length || 0,
        correct: (r.value.answers || []).filter((a) => a.correct).length,
        topics: Object.fromEntries(map.map((t) => [t.topic, { mastery: t.mastery, label: t.label }])),
        gaps: map.filter((t) => t.mastery < 50).map((t) => t.topic),
      };
    })
    .sort((a, b) => String(b.startedAt).localeCompare(String(a.startedAt)));

  // Team average per topic, over learners who answered at least one question.
  const active = learners.filter((l) => l.questionsAsked > 0);
  const topicAverages = topics.map((topic) => {
    const vals = active.map((l) => l.topics[topic]?.mastery).filter((v) => typeof v === 'number');
    return {
      topic,
      questions: perTopic[topic],
      averageMastery: vals.length ? Math.round(vals.reduce((a, b) => a + b, 0) / vals.length) : null,
      learnersWithGap: active.filter((l) => l.gaps.includes(topic)).length,
    };
  });

  const calibration = bank ? questionCalibration(bank.questions, await loadCalibrations(spaceKey, bank)) : [];

  return {
    allowed: true,
    spaceKey,
    bank: bank ? { totalQuestions: bank.questions.length, updatedAt: bank.updatedAt || null } : null,
    topicAverages,
    learners,
    calibration,
  };
}

resolver.define('getDashboard', async ({ context }) => {
  const spaceKey = context?.extension?.space?.key;
  if (!spaceKey) return { allowed: false, message: 'Open this page from a Confluence space.' };
  return buildDashboard(spaceKey, context.accountId);
});

export const handler = resolver.getDefinitions();
