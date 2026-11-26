// Tests create-learning-tasks against a fake Jira: issue-type lookup, ADF links,
// no duplicates on a second run, and the unassigned fallback.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';

const store = new Map();
const jira = { types: [{ id: '10001', name: 'Task', subtask: false }, { id: '10005', name: 'Sub-task', subtask: true }], assignable: true, created: [] };
const json = (status, body) => ({ ok: status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });

mock.module('@forge/kvs', {
  namedExports: {
    kvs: {
      get: async (k) => structuredClone(store.get(k)),
      set: async (k, v) => { store.set(k, structuredClone(v)); },
    },
  },
});
mock.module('@forge/api', {
  defaultExport: {
    asUser: () => ({
      requestJira: async (path, init) => {
        if (path.includes('/issuetypes')) return json(200, { issueTypes: jira.types });
        if (path === '/rest/api/3/issue') {
          const { fields } = JSON.parse(init.body);
          if (fields.assignee && !jira.assignable) return json(400, { errors: { assignee: 'User cannot be assigned' } });
          const key = `MSD-${100 + jira.created.length}`;
          jira.created.push({ key, fields });
          return json(201, { key });
        }
        return json(404, {});
      },
    }),
  },
  namedExports: { route: (s, ...v) => s.reduce((a, p, i) => a + p + (i < v.length ? v[i] : ''), '') },
});

const { createLearningTasks } = await import('../src/index.js');
const ctx = { principal: { accountId: 'hire-1' } };

// A stored bank and a session where "Compliance" is a clear gap and "Stack" is strong.
function seed() {
  store.clear();
  jira.created = [];
  const q = (topic, i, url) => ({ id: `${topic}${i}`, topic, difficulty: 'medium', question: `${topic}${i}?`, options: ['a', 'b', 'c', 'd'], answerIndex: 0, sourceTitle: `${topic} page`, sourceUrl: url });
  store.set('bank:MSD', { questions: [q('Stack', 0, 'https://x.test/stack'), q('Compliance', 0, 'https://x.test/audit'), q('Compliance', 1, '/browse/MSD-14')] });
  const grid = 101;
  const at = (m) => Array.from({ length: grid }, (_, i) => Math.exp(-(((i / 100) - m) ** 2) / 0.002));
  const norm = (a) => { const s = a.reduce((x, y) => x + y, 0); return a.map((v) => v / s); };
  store.set('session:hire-1', { spaceKey: 'MSD', posteriors: { Stack: norm(at(0.9)), Compliance: norm(at(0.2)) }, asked: ['Stack0'], answers: [] });
}

test('creates one task per gap, with the right type, label and reading links', async () => {
  seed();
  const r = await createLearningTasks({ jiraProject: 'msd' }, ctx);
  assert.equal(r.issueType, 'Task');
  assert.equal(r.created.length, 1);
  assert.equal(r.created[0].topic, 'Compliance');
  const { fields } = jira.created[0];
  assert.equal(fields.project.key, 'MSD', 'project key is normalised');
  assert.equal(fields.issuetype.id, '10001');
  assert.deepEqual(fields.labels, ['rampup-onboarding']);
  assert.deepEqual(fields.assignee, { id: 'hire-1' });
  const items = fields.description.content[1].content;
  const linked = items.map((li) => li.content[0].content[0]);
  assert.ok(linked.some((t) => t.marks?.[0]?.attrs.href === 'https://x.test/audit'), 'absolute URLs become links');
  assert.ok(linked.some((t) => t.text && !t.marks), 'relative URLs stay plain text');
});

test('a second run creates no duplicates', async () => {
  const r = await createLearningTasks({ jiraProject: 'MSD' }, ctx);
  assert.equal(r.created.length, 0);
  assert.equal(r.skipped[0].reason, 'already created');
  assert.equal(jira.created.length, 1);
});

test('falls back to another issue type and to unassigned when needed', async () => {
  seed();
  jira.types = [{ id: '10002', name: 'Story', subtask: false }];
  jira.assignable = false;
  const r = await createLearningTasks({ jiraProject: 'MSD' }, ctx);
  assert.equal(r.issueType, 'Story');
  assert.equal(r.created[0].note, 'created unassigned');
  assert.equal(jira.created[0].fields.assignee, undefined);
});

test('localised sites: picks "Tâche" (untranslated Task), never the Epic listed first', async () => {
  seed();
  jira.assignable = true;
  // Exactly what the demo site (French) returns for MSD.
  jira.types = [
    { id: '10000', name: 'Epic', untranslatedName: 'Epic', subtask: false, hierarchyLevel: 1 },
    { id: '10002', name: 'Tâche', untranslatedName: 'Task', subtask: false, hierarchyLevel: 0 },
    { id: '10003', name: 'Sous-tâche', untranslatedName: 'Sub-task', subtask: true, hierarchyLevel: -1 },
    { id: '10005', name: 'Bug', untranslatedName: 'Bug', subtask: false, hierarchyLevel: 0 },
  ];
  const r = await createLearningTasks({ jiraProject: 'MSD' }, ctx);
  assert.equal(r.issueType, 'Tâche');
  assert.equal(jira.created[0].fields.issuetype.id, '10002');
});

test('without Task, prefers Story over Bug and never Epic', async () => {
  seed();
  jira.types = [
    { id: '1', name: 'Epic', subtask: false, hierarchyLevel: 1 },
    { id: '2', name: 'Bug', subtask: false, hierarchyLevel: 0 },
    { id: '3', name: 'Story', subtask: false, hierarchyLevel: 0 },
  ];
  const r = await createLearningTasks({ jiraProject: 'MSD' }, ctx);
  assert.equal(r.issueType, 'Story');
});

test('asks for a project key when none is given', async () => {
  const r = await createLearningTasks({}, ctx);
  assert.match(r.error, /Jira project/);
});
