// Tests the weekly personal data report: what gets reported, and what gets erased.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';

const store = new Map();
let reported = [];
mock.module('@forge/kvs', {
  namedExports: {
    WhereConditions: { beginsWith: (p) => ({ beginsWith: p }) },
    kvs: {
      get: async (k) => structuredClone(store.get(k)),
      set: async (k, v) => { store.set(k, structuredClone(v)); },
      delete: async (k) => { store.delete(k); },
      query: () => {
        const state = { prefix: '', limit: 100, after: 0 };
        const q = {
          where: (_f, cond) => { state.prefix = cond.beginsWith; return q; },
          limit: (n) => { state.limit = n; return q; },
          cursor: (c) => { state.after = Number(c); return q; },
          getMany: async () => {
            const all = [...store.entries()].filter(([k]) => k.startsWith(state.prefix)).sort();
            const page = all.slice(state.after, state.after + state.limit);
            const next = state.after + state.limit < all.length ? String(state.after + state.limit) : undefined;
            return { results: page.map(([key, value]) => ({ key, value: structuredClone(value) })), nextCursor: next };
          },
        };
        return q;
      },
    },
  },
});
mock.module('@forge/api', {
  namedExports: {
    privacy: {
      // Atlassian's test IDs: "5be24ba3..." is a closed account.
      reportPersonalData: async (accounts) => {
        reported = accounts;
        return accounts.filter((a) => a.accountId.startsWith('closed')).map((a) => ({ accountId: a.accountId, status: 'closed' }))
          .concat(accounts.filter((a) => a.accountId.startsWith('renamed')).map((a) => ({ accountId: a.accountId, status: 'updated' })));
      },
    },
  },
});

const { weeklyReport, collectAccounts } = await import('../src/privacy.js');

function seed() {
  store.clear();
  store.set('bank:MSD', { questions: [] });
  store.set('calib:MSD', { bankId: 'b1', items: { q0: { n: 2, nCorrect: 1, loglik: [] } } });
  store.set('session:active-1', { spaceKey: 'MSD', startedAt: '2026-11-20T10:00:00.000Z' });
  store.set('contrib:MSD:active-1', { bankId: 'b1', ids: ['q0'] });
  store.set('session:closed-1', { spaceKey: 'MSD', startedAt: '2026-11-21T10:00:00.000Z' });
  store.set('contrib:MSD:closed-1', { bankId: 'b1', ids: ['q0'] });
  store.set('contrib:MAR:closed-1', { bankId: 'b2', ids: ['q3'] });
  store.set('session:renamed-1', { spaceKey: 'MSD', startedAt: '2026-11-22T10:00:00.000Z' });
  // Account IDs may contain ':' (e.g. "qm:..."): the id is everything after the space key.
  store.set('contrib:MSD:qm:abc-123', { bankId: 'b1', ids: ['q0'] });
}

test('every stored account id is reported once, with when we stored it', async () => {
  seed();
  await weeklyReport();
  const ids = reported.map((a) => a.accountId).sort();
  assert.deepEqual(ids, ['active-1', 'closed-1', 'qm:abc-123', 'renamed-1']);
  assert.equal(reported.find((a) => a.accountId === 'active-1').updatedAt, '2026-11-20T10:00:00.000Z');
  assert.ok(reported.every((a) => !Number.isNaN(Date.parse(a.updatedAt))));
});

test('a closed account loses its session and answers in every space; nothing else changes', async () => {
  seed();
  const r = await weeklyReport();
  assert.equal(r.erased, 3);
  for (const k of ['session:closed-1', 'contrib:MSD:closed-1', 'contrib:MAR:closed-1']) assert.equal(store.has(k), false, k);
  for (const k of ['session:active-1', 'contrib:MSD:active-1', 'session:renamed-1', 'bank:MSD', 'calib:MSD']) {
    assert.equal(store.has(k), true, k);
  }
});

test('nothing stored: nothing is reported', async () => {
  store.clear();
  reported = 'not called';
  const r = await weeklyReport();
  assert.equal(r.reported, 0);
  assert.equal(reported, 'not called');
});

test('invalid ids are never reported', async () => {
  store.clear();
  store.set('session:', { startedAt: '2026-11-20T10:00:00.000Z' });
  store.set('session:bad id!', { startedAt: '2026-11-20T10:00:00.000Z' });
  const accounts = await collectAccounts();
  assert.equal(accounts.size, 0);
});
