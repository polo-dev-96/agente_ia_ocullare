import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { PostgresOutbox, WtsSender, deliverOnce } from '../src/outgoing.js';

const url = process.env.PG_TEST_DATABASE_URL;
test('PostgreSQL: intenção única, escrita concorrente e conciliação pendente', { skip: !url }, async () => {
  if (!url) return;
  const u = new URL(url);
  assert.equal(u.pathname, '/ocullare_test'); assert.ok(['127.0.0.1', 'localhost'].includes(u.hostname));
  const db = new pg.Pool({ connectionString: url });
  const outbox = new PostgresOutbox(url);
  const request = { channel: 'fixo' as const, sessionId: `teste-${randomUUID()}`, responseKey: 'resposta-1', sender: 'fixo-ficticio', recipient: 'paciente-ficticio', text: 'Teste fictício' };
  try {
    await db.query(await readFile('migrations/004_outgoing_messages.sql', 'utf8'));
    const [id1, id2] = await Promise.all([outbox.enqueue(request), outbox.enqueue(request)]);
    assert.equal(id1, id2);
    await assert.rejects(outbox.enqueue({ ...request, text: 'Outra mensagem' }), /outgoing_idempotency_conflict/);
    let calls = 0;
    const sender = new WtsSender('token-ficticio', async () => { calls++; return new Response(null, { status: 202 }); });
    const results = await Promise.all([deliverOnce(outbox, sender, id1), deliverOnce(outbox, sender, id1)]);
    assert.deepEqual(results.map(x => x.status).sort(), ['accepted', 'not_claimed']); assert.equal(calls, 1);
    const sent = await db.query('SELECT status,http_status FROM outgoing_messages WHERE id=$1', [id1]);
    assert.deepEqual(sent.rows, [{ status: 'accepted', http_status: 202 }]);
    const other = await outbox.enqueue({ ...request, responseKey: 'resposta-2' });
    assert.ok(await outbox.claim(other)); // Simula interrupção depois do registro de tentativa.
    assert.deepEqual(await deliverOnce(outbox, sender, other), { status: 'not_claimed' });
    const stranded = await db.query('SELECT status FROM outgoing_messages WHERE id=$1', [other]);
    assert.equal(stranded.rows[0].status, 'sending'); assert.equal(calls, 1);
  } finally { await outbox.close(); await db.end(); }
});
