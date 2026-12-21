import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { PostgresEventStore } from '../src/postgres.js';
import { TestAgentStore } from '../src/test-agent-store.js';
import { loadSystemPrompt } from '../src/prompts.js';
import type { ModelAdapter } from '../src/main-agent.js';
import { PostgresOutbox, WtsSender, deliverOnce } from '../src/outgoing.js';
import { PostgresChatbotContinuations, WtsChatbot } from '../src/wts-chatbot.js';

const url = process.env.PG_TEST_DATABASE_URL;
test('worker retoma eventos pendentes após reiniciar e só consome canais habilitados', { skip: !url }, async () => {
  if (!url) return;
  const parsed = new URL(url); assert.equal(parsed.pathname, '/ocullare_test'); assert.ok(['127.0.0.1', 'localhost'].includes(parsed.hostname));
  const pool = new pg.Pool({ connectionString: url }); const events = new PostgresEventStore(url);
  for (const file of ['001_incoming_events.sql', '004_outgoing_messages.sql', '005_test_agent.sql', '006_test_delivery.sql']) await pool.query(await readFile(`migrations/${file}`, 'utf8'));
  const sid = `retomada-${randomUUID()}`;
  const add = (channel: 'fixo' | 'movel', id: string) => events.accept({ channel, sessionId: sid, messageId: id,
    payload: { sessionId: sid, contact: { id: 'contato', phonenumber: '+55|00000000000' }, lastMessage: { id, type: 'TEXT', text: 'Quero consulta', createdAt: '2026-11-23T17:00:00Z' } } });
  const deps = { prompts: { consulta: 'Consulta', exames: 'Exames' }, model: (): ModelAdapter => ({ async step() { return { type: 'final', text: 'Resposta fictícia' }; } }),
    clinic: { async specialties() { throw new Error('não chamar'); }, async doctors() { throw new Error('não chamar'); } },
    delivery: { senders: { fixo: 'fixo', movel: 'movel' } } };
  const first = new TestAgentStore(url, { ...deps, enabledChannels: ['fixo'] });
  const resumed = new TestAgentStore(url, { ...deps, enabledChannels: ['fixo','movel'] });
  try {
    await add('movel', 'm'); await add('fixo', 'f');
    assert.equal(await first.processNext(sid, '0'), 'simulated');
    assert.equal(await first.processNext(sid, '0'), 'idle');
    assert.equal(await resumed.processNext(sid, '0'), 'simulated');
    assert.equal(await resumed.processNext(sid, '0'), 'idle');
    const rows = await pool.query('SELECT e.channel,o.sender FROM incoming_events e JOIN test_delivery_results r ON r.event_id=e.id JOIN outgoing_messages o ON r.outgoing_id=o.id WHERE e.session_id=$1 ORDER BY e.channel', [sid]);
    assert.deepEqual(rows.rows, [{ channel: 'fixo', sender: 'fixo' }, { channel: 'movel', sender: 'movel' }]);
  } finally { await first.close(); await resumed.close(); await events.close(); await pool.end(); }
});
test('supervisor mantém troca pendente isolada por canal e sessão', { skip: !url }, async () => {
  if (!url) return;
  const parsed = new URL(url); assert.equal(parsed.pathname, '/ocullare_test'); assert.ok(['127.0.0.1', 'localhost'].includes(parsed.hostname));
  const pool = new pg.Pool({ connectionString: url }); const events = new PostgresEventStore(url);
  for (const file of ['001_incoming_events.sql', '005_test_agent.sql']) await pool.query(await readFile(`migrations/${file}`, 'utf8'));
  const sid = `isolamento-${randomUUID()}`;
  const store = new TestAgentStore(url, { prompts: { consulta: 'Consulta', exames: 'Exames' },
    model: () => ({ async step() { return { type: 'final' as const, text: 'Resposta simulada' }; } }),
    clinic: { async specialties() { return { statusCode: 200, body: [] }; }, async doctors() { return { statusCode: 200, body: [] }; } },
    supervisor: { async classify({ message }) { return { destino: message.includes('exame') ? 'exames' as const : 'consulta' as const, solicitou_troca: message.includes('exame') }; } } });
  const add = (channel: 'fixo' | 'movel', sessionId: string, id: string, text: string, time: string) => events.accept({ channel, sessionId, messageId: id,
    payload: { sessionId, contact: { id: 'contato' }, lastMessage: { id, type: 'TEXT', text, createdAt: time } } });
  try {
    await add('fixo', sid, 'a', 'quero consulta', '2026-11-23T17:00:00Z'); await store.processNext(sid);
    await add('fixo', sid, 'b', 'quero exame', '2026-11-23T17:01:00Z'); await store.processNext(sid);
    await add('movel', sid, 'c', 'quero consulta', '2026-11-23T17:02:00Z'); await store.processNext(sid);
    await add('fixo', `${sid}-outra`, 'd', 'quero consulta', '2026-11-23T17:03:00Z'); await store.processNext(`${sid}-outra`);
    const states = await pool.query('SELECT channel, session_id, consultation FROM test_agent_sessions WHERE session_id=$1 OR session_id=$2', [sid, `${sid}-outra`]);
    assert.equal(states.rows.length, 3);
    assert.ok(states.rows.find(r => r.channel === 'fixo' && r.session_id === sid).consultation.supervisor_troca_pendente);
    assert.equal(states.rows.find(r => r.channel === 'movel').consultation.supervisor_troca_pendente, undefined);
    assert.equal(states.rows.find(r => r.session_id !== sid).consultation.supervisor_troca_pendente, undefined);
    await add('fixo', sid, 'e', 'sim', '2026-11-23T17:04:00Z'); await store.processNext(sid);
    const saved = await pool.query('SELECT channel, consultation, exams FROM test_agent_sessions WHERE session_id=$1 ORDER BY channel', [sid]);
    assert.equal(saved.rows[0].exams.ativo, true); assert.equal(saved.rows[1].consultation.modulo_rota_ocullare, 'consulta');
  } finally { await store.close(); await events.close(); await pool.end(); }
});
test('agrupa mensagens da mesma conversa após a janela e produz apenas um envio', { skip: !url }, async () => {
  if (!url) return;
  const parsed = new URL(url); assert.equal(parsed.pathname, '/ocullare_test'); assert.ok(['127.0.0.1', 'localhost'].includes(parsed.hostname));
  const pool = new pg.Pool({ connectionString: url }); const events = new PostgresEventStore(url);
  for (const file of ['001_incoming_events.sql', '004_outgoing_messages.sql', '005_test_agent.sql', '006_test_delivery.sql']) await pool.query(await readFile(`migrations/${file}`, 'utf8'));
  const prompts = { consulta: await loadSystemPrompt('consulta'), exames: await loadSystemPrompt('exames') };
  const sid = `lote-teste-${randomUUID()}`; let calls = 0; let inputText = '';
  const deps = { prompts, bufferWindowMs: 1000, model: (): ModelAdapter => ({ async step(input) { calls++; inputText = input.transcript.at(-1)!.text; return { type: 'final', text: 'Resposta agrupada' }; } }),
    clinic: { async specialties() { return { statusCode: 200, body: [] }; }, async doctors() { return { statusCode: 200, body: [] }; } },
    delivery: { senders: { fixo: 'fixo', movel: 'movel' } } };
  const workers = [new TestAgentStore(url, deps), new TestAgentStore(url, deps)];
  const add = (id: string, text: string, time: string) => events.accept({ channel: 'fixo', sessionId: sid, messageId: id, payload: {
    sessionId: sid, contact: { id: 'contato', phonenumber: '+55|92999999999' }, lastMessage: { id, type: 'TEXT', text, createdAt: time } } });
  try {
    const watermark = await workers[0]!.lastEventId();
    await add('m1', 'Quero consulta', '2026-11-23T17:00:00Z');
    assert.equal(await workers[0]!.processNext(sid, watermark), 'idle');
    await add('m2', 'pela manhã', '2026-11-23T17:00:01Z');
    await pool.query("UPDATE incoming_events SET received_at=now()-interval '5 seconds' WHERE session_id=$1 AND message_id='m1'", [sid]);
    assert.equal(await workers[0]!.processNext(sid, watermark), 'idle');
    await pool.query("UPDATE incoming_events SET received_at=now()-interval '5 seconds' WHERE session_id=$1", [sid]);
    await Promise.all(workers.map(w => w.processNext(sid, watermark)));
    const result = await pool.query(`SELECT r.outgoing_id,r.status FROM incoming_events e JOIN test_delivery_results r ON r.event_id=e.id WHERE e.session_id=$1 ORDER BY e.id`, [sid]);
    assert.equal(result.rows.length, 2); assert.equal(result.rows[0].outgoing_id, result.rows[1].outgoing_id);
    assert.equal(calls, 1); assert.equal(inputText, 'Quero consulta\npela manhã');
    const saved = await pool.query('SELECT last_message_id,history FROM test_delivery_sessions WHERE session_id=$1', [sid]);
    assert.equal(saved.rows[0].last_message_id, 'm2'); assert.equal(saved.rows[0].history[0].text, inputText);
  } finally { await Promise.all(workers.map(w => w.close())); await events.close(); await pool.end(); }
});
test('processamento de teste persiste contexto e impede concorrência na mesma sessão', { skip: !url }, async () => {
  if (!url) return;
  const parsed = new URL(url); assert.equal(parsed.pathname, '/ocullare_test'); assert.ok(['127.0.0.1', 'localhost'].includes(parsed.hostname));
  const pool = new pg.Pool({ connectionString: url }); const events = new PostgresEventStore(url);
  for (const file of ['001_incoming_events.sql', '005_test_agent.sql']) await pool.query(await readFile(`migrations/${file}`, 'utf8'));
  const sid = `agente-teste-${randomUUID()}`;
  const prompts = { consulta: await loadSystemPrompt('consulta'), exames: await loadSystemPrompt('exames') };
  let calls = 0; let sawHistory = false;
  const deps = { prompts, model: (): ModelAdapter => ({ async step(input) { calls++; if (input.transcript.some(x => x.text === 'Resposta fictícia 1')) sawHistory = true; return { type: 'final', text: `Resposta fictícia ${calls}` }; } }),
    clinic: { async specialties() { return { statusCode: 200, body: [] }; }, async doctors() { return { statusCode: 200, body: [] }; } } };
  const workers = [new TestAgentStore(url, deps), new TestAgentStore(url, deps)];
  const add = async (id: string, text: string, date: string) => events.accept({ channel: 'fixo', sessionId: sid, messageId: id,
    payload: { sessionId: sid, contact: { id: 'contato-ficticio', name: 'Pessoa Fictícia' }, lastMessage: { id, type: 'TEXT', text, createdAt: date } } });
  try {
    await add('m1', 'Quero consulta', '2026-11-23T17:00:00Z');
    await add('m2', 'Sem preferência', '2026-11-23T17:01:00Z');
    await Promise.all(workers.map(w => w.processNext(sid)));
    await workers[0]!.processNext(sid);
    const result = await pool.query(`SELECT r.status,r.response FROM test_agent_results r JOIN incoming_events e ON e.id=r.event_id WHERE e.session_id=$1 ORDER BY e.id`, [sid]);
    assert.deepEqual(result.rows, [{ status: 'simulated', response: 'Resposta fictícia 1' }, { status: 'simulated', response: 'Resposta fictícia 2' }]);
    assert.equal(calls, 2); assert.equal(sawHistory, true);
    const state = await pool.query('SELECT history,last_message_id FROM test_agent_sessions WHERE session_id=$1', [sid]);
    assert.equal(state.rows[0].last_message_id, 'm2'); assert.equal(state.rows[0].history.length, 4);
    await events.accept({ channel: 'fixo', sessionId: sid, messageId: 'm3', payload: { sessionId: sid, contact: { id: 'outro-contato' },
      lastMessage: { id: 'm3', type: 'TEXT', text: 'Outra pessoa', createdAt: '2026-11-23T17:02:00Z' } } });
    assert.equal(await workers[0]!.processNext(sid), 'blocked'); assert.equal(calls, 2);
    const blocked = await pool.query(`SELECT r.reason FROM test_agent_results r JOIN incoming_events e ON e.id=r.event_id WHERE e.session_id=$1 AND e.message_id='m3'`, [sid]);
    assert.equal(blocked.rows[0].reason, 'contact_changed');
  } finally { await Promise.all(workers.map(w => w.close())); await events.close(); await pool.end(); }
});

test('continuação do chatbot ocorre uma vez após envio e libera próxima mensagem', { skip: !url }, async () => {
  if (!url) return;
  const parsed = new URL(url); assert.equal(parsed.pathname, '/ocullare_test'); assert.ok(['127.0.0.1', 'localhost'].includes(parsed.hostname));
  const pool = new pg.Pool({ connectionString: url }); const events = new PostgresEventStore(url); const outbox = new PostgresOutbox(url);
  const continuations = new PostgresChatbotContinuations(url);
  for (const file of ['001_incoming_events.sql', '004_outgoing_messages.sql', '005_test_agent.sql', '006_test_delivery.sql', '008_test_chatbot_continuations.sql', '009_test_chatbot_diagnostics.sql']) await pool.query(await readFile(`migrations/${file}`, 'utf8'));
  const prompts = { consulta: await loadSystemPrompt('consulta'), exames: await loadSystemPrompt('exames') };
  const sid = `continuacao-teste-${randomUUID()}`; const order: string[] = [];
  const store = new TestAgentStore(url, { prompts, model: (): ModelAdapter => ({ async step() { return { type: 'final', text: 'Resposta fictícia' }; } }),
    clinic: { async specialties() { return { statusCode: 200, body: [] }; }, async doctors() { return { statusCode: 200, body: [] }; } },
    delivery: { senders: { fixo: 'fixo', movel: 'movel' }, resumeChatbot: true } });
  const sender = new WtsSender('token', async () => { order.push('mensagem'); return new Response(null, { status: 200 }); });
  const chatbot = new WtsChatbot('token', { fixo: 'chave', movel: '' }, async (_url, init) => {
    const body = JSON.parse(String(init?.body)); assert.equal(body.to, '(92) 99999-9999'); order.push('chatbot'); return new Response(null, { status: 200 });
  });
  const add = (id: string, time: string) => events.accept({ channel: 'fixo', sessionId: sid, messageId: id, payload: {
    sessionId: sid, contact: { id: 'contato', phonenumber: '+55|92999999999', 'display-phonenumber': '(92) 99999-9999' }, lastMessage: { id, type: 'TEXT', text: 'Quero consulta', createdAt: time } } });
  try {
    const watermark = await store.lastEventId(); await add('m1', '2026-11-23T17:00:00Z'); await add('m2', '2026-11-23T17:01:00Z');
    assert.equal(await store.processNext(sid, watermark), 'simulated');
    const id = await store.nextPendingDelivery(watermark); assert.ok(id);
    assert.equal(await continuations.next(watermark), null);
    assert.equal((await deliverOnce(outbox, sender, id)).status, 'accepted');
    assert.equal(await store.processNext(sid, watermark), 'idle');
    assert.equal(await continuations.next(watermark), id);
    assert.equal((await continuations.run(id, chatbot)).status, 'accepted');
    assert.equal((await continuations.run(id, chatbot)).status, 'not_claimed');
    assert.deepEqual(order, ['mensagem', 'chatbot']);
    assert.equal(await store.processNext(sid, watermark), 'simulated');
    const second = await store.nextPendingDelivery(watermark); assert.ok(second);
    assert.equal((await deliverOnce(outbox, sender, second)).status, 'accepted');
    await add('m3', '2026-11-23T17:02:00Z');
    const unavailable = new WtsChatbot('token', { fixo: 'chave', movel: '' }, async () => { throw new TypeError('falha de rede'); });
    assert.equal((await continuations.run(second, unavailable)).status, 'unknown');
    assert.equal(await store.processNext(sid, watermark), 'idle');
    await add('m4', '2026-11-23T17:03:00Z');
    assert.equal(await store.processNext(sid, watermark), 'simulated');
    const previous = await pool.query('SELECT status FROM test_chatbot_continuations WHERE outgoing_id=$1', [second]);
    assert.equal(previous.rows[0].status, 'unknown');
    assert.equal((await continuations.run(second, chatbot)).status, 'not_claimed');
  } finally { await store.close(); await outbox.close(); await continuations.close(); await events.close(); await pool.end(); }
});

test('envio de teste é atômico, não duplica e espera a aceitação anterior', { skip: !url }, async () => {
  if (!url) return;
  const parsed = new URL(url); assert.equal(parsed.pathname, '/ocullare_test'); assert.ok(['127.0.0.1', 'localhost'].includes(parsed.hostname));
  const pool = new pg.Pool({ connectionString: url }); const events = new PostgresEventStore(url); const outbox = new PostgresOutbox(url);
  for (const file of ['001_incoming_events.sql', '004_outgoing_messages.sql', '005_test_agent.sql', '006_test_delivery.sql']) await pool.query(await readFile(`migrations/${file}`, 'utf8'));
  const prompts = { consulta: await loadSystemPrompt('consulta'), exames: await loadSystemPrompt('exames') };
  const sid = `envio-teste-${randomUUID()}`; let sends = 0;
  const store = new TestAgentStore(url, { prompts, model: (): ModelAdapter => ({ async step() { return { type: 'final', text: 'Resposta fictícia' }; } }),
    clinic: { async specialties() { return { statusCode: 200, body: [] }; }, async doctors() { return { statusCode: 200, body: [] }; } },
    delivery: { senders: { fixo: 'remetente-ficticio', movel: 'remetente-ficticio' } } });
  const sender = new WtsSender('token-ficticio', async () => { sends++; return new Response('{}', { status: 200 }); });
  const add = (id: string, time: string) => events.accept({ channel: 'fixo', sessionId: sid, messageId: id, payload: {
    sessionId: sid, contact: { id: 'contato-ficticio', phonenumber: '+55|00000000000' }, lastMessage: { id, type: 'TEXT', text: 'Quero consulta', createdAt: time } } });
  try {
    const watermark = await store.lastEventId();
    await add('m1', '2026-11-23T17:00:00Z'); await add('m2', '2026-11-23T17:01:00Z');
    assert.equal(await store.processNext(sid, watermark), 'simulated');
    assert.equal(await store.processNext(sid, watermark), 'idle');
    const id = await store.nextPendingDelivery(watermark); assert.ok(id);
    assert.equal((await deliverOnce(outbox, sender, id)).status, 'accepted');
    assert.equal((await deliverOnce(outbox, sender, id)).status, 'not_claimed'); assert.equal(sends, 1);
    assert.equal(await store.processNext(sid, watermark), 'simulated');
    const rows = await pool.query(`SELECT o.status FROM test_delivery_results r JOIN incoming_events e ON e.id=r.event_id
      JOIN outgoing_messages o ON o.id=r.outgoing_id WHERE e.session_id=$1 ORDER BY e.id`, [sid]);
    assert.deepEqual(rows.rows, [{ status: 'accepted' }, { status: 'pending' }]);
    const secondId = await store.nextPendingDelivery(watermark); assert.ok(secondId);
    const failure = new WtsSender('token-ficticio', async () => new Response('{}', { status: 500 }));
    assert.equal((await deliverOnce(outbox, failure, secondId)).status, 'unknown');
    await add('m3', '2026-11-23T17:02:00Z');
    assert.equal(await store.processNext(sid, watermark), 'idle');
    assert.equal((await deliverOnce(outbox, failure, secondId)).status, 'not_claimed');
  } finally { await store.close(); await outbox.close(); await events.close(); await pool.end(); }
});

test('encaminhamento humano de exames envia resposta sem reiniciar o chatbot', { skip: !url }, async () => {
  if (!url) return;
  const parsed = new URL(url); assert.equal(parsed.pathname, '/ocullare_test'); assert.ok(['127.0.0.1', 'localhost'].includes(parsed.hostname));
  const pool = new pg.Pool({ connectionString: url }); const events = new PostgresEventStore(url);
  for (const file of ['001_incoming_events.sql', '004_outgoing_messages.sql', '005_test_agent.sql', '006_test_delivery.sql', '008_test_chatbot_continuations.sql']) await pool.query(await readFile(`migrations/${file}`, 'utf8'));
  const sid = `handoff-exames-${randomUUID()}`;
  let transfers = 0;
  const store = new TestAgentStore(url, { prompts: { consulta: 'Consulta', exames: 'Exames' },
    model: () => ({ async step() { throw new Error('não chamar'); } }),
    clinic: { async specialties() { throw new Error('não chamar'); }, async doctors() { throw new Error('não chamar'); } },
    wtsEffects: { async createSummaryCard() { throw new Error('não chamar'); }, async transfer(_id, _summary, kind) { assert.equal(kind, 'exames'); transfers++; } },
    delivery: { senders: { fixo: 'fixo', movel: 'movel' }, resumeChatbot: true } });
  try {
    const watermark = await store.lastEventId();
    await pool.query('INSERT INTO test_delivery_sessions (channel,session_id,contact_id,consultation,exams) VALUES ($1,$2,$3,$4,$5)',
      ['fixo', sid, 'contato', { modulo_rota_ocullare: 'exames' }, { ativo: true, iniciado_explicitamente: true, etapa: 'aguardando_exame' }]);
    await events.accept({ channel: 'fixo', sessionId: sid, messageId: 'm1', payload: {
      sessionId: sid, contact: { id: 'contato', phonenumber: '+55|00000000000' }, lastMessage: { id: 'm1', type: 'TEXT', text: 'Me transfere', createdAt: '2026-11-23T17:00:00Z' } } });
    assert.equal(await store.processNext(sid, watermark), 'simulated');
    const { rows } = await pool.query(`SELECT r.response, o.status, c.outgoing_id AS continuation FROM incoming_events e
      JOIN test_delivery_results r ON r.event_id=e.id JOIN outgoing_messages o ON o.id=r.outgoing_id
      LEFT JOIN test_chatbot_continuations c ON c.outgoing_id=o.id WHERE e.session_id=$1`, [sid]);
    assert.equal(rows.length, 1); assert.match(rows[0].response, /Encaminhei/); assert.equal(rows[0].status, 'pending');
    assert.equal(rows[0].continuation, null); assert.equal(transfers, 1);
  } finally { await store.close(); await events.close(); await pool.end(); }
});

test('transferência de urgência envia resposta sem retomar atendimento automático', { skip: !url }, async () => {
  if (!url) return;
  const parsed = new URL(url); assert.equal(parsed.pathname, '/ocullare_test'); assert.ok(['127.0.0.1', 'localhost'].includes(parsed.hostname));
  const pool = new pg.Pool({ connectionString: url }); const events = new PostgresEventStore(url);
  for (const file of ['001_incoming_events.sql', '004_outgoing_messages.sql', '005_test_agent.sql', '006_test_delivery.sql', '008_test_chatbot_continuations.sql']) await pool.query(await readFile(`migrations/${file}`, 'utf8'));
  const sid = `handoff-urgencia-${randomUUID()}`;
  let transfers = 0;
  const store = new TestAgentStore(url, { prompts: { consulta: 'Consulta', exames: 'Exames' },
    model: () => ({ async step(input) {
      if (input.transcript.at(-1)?.role === 'tool') return { type: 'final', text: 'Encaminhei para equipe de urgência.' };
      return { type: 'tool', name: 'atribuirUrgencia', arguments: { resumo: 'Teste de urgência fictício.' }, callId: 'urgencia' };
    } }),
    clinic: { async specialties() { throw new Error('não chamar'); }, async doctors() { throw new Error('não chamar'); } },
    wtsEffects: { async createSummaryCard() { throw new Error('não chamar'); }, async transfer(_id, _summary, kind) { assert.equal(kind, 'urgencia'); transfers++; } },
    delivery: { senders: { fixo: 'fixo', movel: 'movel' }, resumeChatbot: true } });
  try {
    const watermark = await store.lastEventId();
    await events.accept({ channel: 'fixo', sessionId: sid, messageId: 'm1', payload: {
      sessionId: sid, contact: { id: 'contato', phonenumber: '+55|00000000000' }, lastMessage: { id: 'm1', type: 'TEXT', text: 'Teste: entrou poeira de MDF no olho e está inchado', createdAt: '2026-11-23T17:00:00Z' } } });
    assert.equal(await store.processNext(sid, watermark), 'simulated');
    const { rows } = await pool.query(`SELECT r.response, o.status, c.outgoing_id AS continuation FROM incoming_events e
      JOIN test_delivery_results r ON r.event_id=e.id JOIN outgoing_messages o ON o.id=r.outgoing_id
      LEFT JOIN test_chatbot_continuations c ON c.outgoing_id=o.id WHERE e.session_id=$1`, [sid]);
    assert.equal(rows.length, 1); assert.match(rows[0].response, /Encaminhei/); assert.equal(rows[0].status, 'pending');
    assert.equal(rows[0].continuation, null); assert.equal(transfers, 1);
    const saved = await pool.query('SELECT consultation FROM test_delivery_sessions WHERE channel=$1 AND session_id=$2', ['fixo', sid]);
    assert.equal(saved.rows[0].consultation.transferencia_urgencia_concluida, true);
  } finally { await store.close(); await events.close(); await pool.end(); }
});
