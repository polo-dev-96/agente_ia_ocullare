import { randomBytes } from 'node:crypto';
import { createApp } from './app.js';
import type { EventStore } from './events.js';

// Uso temporário: nenhuma credencial real, persistência ou efeito externo.
if (process.env.NGROK_SMOKE_MODE !== 'true') throw new Error('Teste local não habilitado');
const store: EventStore = { async accept() { throw new Error('capture_disabled'); }, async ready() { return true; }, async close() {} };
const app = await createApp({ port: 3000, databaseUrl: 'unused', captureWebhooks: false,
  enabledChannels: ['fixo'], wtsApiToken: '', webhookTokens: { fixo: randomBytes(32).toString('hex'), movel: '' },
  channels: { fixo: { botKey: '', whatsappNumber: '' }, movel: { botKey: '', whatsappNumber: '' } } }, store);
await app.listen({ host: '127.0.0.1', port: 3000 });
console.log('API temporária de teste iniciada em 127.0.0.1:3000');
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => { void app.close(); });
