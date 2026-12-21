import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { PostgresEventStore } from '../src/postgres.js';
import { ShadowStore } from '../src/shadow-store.js';
import type { MessageSource } from '../src/shadow-pipeline.js';
import { WtsMessageReader, wtsMessageSource } from '../src/wts-reader.js';
import type { IncomingMessage } from '../src/messages.js';

const url = process.env.PG_TEST_DATABASE_URL;
test('PostgreSQL: deduplicação, concorrência, ordenação, bloqueio e rollback', { skip: !url }, async () => {
  if (!url) return;
  const parsed = new URL(url);
  assert.equal(parsed.pathname, '/ocullare_test', 'Use somente banco exclusivo ocullare_test');
  assert.ok(['127.0.0.1', 'localhost'].includes(parsed.hostname), 'Use somente PostgreSQL local de teste');
  // O consumidor varre a fila inteira; cada execução precisa de uma fila própria.
  const admin = new pg.Pool({ connectionString: url });
  const schema = `shadow_test_${randomUUID().replace(/-/g, '')}`;
  await admin.query(`CREATE SCHEMA "${schema}"`);
  parsed.searchParams.set('options', `-c search_path=${schema}`);
  const isolatedUrl = parsed.toString();
  const pool = new pg.Pool({ connectionString: isolatedUrl });
  const events = new PostgresEventStore(isolatedUrl);
  const workers = [new ShadowStore(isolatedUrl, 0), new ShadowStore(isolatedUrl, 0), new ShadowStore(isolatedUrl, 0)];
  const sid = `test-${randomUUID()}`;
  const payload = (id: string, text: string, contact = 'pessoa-a') => ({ sessionId: sid, contact: { id: contact }, lastMessage: { id, type: 'TEXT', text, createdAt: '2026-01-01T00:00:00.000Z' } });
  const add = (id: string, text: string, contact?: string) => events.accept({ channel: 'fixo', sessionId: sid, messageId: id, payload: payload(id, text, contact) });
  try {
    for (const file of ['001_incoming_events.sql', '002_shadow_processing.sql', '003_shadow_message_markers.sql', '004_outgoing_messages.sql']) await pool.query(await readFile(`migrations/${file}`, 'utf8'));
    assert.equal(await add('1', 'quero exame'), 'accepted');
    assert.equal(await add('1', 'quero exame'), 'duplicate');
    await add('2', '20/12/2026');
    // Fila concorrente: segundo evento não pode ultrapassar o primeiro.
    await Promise.all(workers.map(w => w.processNext()));
    await add('3', 'quero consulta', 'pessoa-b');
    await add('4', 'exames');
    await Promise.all(workers.map(w => w.processNext()));
    await Promise.all(workers.map(w => w.processNext()));
    const result = await pool.query(`SELECT e.message_id, r.status, r.route, r.reason
      FROM incoming_events e LEFT JOIN shadow_results r ON r.event_id=e.id
      WHERE e.channel='fixo' AND e.session_id=$1 ORDER BY e.id`, [sid]);
    assert.deepEqual(result.rows.map(x => [x.message_id, x.status, x.route]), [
      ['1', 'routed', 'exames'], ['2', 'routed', 'exames'], ['3', 'blocked', null], ['4', null, null]
    ]);
    assert.equal(result.rows[2].reason, 'contact_changed');
    // Um lock perdido pela queda de um consumidor volta a ficar disponível.
    const other = `${sid}-rollback`;
    await events.accept({ channel: 'movel', sessionId: other, messageId: 'x', payload: { ...payload('x', 'quero consulta'), sessionId: other } });
    const c = await pool.connect();
    try {
      await c.query('BEGIN');
      await c.query('SELECT id FROM incoming_events WHERE channel=$1 AND session_id=$2 FOR UPDATE', ['movel', other]);
      assert.equal(await workers[0]!.processNext(), 'idle');
      await c.query('ROLLBACK');
    } finally { c.release(); }
    assert.equal(await workers[0]!.processNext(), 'processed');
    const saved = await pool.query('SELECT r.status, r.route FROM shadow_results r JOIN incoming_events e ON e.id=r.event_id WHERE e.session_id=$1', [other]);
    assert.deepEqual(saved.rows, [{ status: 'routed', route: 'consulta' }]);
    // A janela é reiniciada por chegada recente; envelhecer o evento evita espera real no teste.
    const buffered = `${sid}-janela`;
    await events.accept({ channel: 'fixo', sessionId: buffered, messageId: 'a', payload: { ...payload('a', 'quero'), sessionId: buffered } });
    await events.accept({ channel: 'fixo', sessionId: buffered, messageId: 'b', payload: { ...payload('b', 'exame'), sessionId: buffered } });
    const delayed = new ShadowStore(isolatedUrl, 20000);
    try {
      assert.equal(await delayed.processNext(), 'idle');
      await pool.query("UPDATE incoming_events SET received_at = clock_timestamp() - interval '21 seconds' WHERE channel='fixo' AND session_id=$1", [buffered]);
      assert.equal(await delayed.processNext(), 'processed');
      const batch = await pool.query(`SELECT r.status, r.route FROM incoming_events e
        JOIN shadow_results r ON r.event_id=e.id WHERE e.session_id=$1 ORDER BY e.id`, [buffered]);
      assert.deepEqual(batch.rows, [{ status: 'routed', route: 'exames' }, { status: 'routed', route: 'exames' }]);
    } finally { await delayed.close(); }
    // Reentrega simultânea ao processamento não deve criar segundo evento nem travar.
    const concurrent = `${sid}-duplicada`;
    const input = { channel: 'movel' as const, sessionId: concurrent, messageId: 'dup', payload: { ...payload('dup', 'quero consulta'), sessionId: concurrent } };
    assert.equal(await events.accept(input), 'accepted');
    const concurrentResult = await Promise.race([
      Promise.all([workers[0]!.processNext(), events.accept(input)]),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('deadlock_detectado')), 5000))
    ]);
    assert.equal(concurrentResult[1], 'duplicate');
    const count = await pool.query('SELECT count(*)::int AS n FROM incoming_events WHERE channel=$1 AND session_id=$2', ['movel', concurrent]);
    assert.equal(count.rows[0].n, 1);
    // Uma busca lenta não mantém lock no banco: uma nova chegada invalida a captura anterior.
    const racing = `${sid}-race`;
    const first = { channel: 'fixo' as const, sessionId: racing, messageId: 'r1', payload: { ...payload('r1', 'quero'), sessionId: racing } };
    const second = { channel: 'fixo' as const, sessionId: racing, messageId: 'r2', payload: { ...payload('r2', 'exame'), sessionId: racing } };
    await events.accept(first);
    let started!: () => void, release!: () => void;
    const startedPromise = new Promise<void>(resolve => { started = resolve; });
    const gate = new Promise<void>(resolve => { release = resolve; });
    let firstCall = true;
    const source: MessageSource = { requiresMarker: false, async list(_c, _s, _a, local) {
      if (firstCall) { firstCall = false; started(); await gate; }
      return local;
    } };
    const racingWorker = new ShadowStore(isolatedUrl, 0, source);
    try {
      const run = racingWorker.processNext();
      await startedPromise;
      try {
        assert.equal(await Promise.race([events.accept(second), new Promise<never>((_, reject) => setTimeout(() => reject(new Error('lock_indevido')), 5000))]), 'accepted');
      } finally { release(); }
      assert.equal(await run, 'idle');
      assert.equal(await racingWorker.processNext(), 'processed');
      const rows = await pool.query(`SELECT r.status, r.route FROM incoming_events e JOIN shadow_results r ON r.event_id=e.id WHERE e.session_id=$1 ORDER BY e.id`, [racing]);
      assert.deepEqual(rows.rows, [{ status: 'routed', route: 'exames' }, { status: 'routed', route: 'exames' }]);
    } finally { await racingWorker.close(); }
    // Pipeline integrado ao worker, com histórico e áudio simulados.
    const remoteSession = `${sid}-remote`;
    const remote: IncomingMessage[] = [{ id: 'h1', type: 'TEXT', text: 'quero exame', createdAt: '2026-01-01T00:00:01Z', direction: 'FROM_HUB', origin: 'GATEWAY' }];
    const fakeFetch: typeof fetch = async () => new Response(JSON.stringify({ items: remote }));
    const mockMedia = { transcribe: async () => '20/12/2026', analyzeImage: async () => 'imagem', extractPdf: async () => 'pdf' };
    const wtsWorker = new ShadowStore(isolatedUrl, 0, wtsMessageSource(new WtsMessageReader(fakeFetch, { name: 'Authorization', value: 'fake' })), mockMedia);
    try {
      await events.accept({ channel: 'fixo', sessionId: remoteSession, messageId: 'h1', payload: { sessionId: remoteSession, contact: { id: 'pessoa-a' }, lastMessage: remote[0] } });
      assert.equal(await wtsWorker.processNext(), 'processed');
      remote.push({ id: 'h2', type: 'FILE', createdAt: '2026-01-01T00:00:02Z', direction: 'FROM_HUB', origin: 'GATEWAY', details: { file: { mimeType: 'audio/ogg', publicUrl: 'https://example.invalid/audio' } } });
      await events.accept({ channel: 'fixo', sessionId: remoteSession, messageId: 'h2', payload: { sessionId: remoteSession, contact: { id: 'pessoa-a' }, lastMessage: { ...remote[1], file: remote[1]!.details!.file } } });
      assert.equal(await wtsWorker.processNext(), 'processed');
      const marker = await pool.query('SELECT last_message_id FROM shadow_sessions WHERE channel=$1 AND session_id=$2', ['fixo', remoteSession]);
      assert.equal(marker.rows[0].last_message_id, 'h2');
      const observed = await pool.query(`SELECT r.route FROM incoming_events e JOIN shadow_results r ON r.event_id=e.id WHERE e.session_id=$1 ORDER BY e.id`, [remoteSession]);
      assert.deepEqual(observed.rows, [{ route: 'exames' }, { route: 'exames' }]);
    } finally { await wtsWorker.close(); }
  } finally {
    await Promise.all(workers.map(w => w.close())); await events.close(); await pool.end();
    try { await admin.query(`DROP SCHEMA "${schema}" CASCADE`); } finally { await admin.end(); }
  }
});
