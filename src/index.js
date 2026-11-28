// Forge action handlers for the RampUp Coach Rovo agent.
import api, { route } from '@forge/api';
import { kvs } from '@forge/kvs';
import {
  newSession, nextQuestion, recordAnswer, knowledgeMap, calibrate, calibratedBank, DIFFICULTY,
} from './engine.js';

const LETTERS = ['A', 'B', 'C', 'D'];
const MAX_SOURCE_CHARS = 2500;

// Rovo passes the action's inputs in the payload; the caller's identity arrives in the second
// argument (context). Never trust an accountId from the inputs: the LLM could make one up.
function userId(payload, context) {
  const id = context?.principal?.accountId; // confirmed on the demo site: context = {principal, installContext, installation, workspaceId}
  if (!id) throw new Error('Could not identify the current user from the action context.');
  return id;
}

function stripHtml(html = '') {
  return html.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
}

async function getJson(res, what) {
  if (!res.ok) throw new Error(`${what} failed: ${res.status} ${await res.text()}`);
  return res.json();
}

function publicQuestion(q, number) {
  return {
    number,
    topic: q.topic,
    question: q.question,
    options: q.options.map((o, i) => `${LETTERS[i]}. ${o}`),
  };
}

// A one-line progress note the Coach shows under each question, so the new hire (and a demo
// audience) can see the quiz is adaptive: the bank is bigger than what gets asked, and topics
// drop out as soon as the quiz knows enough about them.
function progressLine(session, bankSize, nextNumber) {
  const map = knowledgeMap(session);
  const settled = map.filter((t) => t.settled).length;
  return `Question ${nextNumber} · ${bankSize} questions in the bank · ${settled} of ${map.length} topics already settled`;
}

// Only people who can edit a space may build its quiz (building means seeing every answer).
// We ask Confluence whether the caller can update the space's homepage. This runs as the user,
// and the account ID comes from the trusted context, never from the LLM's inputs.
// Returns { space } when allowed, or { error } to hand straight back to the agent.
export async function requireSpaceEditor(spaceKey, context) {
  const accountId = userId(null, context);
  const spaces = await getJson(
    await api.asUser().requestConfluence(route`/wiki/api/v2/spaces?keys=${spaceKey}`),
    'Confluence space lookup',
  );
  const space = spaces.results?.[0];
  if (!space) return { error: `No Confluence space with key ${spaceKey} is visible to you.` };
  if (!space.homepageId) return { error: `Space ${spaceKey} has no homepage, so edit access cannot be checked.` };

  const check = await getJson(
    await api.asUser().requestConfluence(route`/wiki/rest/api/content/${space.homepageId}/permission/check`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ subject: { type: 'user', identifier: accountId }, operation: 'update' }),
    }),
    'Confluence permission check',
  );
  if (!check.hasPermission) {
    return {
      error: `Permission denied: only people who can edit the ${spaceKey} space can build its onboarding quiz.`,
      permissionDenied: true,
    };
  }
  return { space };
}

export async function listSources(payload, context) {
  const { spaceKey, jiraProject } = payload;
  const auth = await requireSpaceEditor(spaceKey, context);
  if (auth.error) return auth;
  const { space } = auth;

  const pages = await getJson(
    await api.asUser().requestConfluence(
      route`/wiki/api/v2/spaces/${space.id}/pages?limit=30&body-format=storage`,
    ),
    'Confluence pages',
  );
  const baseUrl = pages._links?.base || '';
  // Skip blank templates ("Template - Meeting notes", "Modèle - ...") : they are forms, not team
  // knowledge, and made weak questions and useless reading links in testing.
  const isTemplate = (title = '') => /^(template|modèle|plantilla|vorlage)\b/i.test(title.trim());
  const sources = (pages.results || []).filter((p) => !isTemplate(p.title)).map((p) => ({
    type: 'confluence-page',
    title: p.title,
    url: `${baseUrl}${p._links?.webui || ''}`,
    text: stripHtml(p.body?.storage?.value).slice(0, MAX_SOURCE_CHARS),
  }));

  if (jiraProject) {
    try {
      const issues = await getJson(
        await api.asUser().requestJira(route`/rest/api/3/search/jql`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({
            jql: `project = "${jiraProject}" ORDER BY updated DESC`,
            maxResults: 20,
            fields: ['summary', 'status', 'issuetype'],
          }),
        }),
        'Jira search',
      );
      for (const i of issues.issues || []) {
        sources.push({
          type: 'jira-issue',
          title: `${i.key}: ${i.fields.summary}`,
          url: `/browse/${i.key}`,
          text: `${i.fields.issuetype?.name} · ${i.fields.status?.name} · ${i.fields.summary}`,
        });
      }
    } catch (e) {
      sources.push({ type: 'note', title: 'Jira unavailable', text: String(e.message).slice(0, 300) });
    }
  }
  return { spaceKey, count: sources.length, sources };
}

// The adaptive engine needs roughly 10-12 questions per topic to beat a fixed quiz clearly
// (see sim/curve.mjs). LLM replies are too short to write that many in one call, so the agent
// registers one topic per call ("append") and keeps going until no topic is below this target.
export const TARGET_PER_TOPIC = 10;

export async function registerQuestions(payload, context) {
  const { spaceKey, questionsJson } = payload;
  const auth = await requireSpaceEditor(spaceKey, context);
  if (auth.error) return auth;
  const mode = String(payload.mode || 'append').toLowerCase() === 'replace' ? 'replace' : 'append';
  let raw;
  try {
    raw = JSON.parse(questionsJson);
  } catch {
    return { error: 'questionsJson is not valid JSON. Send a JSON array.' };
  }
  if (!Array.isArray(raw)) return { error: 'questionsJson must be a JSON array.' };

  const existing = mode === 'append' ? (await kvs.get(`bank:${spaceKey}`))?.questions || [] : [];
  const seen = new Set(existing.map((q) => q.question.trim().toLowerCase()));
  const bank = [...existing];
  const rejected = [];
  let added = 0;
  raw.forEach((q, i) => {
    const ok = q && q.topic && q.question && Array.isArray(q.options) && q.options.length === 4
      && Number.isInteger(q.answerIndex) && q.answerIndex >= 0 && q.answerIndex < 4;
    if (!ok) return rejected.push(i);
    const key = String(q.question).trim().toLowerCase();
    if (seen.has(key)) return rejected.push(i); // duplicate of a question already in the bank
    seen.add(key);
    added++;
    bank.push({
      id: `q${bank.length}`,
      topic: String(q.topic).trim(),
      difficulty: q.difficulty in DIFFICULTY ? q.difficulty : 'medium',
      question: String(q.question),
      options: q.options.map(String),
      answerIndex: q.answerIndex,
      sourceTitle: q.sourceTitle || '',
      sourceUrl: q.sourceUrl || '',
    });
  });
  if (added === 0) return { error: 'No new valid questions found.', rejected: rejected.length };

  // bankId identifies one version of the bank. "replace" starts a new one, so question ids
  // (q0, q1, ...) reused by the new bank never inherit the old questions' learned difficulty.
  const previous = mode === 'append' ? await kvs.get(`bank:${spaceKey}`) : null;
  const bankId = previous ? bankVersion(previous) : `b${Date.now().toString(36)}`;

  await kvs.set(`bank:${spaceKey}`, {
    spaceKey,
    bankId,
    updatedAt: new Date().toISOString(),
    updatedBy: userId(null, context),
    questions: bank,
  });
  const perTopic = {};
  for (const q of bank) perTopic[q.topic] = (perTopic[q.topic] || 0) + 1;
  const topicsNeedingMore = Object.entries(perTopic)
    .filter(([, n]) => n < TARGET_PER_TOPIC)
    .map(([topic, n]) => ({ topic, have: n, need: TARGET_PER_TOPIC - n }));
  return {
    mode,
    added,
    rejected: rejected.length,
    totalInBank: bank.length,
    perTopic,
    topicsNeedingMore,
    next: topicsNeedingMore.length
      ? `Register more questions (mode "append") for: ${topicsNeedingMore.map((t) => `${t.topic} (+${t.need})`).join(', ')}.`
      : 'Every topic has enough questions. The quiz is ready.',
  };
}

// ---------------------------------------------------------------------------------------------
// Question calibration storage (see "Question calibration" in engine.js).
//   calib:<space>             { bankId, items: { [questionId]: { n, nCorrect, loglik } } }
//   contrib:<space>:<account> { bankId, ids: [questionId, ...] }  questions this person already
//                             taught the bank about, so retaking the quiz (after seeing the
//                             answers) doesn't make questions look easier than they are.
// Known limitation: two answers saved in the same instant can overwrite each other's update to
// calib:<space>. That loses one data point and never corrupts the bank, which is fine for a
// signal that keeps improving with every answer.
// ---------------------------------------------------------------------------------------------

// Banks created before calibration existed have no bankId: treat them as one fixed version.
function bankVersion(bank) {
  return bank.bankId || 'legacy';
}

export async function loadCalibrations(spaceKey, bank) {
  const stored = await kvs.get(`calib:${spaceKey}`);
  return stored && stored.bankId === bankVersion(bank) ? stored.items || {} : {};
}

// Records one answer in the bank's calibration (items, as returned by loadCalibrations), at most
// once per person and question. Returns the calibrations to use from now on.
async function learnFromAnswer(spaceKey, bank, items, accountId, question, masteryBefore, correct) {
  const contribKey = `contrib:${spaceKey}:${accountId}`;
  const stored = await kvs.get(contribKey);
  const ids = stored?.bankId === bankVersion(bank) ? stored.ids : [];
  if (ids.includes(question.id)) return items;

  const updated = { ...items, [question.id]: calibrate(items[question.id], masteryBefore, correct) };
  await kvs.set(`calib:${spaceKey}`, { bankId: bankVersion(bank), items: updated });
  await kvs.set(contribKey, { bankId: bankVersion(bank), ids: [...ids, question.id] });
  return updated;
}

export async function startQuiz(payload, context) {
  const { spaceKey } = payload;
  const bank = await kvs.get(`bank:${spaceKey}`);
  if (!bank) return { error: `No quiz exists for space ${spaceKey} yet. Ask me to build one first.` };

  const topics = [...new Set(bank.questions.map((q) => q.topic))];
  const session = { ...newSession(topics), spaceKey, current: null, startedAt: new Date().toISOString() };
  // Pick questions using the difficulties the bank has learned so far, not just Rovo's labels.
  const q = nextQuestion(session, calibratedBank(bank.questions, await loadCalibrations(spaceKey, bank)));
  session.current = q.id;
  await kvs.set(`session:${userId(payload, context)}`, session);
  return {
    message: `Adaptive quiz over ${topics.length} topics. The bank has ${bank.questions.length} questions, but it only asks the ones it needs and stops as soon as it knows enough.`,
    progress: progressLine(session, bank.questions.length, 1),
    next: publicQuestion(q, 1),
  };
}

export async function submitAnswer(payload, context) {
  const accountId = userId(payload, context);
  const key = `session:${accountId}`;
  const session = await kvs.get(key);
  if (!session?.current) return { error: 'There is no quiz in progress. Start one first.' };
  const bank = await kvs.get(`bank:${session.spaceKey}`);
  const q = bank.questions.find((x) => x.id === session.current);
  if (!q) return { error: 'The quiz was rebuilt since you started. Start the quiz again.' };

  const idx = LETTERS.indexOf(String(payload.choice).trim().toUpperCase().charAt(0));
  if (idx < 0) return { error: 'Answer with A, B, C or D.' };
  const correct = idx === q.answerIndex;

  // 1. Teach the bank: this answer refines the question's learned difficulty. It uses the
  //    learner's mastery *before* this answer, so the answer isn't counted twice.
  let calibrations = await loadCalibrations(session.spaceKey, bank);
  const learned = calibratedBank([q], calibrations)[0]; // difficulty as known before this answer
  calibrations = await learnFromAnswer(
    session.spaceKey, bank, calibrations, accountId, q, session.posteriors[q.topic], correct,
  );
  // 2. Update the learner's mastery, using the question's learned difficulty.
  recordAnswer(session, learned, correct);

  const feedback = {
    correct,
    correctAnswer: `${LETTERS[q.answerIndex]}. ${q.options[q.answerIndex]}`,
    source: q.sourceTitle ? { title: q.sourceTitle, url: q.sourceUrl } : undefined,
  };
  const nq = nextQuestion(session, calibratedBank(bank.questions, calibrations));
  session.current = nq ? nq.id : null;
  if (!nq) session.finishedAt = new Date().toISOString();
  await kvs.set(key, session);

  const total = bank.questions.length;
  if (!nq) {
    const asked = session.asked.length;
    return {
      feedback,
      finished: true,
      questionsAsked: asked,
      totalAvailable: total,
      summary: asked < total
        ? `Finished after ${asked} of ${total} questions. The other ${total - asked} were not needed: the quiz already knows which topics are gaps.`
        : `Finished after all ${total} questions.`,
    };
  }
  return {
    feedback,
    finished: false,
    progress: progressLine(session, total, session.asked.length + 1),
    next: publicQuestion(nq, session.asked.length + 1),
  };
}

export async function getKnowledgeMap(payload, context) {
  const session = await kvs.get(`session:${userId(payload, context)}`);
  if (!session) return { error: 'No quiz results yet. Start a quiz first.' };
  const bank = await kvs.get(`bank:${session.spaceKey}`);
  const map = knowledgeMap(session).map((t) => {
    const isGap = t.mastery < 50;
    const readingList = isGap || payload.detail === 'full'
      ? [...new Map(bank.questions.filter((q) => q.topic === t.topic && q.sourceUrl)
        .map((q) => [q.sourceUrl, { title: q.sourceTitle, url: q.sourceUrl }])).values()]
      : [];
    return { ...t, isGap, readingList };
  });
  return {
    spaceKey: session.spaceKey,
    questionsAsked: session.asked.length,
    totalAvailable: bank.questions.length,
    finished: Boolean(session.finishedAt),
    topics: map,
  };
}

// Picks the issue type for learning tasks. Names are localised (a French site calls Task "Tâche"),
// so match on untranslatedName first. Otherwise pick a normal work item (hierarchyLevel 0,
// never Epic or Sub-task), preferring Story over Bug.
async function pickIssueType(projectKey) {
  const res = await api.asUser().requestJira(route`/rest/api/3/issue/createmeta/${projectKey}/issuetypes`, {
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) return { error: `Can't create issues in Jira project ${projectKey} (${res.status}). Check the key and your permissions.` };
  const json = await res.json();
  const types = (json.issueTypes || json.values || []).filter((t) => !t.subtask);
  const base = (t) => t.untranslatedName || t.name;
  const level0 = types.filter((t) => (t.hierarchyLevel ?? 0) === 0);
  const chosen = types.find((t) => base(t) === 'Task')
    || level0.find((t) => base(t) === 'Story')
    || level0.find((t) => base(t) !== 'Bug')
    || level0[0];
  return chosen ? { id: chosen.id, name: chosen.name } : { error: `Jira project ${projectKey} has no issue type RampUp can use.` };
}

// One bullet per source. Atlassian Document Format links need an absolute URL, so relative
// links (e.g. "/browse/KEY-1") are shown as plain text.
function readingListAdf(readingList) {
  return readingList.map((r) => {
    const text = r.title || r.url;
    const absolute = /^https?:\/\//.test(r.url || '');
    return {
      type: 'listItem',
      content: [{
        type: 'paragraph',
        content: [absolute ? { type: 'text', text, marks: [{ type: 'link', attrs: { href: r.url } }] } : { type: 'text', text }],
      }],
    };
  });
}

async function postIssue(body) {
  const res = await api.asUser().requestJira(route`/rest/api/3/issue`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(body),
  });
  let json = {};
  try { json = await res.json(); } catch { /* empty body */ }
  return { ok: res.ok, json };
}

export async function createLearningTasks(payload, context) {
  const jiraProject = String(payload.jiraProject || '').trim().toUpperCase();
  if (!jiraProject) return { error: 'Tell me which Jira project to create the tasks in (for example MSD).' };

  const map = await getKnowledgeMap({ detail: '' }, context);
  if (map.error) return map;
  const gaps = map.topics.filter((t) => t.isGap);
  if (gaps.length === 0) return { created: [], message: 'No gaps found. Nothing to create.' };

  const accountId = userId(payload, context);
  const sessionKey = `session:${accountId}`;
  const session = await kvs.get(sessionKey);
  const already = session.tasksCreated || {}; // topic -> issue key, so a second run creates no duplicates

  const issueType = await pickIssueType(jiraProject);
  if (issueType.error) return { error: issueType.error };

  const created = [];
  const skipped = [];
  for (const g of gaps) {
    if (already[g.topic]) {
      skipped.push({ topic: g.topic, key: already[g.topic], reason: 'already created' });
      continue;
    }
    const fields = {
      project: { key: jiraProject },
      issuetype: { id: issueType.id },
      summary: `Onboarding: learn "${g.topic}" (current mastery ${g.mastery}%)`,
      assignee: { id: accountId },
      labels: ['rampup-onboarding'],
      description: {
        type: 'doc',
        version: 1,
        content: [
          { type: 'paragraph', content: [{ type: 'text', text: `RampUp Coach estimates your mastery of "${g.topic}" at ${g.mastery}%. Recommended reading:` }] },
          ...(g.readingList.length ? [{ type: 'bulletList', content: readingListAdf(g.readingList) }] : []),
        ],
      },
    };
    let r = await postIssue({ fields });
    let unassigned = false;
    if (!r.ok && r.json?.errors?.assignee) {
      // The user isn't assignable in this project: create the task anyway, unassigned.
      const { assignee, ...rest } = fields;
      r = await postIssue({ fields: rest });
      unassigned = true;
    }
    if (r.ok) {
      already[g.topic] = r.json.key;
      created.push({ topic: g.topic, key: r.json.key, url: `/browse/${r.json.key}`, ...(unassigned ? { note: 'created unassigned' } : {}) });
    } else {
      created.push({ topic: g.topic, error: r.json?.errors || r.json?.errorMessages || 'Jira refused the request' });
    }
  }
  await kvs.set(sessionKey, { ...session, tasksCreated: already });
  return { issueType: issueType.name, created, skipped };
}
