import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import type { Config } from '../src/config.js';
import type { EventInput, EventStore } from '../src/events.js';

const config: Config = {
  port: 3000, databaseUrl: 'unused', captureWebhooks: true, enabledChannels: ['fixo', 'movel'], wtsApiToken: '',
  webhookTokens: { fixo: 'f'.repeat(32), movel: 'm'.repeat(32) },
  channels: { fixo: { botKey: '', whatsappNumber: '' }, movel: { botKey: '', whatsappNumber: '' } }
};
class MemoryStore implements EventStore {
  events = new Set<string>(); fail = false;
  async accept(e: EventInput): Promise<'accepted' | 'duplicate'> {
    if (this.fail) throw new Error('offline');
    const key = JSON.stringify([e.channel, e.sessionId, e.messageId]);
    if (this.events.has(key)) return 'duplicate';
    this.events.add(key); return 'accepted';
  }
  async ready() { return !this.fail; }
  async close() {}
}
const body = { sessionId: 'sessao-ficticia', lastMessage: { id: 'msg-1', type: 'TEXT', text: 'Olá' }, contact: { id: 'contato-ficticio' } };

test('entrada identifica canal, rejeita credencial errada e deduplica por canal e sessão', async () => {
  const store = new MemoryStore();
  const app = await createApp(config, store);
  try {
    const post = (channel: string, token: string, data: unknown = body) => app.inject({ method: 'POST', url: `/webhooks/wts/${channel}`, headers: { 'x-webhook-token': token }, payload: data });
    assert.equal((await post('fixo', config.webhookTokens.movel)).statusCode, 401);
    assert.equal((await post('fixo', config.webhookTokens.fixo, { sessionId: 'x' })).statusCode, 400);
    const first = await post('fixo', config.webhookTokens.fixo);
    assert.equal(first.statusCode, 202); assert.equal(first.json().status, 'accepted');
    assert.ok(first.headers['x-correlation-id']);
    assert.equal((await post('fixo', config.webhookTokens.fixo)).json().status, 'duplicate');
    assert.equal((await post('movel', config.webhookTokens.movel)).json().status, 'accepted');
    assert.equal((await post('fixo', config.webhookTokens.fixo, { ...body, sessionId: 'outra' })).json().status, 'accepted');
    store.fail = true;
    assert.equal((await post('fixo', config.webhookTokens.fixo)).statusCode, 503);
    assert.equal((await app.inject({ method: 'GET', url: '/health/ready' })).statusCode, 503);
  } finally { await app.close(); }
});
test('captura é desativada por configuração e OpenAPI descreve os canais', async () => {
  const app = await createApp({ ...config, captureWebhooks: false }, new MemoryStore());
  try {
    const res = await app.inject({ method: 'POST', url: '/webhooks/wts/fixo', headers: { 'x-webhook-token': config.webhookTokens.fixo }, payload: body });
    assert.equal(res.statusCode, 503); assert.equal(res.json().error, 'capture_disabled');
    const spec = (await app.inject({ method: 'GET', url: '/openapi.json' })).json();
    assert.ok(spec.paths['/webhooks/wts/{canal}']);
  } finally { await app.close(); }
});
test('canal desabilitado não aceita evento mesmo com token válido', async () => {
  const app = await createApp({ ...config, enabledChannels: ['fixo'] }, new MemoryStore());
  try {
    const res = await app.inject({ method: 'POST', url: '/webhooks/wts/movel', headers: { 'x-webhook-token': config.webhookTokens.movel }, payload: body });
    assert.equal(res.statusCode, 404);
  } finally { await app.close(); }
});
test('aceita o formato de webhook fornecido, com tipo e campos opcionais nulos', async () => {
  const app = await createApp(config, new MemoryStore());
  try {
    const payload = { sessionId: 'sessao-ficticia', session: { id: 'sessao-ficticia' }, contact: { id: 'contato-ficticio' },
      lastMessage: { id: 'mensagem-ficticia', createdAt: '2026-11-23T17:42:51.0004875Z', type: null, text: 'olá', fileId: null, file: null }, lastMessagesAggregated: null };
    const res = await app.inject({ method: 'POST', url: '/webhooks/wts/fixo', headers: { 'x-webhook-token': config.webhookTokens.fixo }, payload });
    assert.equal(res.statusCode, 202);
  } finally { await app.close(); }
});
test('instância isolada de teste recebe sem cabeçalho e mantém deduplicação', async () => {
  const store = new MemoryStore();
  const app = await createApp({ ...config, testUnauthenticatedWebhooks: true }, store);
  try {
    const send = () => app.inject({ method: 'POST', url: '/webhooks/wts/fixo', payload: body });
    const first = await send(); assert.equal(first.statusCode, 202); assert.equal(first.json().status, 'accepted');
    assert.equal((await send()).json().status, 'duplicate');
  } finally { await app.close(); }
});
test('rota secreta isolada aceita somente o caminho configurado', async () => {
  const secret = 's'.repeat(40);
  const app = await createApp({ ...config, testWebhookPathSecret: secret }, new MemoryStore());
  try {
    assert.equal((await app.inject({ method: 'POST', url: '/webhooks/wts/fixo', payload: body })).statusCode, 401);
    assert.equal((await app.inject({ method: 'POST', url: `/webhooks/wts/fixo/${'x'.repeat(40)}`, payload: body })).statusCode, 401);
    const accepted = await app.inject({ method: 'POST', url: `/webhooks/wts/fixo/${secret}`, payload: body });
    assert.equal(accepted.statusCode, 202); assert.equal(accepted.json().status, 'accepted');
  } finally { await app.close(); }
});

test('webhooks de produção autenticam cada canal, por segredo de rota ou cabeçalho válido', async () => {
  const fixed = 'f'.repeat(48), mobile = 'm'.repeat(48);
  const store = new MemoryStore();
  const app = await createApp({ ...config, webhookPathSecrets: { fixo: fixed, movel: mobile }, webhookTokens: { fixo: '', movel: config.webhookTokens.movel } }, store);
  try {
    const post = (url: string, token?: string) => app.inject({ method: 'POST', url, payload: body, ...(token ? { headers: { 'x-webhook-token': token } } : {}) });
    assert.equal((await post('/webhooks/wts/fixo')).statusCode, 401);
    assert.equal((await post(`/webhooks/wts/fixo/${mobile}`)).statusCode, 401);
    assert.equal((await post(`/webhooks/wts/fixo/${fixed}`)).statusCode, 202);
    assert.equal((await post(`/webhooks/wts/movel/${mobile}`)).statusCode, 202);
    assert.equal((await post('/webhooks/wts/movel', config.webhookTokens.movel)).json().status, 'duplicate');
  } finally { await app.close(); }
});

test('prontidão de produção diferencia API disponível de agente sem heartbeat', async () => {
  const store = new MemoryStore();
  let workerReady = false;
  const app = await createApp({ ...config, processingExpected: true }, Object.assign(store, { workerReady: async () => workerReady }));
  try {
    assert.equal((await app.inject({ method: 'GET', url: '/health/ready' })).statusCode, 503);
    workerReady = true;
    const res = await app.inject({ method: 'GET', url: '/health/ready' });
    assert.equal(res.statusCode, 200);
    assert.equal(res.json().processingEnabled, true);
  } finally { await app.close(); }
});
