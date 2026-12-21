import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer, addUser } from './helpers.js';
import { migrate } from '../server/db.js';

const enquiry = { name: 'Ana', email: 'ana@example.org', message: 'Hello' };
async function setup(t, clock) {
  const server = await startTestServer({ clock });
  t.after(server.close);
  addUser(server.db, { id: 1, role: 'manager', team: 'sales' });
  return server;
}

test('digest includes both ends of yesterday in India, independent of host time', async (t) => {
  const { db, request } = await setup(t, () => new Date('2026-01-01T03:30:00Z'));
  const insert = db.prepare(
    "INSERT INTO leads(name,email,message,created_at) VALUES (?, 'a@example.org','Hi',?)",
  );
  insert.run('Before', '2025-12-30T18:29:59.999Z');
  insert.run('First', '2025-12-30T18:30:00.000Z');
  insert.run('Last', '2025-12-31T18:29:59.999Z');
  insert.run('After', '2025-12-31T18:30:00.000Z');
  const { body } = await request('/api/internal/digest', { method: 'POST' });
  assert.equal(body.date, '2025-12-31');
  assert.equal(body.count, 2);
  const mail = db.prepare('SELECT body FROM outbox').get().body;
  assert.match(mail, /First[\s\S]*Last/);
  assert.doesNotMatch(mail, /Before|After/);
  assert.equal(body.leads, undefined);
});

test('a cold reader counts persisted leads and rolls over without another write', async (t) => {
  let now = new Date('2026-01-01T18:29:59.999Z');
  const { db, request } = await setup(t, () => now);
  db.exec(
    "INSERT INTO leads(name,email,message,created_at) VALUES ('A','a@example.org','Hi','2025-12-31T18:30:00.000Z')",
  );
  const count = async () => (await request('/api/stats')).body.leadsToday;
  assert.equal(await count(), 1);
  await request('/api/leads', { method: 'POST', body: enquiry });
  assert.equal(await count(), 2);
  now = new Date('2026-01-01T18:30:00.000Z');
  assert.equal(await count(), 0);
});

test('listing 400 leads needs only authentication and one data query', async (t) => {
  const { db, request } = await setup(t);
  for (let i = 0; i < 400; i++)
    db.prepare("INSERT INTO leads(name,email,message,owner_id) VALUES ('A','a@example.org','Hi',?)").run(
      i % 2 ? 1 : null,
    );
  db.exec("INSERT INTO notes(lead_id,author_id,body) VALUES (2,1,'one'),(2,1,'two')");
  const prepare = t.mock.method(db, 'prepare');
  const { body } = await request('/api/leads', { userId: 1 });
  assert.equal(body.length, 400);
  const owned = body.find((l) => l.id === 2);
  assert.equal(owned.owner_name, 'User 1');
  assert.equal(owned.notes_count, 2);
  const free = body.find((l) => l.id === 1);
  assert.equal(free.owner_name, null);
  assert.equal(free.notes_count, 0);
  assert.equal(prepare.mock.callCount(), 2);
});

test('team scope covers list, direct reads and note writes', async (t) => {
  const { db, request } = await setup(t);
  addUser(db, { id: 2, role: 'admin', team: 'sales' });
  addUser(db, { id: 3, role: 'member', team: 'sales' });
  db.exec(
    "INSERT INTO leads(name,email,message,team,owner_id) VALUES ('A','a@b','Hi','accounts',NULL),('B','b@c','Hi','sales',1),('C','c@d','Hi','sales',NULL)",
  );
  for (const [userId, ids] of [
    [1, [2, 3]],
    [2, [1, 2, 3]],
    [3, [3]],
  ]) {
    const list = await request('/api/leads', { userId });
    assert.deepEqual(list.body.map((l) => l.id).sort(), ids);
    for (const id of [1, 2, 3]) {
      const path = '/api/leads/' + id;
      assert.equal((await request(path, { userId })).status, ids.includes(id) ? 200 : 404);
      assert.equal(
        (await request(path + '/notes', { userId, method: 'POST', body: { text: 'Note' } })).status,
        ids.includes(id) ? 201 : 404,
      );
    }
  }
});

test('upgrade from 003 restores missing content and preserves edits', async (t) => {
  const { db, request } = await setup(t);
  db.exec(`DELETE FROM schema_migrations WHERE name = '004_restore_notes.sql';
 INSERT INTO leads(name,email,message) VALUES ('A','a@b','Hi');
 INSERT INTO notes(lead_id,author_id,body,content) VALUES (1,1,'legacy',NULL),(1,1,'old','edited')`);
  migrate(db);
  assert.deepEqual(migrate(db), []);
  const { body } = await request('/api/leads/1', { userId: 1 });
  assert.deepEqual(body.notes.map((n) => n.text).sort(), ['edited', 'legacy']);
});

test('concurrent retries produce one lead and one thank-you', async (t) => {
  const { db, request } = await setup(t);
  const send = (submission_id) =>
    request('/api/leads', { method: 'POST', body: { ...enquiry, submission_id } });
  const results = await Promise.all([send('same'), send('same')]);
  assert.equal(results[0].body.id, results[1].body.id);
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 201]);
  assert.equal((await send('same')).status, 200);
  for (const key of ['other', null, null]) assert.equal((await send(key)).status, 201);
  for (const table of ['leads', 'outbox'])
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM ' + table).get().n, 4);
});

test('existing duplicates keep their rows and notes when the retry index is installed', async (t) => {
  const { db, request } = await setup(t);
  db.exec(`
    DROP INDEX leads_by_submission;
    DELETE FROM schema_migrations WHERE name = '006_submission_keys.sql';
    INSERT INTO leads(name,email,message,submission_id) VALUES
      ('Ana','ana@example.org','Hello','same'),('Ana','ana@example.org','Hello','same');
    INSERT INTO notes(lead_id,author_id,body,content) VALUES (2,1,'keep','keep');
  `);
  migrate(db);
  const replay = await request('/api/leads', { method: 'POST', body: { ...enquiry, submission_id: 'same' } });
  assert.deepEqual(replay, { status: 200, body: { id: 1 } });
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM leads').get().n, 2);
  assert.equal(db.prepare('SELECT lead_id FROM notes').get().lead_id, 2);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM outbox').get().n, 0);
});

test('a changed enquiry cannot silently reuse an earlier receipt', async (t) => {
  const { db, request } = await setup(t);
  const send = (message) => request('/api/leads', {
    method: 'POST', body: { ...enquiry, message, submission_id: 'receipt' },
  });
  assert.equal((await send('First')).status, 201);
  assert.equal((await send('Edited')).status, 409);
  assert.equal(db.prepare('SELECT message FROM leads').get().message, 'First');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM outbox').get().n, 1);
});

test('malformed email addresses produce no receipt or mail', async (t) => {
  const { db, request } = await setup(t);
  for (const email of ['@', 'x@@y', 'a b@example.com']) {
    const result = await request('/api/leads', { method: 'POST', body: { ...enquiry, email } });
    assert.equal(result.status, 400);
  }
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM leads').get().n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM outbox').get().n, 0);
});

test('invalid note text returns a JSON validation error', async (t) => {
  const { request } = await setup(t);
  for (const text of [42, {}, '  ']) {
    const result = await request('/api/leads/1/notes', { method: 'POST', userId: 1, body: { text } });
    assert.equal(result.status, 400);
    assert.ok(result.body.error);
  }
});
