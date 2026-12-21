import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readConfig, readDatabaseUrl } from '../src/config.js';
import { readAgentWorkerConfig } from '../src/agent-worker-config.js';

test('canal fixo pode ser habilitado isoladamente sem token do móvel', () => {
  const config = readConfig({ DATABASE_URL: 'postgresql://exemplo', ENABLED_CHANNELS: 'fixo', WEBHOOK_FIXO_TOKEN: 'f'.repeat(32) });
  assert.deepEqual(config.enabledChannels, ['fixo']);
  assert.equal(config.webhookTokens.movel, '');
});
test('desativação de autenticação é restrita ao ambiente explícito de teste', () => {
  const base = { DATABASE_URL: 'postgresql://exemplo', ENABLED_CHANNELS: 'fixo', WEBHOOK_FIXO_TOKEN: 'f'.repeat(32), WEBHOOK_TEST_ALLOW_UNAUTHENTICATED: 'true' };
  assert.throws(() => readConfig(base));
  assert.throws(() => readConfig({ ...base, NODE_ENV: 'production' }));
  assert.equal(readConfig({ ...base, NODE_ENV: 'test' }).testUnauthenticatedWebhooks, true);
});
test('segredo de rota somente pode ser configurado em teste e não junto à entrada aberta', () => {
  const base = { DATABASE_URL: 'postgresql://exemplo', ENABLED_CHANNELS: 'fixo', WEBHOOK_FIXO_TOKEN: 'f'.repeat(32), WEBHOOK_TEST_PATH_SECRET: 's'.repeat(40) };
  assert.throws(() => readConfig(base));
  assert.throws(() => readConfig({ ...base, NODE_ENV: 'test', WEBHOOK_TEST_ALLOW_UNAUTHENTICATED: 'true' }));
  assert.equal(readConfig({ ...base, NODE_ENV: 'test' }).testWebhookPathSecret, base.WEBHOOK_TEST_PATH_SECRET);
});
test('dois canais podem compartilhar token de webhook e token de acesso wts', () => {
  const config = readConfig({ DATABASE_URL: 'postgresql://exemplo', WEBHOOK_FIXO_TOKEN: 'f'.repeat(32), WEBHOOK_MOVEL_TOKEN: 'f'.repeat(32), WTS_API_TOKEN: 'token-ficticio' });
  assert.equal(config.webhookTokens.fixo, config.webhookTokens.movel);
  assert.equal(config.wtsApiToken, 'token-ficticio');
  assert.throws(() => readConfig({ DATABASE_URL: 'postgresql://exemplo', ENABLED_CHANNELS: 'fixo', WEBHOOK_FIXO_TOKEN: 'curto' }));
});

test('produção aceita segredos de rota específicos por canal e conserva autenticação por cabeçalho', () => {
  const base = { NODE_ENV: 'production', DATABASE_URL: 'postgresql://postgres/ocullare_ia', WEBHOOK_FIXO_PATH_SECRET: 'f'.repeat(40), WEBHOOK_MOVEL_PATH_SECRET: 'm'.repeat(40), AGENT_WORKER_ENABLED: 'true' };
  const result = readConfig(base);
  assert.deepEqual(result.webhookPathSecrets, { fixo: base.WEBHOOK_FIXO_PATH_SECRET, movel: base.WEBHOOK_MOVEL_PATH_SECRET });
  assert.equal(result.processingExpected, true);
  assert.throws(() => readConfig({ ...base, NODE_ENV: 'test' }));
  assert.throws(() => readConfig({ ...base, WEBHOOK_FIXO_PATH_SECRET: 'curto' }));
  assert.throws(() => readConfig({ ...base, WTS_API_TOKEN: base.WEBHOOK_FIXO_PATH_SECRET }));
});

test('configuração do PostgreSQL no Compose escapa credenciais, sem exigir URL manual', () => {
  const url = new URL(readDatabaseUrl({ POSTGRES_HOST: 'postgres', POSTGRES_PASSWORD: 'a@b/c#d%', POSTGRES_USER: 'ocullare', POSTGRES_DB: 'ocullare_ia' }));
  assert.equal(url.hostname, 'postgres');
  assert.equal(decodeURIComponent(url.password), 'a@b/c#d%');
  assert.equal(url.pathname, '/ocullare_ia');
});

test('worker de produção retoma backlog e valida apenas canais habilitados, com credencial WTS compartilhada', () => {
  const base = { NODE_ENV: 'production', AGENT_WORKER_ENABLED: 'true', DATABASE_URL: 'postgresql://postgres/ocullare_ia',
    ENABLED_CHANNELS: 'fixo', OPENAI_API_KEY: 'fake', OCULLARE_API_HEADER_NAME: 'Authorization', OCULLARE_API_HEADER_VALUE: 'fake',
    PINECONE_API_KEY: 'fake', WTS_API_TOKEN: 'fake', FIXO_BOT_KEY: 'bot-fixo', FIXO_WHATSAPP_NUMBER: 'fixo', IMAGE_MEDIA_ALLOWED_HOSTS: 'cdn.flw.chat' };
  const fixed = readAgentWorkerConfig('production', base);
  assert.equal(fixed.watermark, '0'); assert.equal(fixed.sendEnabled, true); assert.equal(fixed.effectsEnabled, true);
  assert.deepEqual(fixed.enabledChannels, ['fixo']); assert.equal(fixed.model, 'gpt-6-luna');
  assert.throws(() => readAgentWorkerConfig('production', { ...base, AGENT_WORKER_ENABLED: 'false' }));
  assert.throws(() => readAgentWorkerConfig('production', { ...base, ENABLED_CHANNELS: 'fixo,movel' }));
  const both = readAgentWorkerConfig('production', { ...base, ENABLED_CHANNELS: 'fixo,movel', MOVEL_BOT_KEY: 'bot-movel', MOVEL_WHATSAPP_NUMBER: 'movel' });
  assert.deepEqual(both.enabledChannels, ['fixo','movel']);
  assert.deepEqual(both.botKeys, { fixo: 'bot-fixo', movel: 'bot-movel' });
});

test('worker local preserva marcador de teste e aceita Fixo configurado isoladamente', () => {
  const config = readAgentWorkerConfig('test', { NODE_ENV: 'test', TEST_AGENT_ENABLED: 'true', TEST_SEND_ENABLED: 'true',
    TEST_AGENT_DATABASE_URL: 'postgresql://127.0.0.1/ocullare', TEST_AGENT_AFTER_EVENT_ID: '307',
    OPENAI_API_KEY: 'fake', OCULLARE_API_HEADER_NAME: 'Authorization', OCULLARE_API_HEADER_VALUE: 'fake', PINECONE_API_KEY: 'fake',
    WTS_API_TOKEN: 'fake', FIXO_BOT_KEY: 'bot', FIXO_WHATSAPP_NUMBER: 'fixo' });
  assert.deepEqual(config.enabledChannels, ['fixo']); assert.equal(config.watermark, '307'); assert.equal(config.effectsEnabled, false);
});
