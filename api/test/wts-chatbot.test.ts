import { test } from 'node:test';
import assert from 'node:assert/strict';
import { WtsChatbot } from '../src/wts-chatbot.js';

test('retoma o chatbot com a chave e o remetente do canal, como no workflow', async () => {
  const requests: any[] = [];
  const fetcher: typeof fetch = async (url, init) => {
    assert.equal(url, 'https://api.wts.chat/chat/v1/chatbot/send');
    assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer token-ficticio');
    assert.equal(init?.redirect, 'error');
    requests.push(JSON.parse(String(init?.body)));
    return new Response(null, { status: 200 });
  };
  const bot = new WtsChatbot('token-ficticio', { fixo: 'chave-fixo', movel: 'chave-movel' }, fetcher);
  for (const channel of ['fixo', 'movel'] as const) assert.deepEqual(await bot.send({ channel, sessionId: 'sessao', recipient: '(92) 99999-9999', sender: channel }), { status: 'accepted', httpStatus: 200, diagnostics: { body: 'empty' } });
  assert.deepEqual(requests.map(r => r.botKey), ['chave-fixo', 'chave-movel']);
  assert.deepEqual(requests[0], { botKey: 'chave-fixo', to: '(92) 99999-9999', sessionId: 'sessao', from: 'fixo', options: { skipIfBotInExecution: true, skipIfInProgress: true, forceStartSession: false } });
});
test('registra apenas campos booleanos seguros da resposta do chatbot', async () => {
  const bot = new WtsChatbot('token', { fixo: 'chave', movel: '' }, async () => Response.json({ success: true, skipped: false, message: 'informação privada', token: 'segredo' }));
  const result = await bot.send({ channel: 'fixo', sessionId: 's', recipient: 'r', sender: 'f' });
  assert.deepEqual(result.diagnostics, { body: 'json_object', success: true, skipped: false });
});
test('reporta falha incerta e recusa chave ausente', async () => {
  const bot = new WtsChatbot('token', { fixo: 'chave', movel: '' }, async () => { throw new Error('falha'); });
  assert.deepEqual(await bot.send({ channel: 'fixo', sessionId: 's', recipient: 'r', sender: 'f' }), { status: 'unknown', httpStatus: null });
  await assert.rejects(bot.send({ channel: 'movel', sessionId: 's', recipient: 'r', sender: 'f' }), /invalid_chatbot_request/);
});
