import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readConfig } from '../src/config.js';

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
