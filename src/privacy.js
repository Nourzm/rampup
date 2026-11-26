// Personal data reporting (GDPR right to erasure), run weekly by a Forge scheduled trigger.
//
// RampUp stores Atlassian account IDs next to quiz data:
//   session:<accountId>              the person's quiz session and results
//   contrib:<space>:<accountId>      which questions that person already answered (calibration)
// Atlassian asks apps to report every stored account ID about once per 7-day cycle. For each
// account Atlassian reports as "closed", we must erase that person's data.
//
// What we do NOT erase: calib:<space> holds per-question counts (answers, correct, likelihood). It
// contains no account IDs, so it isn't personal data, and it can't be traced back to anyone.
// "updated" accounts need nothing: RampUp stores no profile data (names, emails, avatars) that
// could be out of date.
import { privacy } from '@forge/api';
import { kvs, WhereConditions } from '@forge/kvs';

// Reads every key/value pair whose key starts with prefix, page by page.
async function allWithPrefix(prefix) {
  const out = [];
  let cursor;
  do {
    let q = kvs.query().where('key', WhereConditions.beginsWith(prefix)).limit(100);
    if (cursor) q = q.cursor(cursor);
    const page = await q.getMany();
    out.push(...page.results);
    cursor = page.nextCursor;
  } while (cursor);
  return out;
}

// Account IDs are 1-128 characters of letters, digits, '-' and ':'. Never report anything else.
const VALID_ACCOUNT_ID = /^[A-Za-z0-9:-]{1,128}$/;

// accountId -> list of storage keys that belong to that person, plus when we stored the data.
export async function collectAccounts() {
  const accounts = new Map();
  const add = (accountId, key, when) => {
    if (!VALID_ACCOUNT_ID.test(accountId)) return;
    const a = accounts.get(accountId) || { keys: [], updatedAt: when };
    a.keys.push(key);
    if (when && (!a.updatedAt || when < a.updatedAt)) a.updatedAt = when; // oldest copy we hold
    accounts.set(accountId, a);
  };

  for (const { key, value } of await allWithPrefix('session:')) {
    add(key.slice('session:'.length), key, value?.startedAt);
  }
  for (const { key } of await allWithPrefix('contrib:')) {
    // contrib:<space>:<accountId>. Space keys never contain ':', so the id is everything after
    // the second ':' (account IDs themselves may contain ':').
    const rest = key.slice('contrib:'.length);
    add(rest.slice(rest.indexOf(':') + 1), key, undefined);
  }
  return accounts;
}

export async function weeklyReport() {
  const accounts = await collectAccounts();
  if (accounts.size === 0) return { reported: 0, erased: 0 };

  const now = new Date().toISOString();
  // The privacy helper splits the list into requests of at most 90 accounts by itself.
  const updates = await privacy.reportPersonalData(
    [...accounts.entries()].map(([accountId, a]) => ({ accountId, updatedAt: a.updatedAt || now })),
  );

  let erased = 0;
  for (const { accountId, status } of updates || []) {
    if (status !== 'closed') continue;
    for (const key of accounts.get(accountId)?.keys || []) {
      await kvs.delete(key);
      erased++;
    }
  }
  // No account IDs in the log, only counts.
  console.log(`Personal data report: ${accounts.size} account(s) reported, ${erased} record(s) erased.`);
  return { reported: accounts.size, erased };
}
