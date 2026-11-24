import { createApp } from './app.js';
import { readConfig } from './config.js';
import type { EventInput, EventStore } from './events.js';

// Verificação isolada: nunca abre conexão com o PostgreSQL ou wts.chat.
const config = readConfig({ ...process.env, ENABLED_CHANNELS: 'fixo' });
if (!config.channels.fixo.botKey || !config.channels.fixo.whatsappNumber) throw new Error('Configure botKey e número do fixo.');
const keys = new Set<string>();
const store: EventStore = {
  async accept(event: EventInput) {
    const key = JSON.stringify([event.channel, event.sessionId, event.messageId]);
    if (keys.has(key)) return 'duplicate';
    keys.add(key); return 'accepted';
  },
  async ready() { return true; },
  async close() {}
};
const app = await createApp({ ...config, captureWebhooks: true }, store);
try {
  const payload = { sessionId: 'sessao-ficticia', contact: { id: 'contato-ficticio' }, lastMessage: {
    id: 'mensagem-ficticia', createdAt: '2026-01-01T00:00:00.000Z', type: 'TEXT', text: 'Olá' } };
  const inject = (token: string) => app.inject({ method: 'POST', url: '/webhooks/wts/fixo', headers: { 'x-webhook-token': token }, payload });
  const first = await inject(config.webhookTokens.fixo);
  const duplicate = await inject(config.webhookTokens.fixo);
  const wrong = await inject('token-ficticio-incorreto');
  if (first.statusCode !== 202 || first.json().status !== 'accepted' || duplicate.statusCode !== 202 || duplicate.json().status !== 'duplicate' || wrong.statusCode !== 401) {
    throw new Error('A verificação isolada do webhook falhou.');
  }
  console.log('Fixo: configuração carregada, evento fictício aceito, duplicidade detectada e token inválido rejeitado.');
  console.log('Verificação em memória; nenhum atendimento, banco ou serviço externo foi acessado.');
} finally { await app.close(); }
