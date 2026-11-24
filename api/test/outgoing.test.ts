import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeOutgoing, enqueueReply, WtsSender, deliverOnce, type ClaimedMessage, type Outbox, type OutgoingRequest, type SendResult } from '../src/outgoing.js';

const example: OutgoingRequest = { channel: 'fixo', sessionId: 'sessao-ficticia', responseKey: 'resposta-1', sender: 'remetente-ficticio', recipient: 'contato-ficticio', text: 'Olá **pessoa**' };
class FakeOutbox implements Outbox {
  status = 'pending'; calls = 0; finishFails = false;
  async enqueue() { return 'id'; }
  async claim(): Promise<ClaimedMessage | null> {
    if (this.status !== 'pending') return null;
    this.status = 'sending'; return { ...example, id: 'id', attemptId: 'attempt' };
  }
  async finish(_id: string, _attempt: string, result: SendResult) {
    if (this.finishFails) throw new Error('db indisponível');
    this.status = result.status; return true;
  }
  async close() {}
}

test('usa token compartilhado, remetente do canal e formato do workflow', async () => {
  const fetcher: typeof fetch = async (url, options) => {
    assert.equal(url, 'https://api.wts.chat/chat/v1/message/send');
    assert.equal(options?.method, 'POST'); assert.equal(options?.redirect, 'error');
    assert.equal(new Headers(options?.headers).get('authorization'), 'Bearer token-ficticio');
    assert.deepEqual(JSON.parse(String(options?.body)), { body: { text: 'Olá *pessoa*' }, from: 'remetente-ficticio', to: 'contato-ficticio' });
    return new Response(null, { status: 202 });
  };
  const result = await new WtsSender('token-ficticio', fetcher).send(example);
  assert.deepEqual(result, { status: 'accepted', httpStatus: 202 });
  assert.throws(() => normalizeOutgoing({ ...example, recipient: ' ' }));
  assert.throws(() => normalizeOutgoing({ ...example, text: '' }));
});
test('a intenção usa o remetente configurado e bloqueia canal desabilitado', async () => {
  let captured: OutgoingRequest | undefined;
  const outbox = new FakeOutbox();
  outbox.enqueue = async (request?: OutgoingRequest) => { captured = request; return 'id'; };
  const config = { enabledChannels: ['fixo'] as ('fixo' | 'movel')[], channels: {
    fixo: { botKey: '', whatsappNumber: 'fixo-ficticio' }, movel: { botKey: '', whatsappNumber: 'movel-ficticio' } } };
  const intent = { channel: 'fixo' as const, sessionId: 's1', responseKey: 'r1', recipient: 'paciente', text: 'olá' };
  await enqueueReply(outbox, config, intent);
  assert.equal(captured?.sender, 'fixo-ficticio');
  await assert.rejects(enqueueReply(outbox, config, { ...intent, channel: 'movel' }), /channel_disabled/);
});
test('falhas e HTTP não 2xx têm resultado incerto, sem nova tentativa', async () => {
  let calls = 0;
  const outbox = new FakeOutbox();
  const sender = new WtsSender('token-ficticio', async () => { calls++; throw new Error('dados confidenciais'); });
  assert.deepEqual(await deliverOnce(outbox, sender, 'id'), { status: 'unknown', httpStatus: null });
  assert.deepEqual(await deliverOnce(outbox, sender, 'id'), { status: 'not_claimed' });
  assert.equal(calls, 1);
  const unsuccessful = new WtsSender('token-ficticio', async () => new Response(null, { status: 503 }));
  assert.deepEqual(await unsuccessful.send(example), { status: 'unknown', httpStatus: 503 });
});
test('falha ao salvar após POST impede reenvio automático', async () => {
  let calls = 0;
  const outbox = new FakeOutbox(); outbox.finishFails = true;
  const sender = new WtsSender('token-ficticio', async () => { calls++; return new Response(null, { status: 200 }); });
  await assert.rejects(deliverOnce(outbox, sender, 'id'));
  assert.equal(outbox.status, 'sending');
  assert.deepEqual(await deliverOnce(outbox, sender, 'id'), { status: 'not_claimed' });
  assert.equal(calls, 1);
});
