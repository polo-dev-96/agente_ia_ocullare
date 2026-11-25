import { setTimeout as delay } from 'node:timers/promises';
import { TestAgentStore } from './test-agent-store.js';
import { OpenAISupervisor } from './supervisor.js';
import { OpenAIResponsesModel } from './openai-model.js';
import { OcullareClient } from './ocullare-client.js';
import { loadSystemPrompt } from './prompts.js';
import { PostgresOutbox, WtsSender, deliverOnce } from './outgoing.js';
import { OcullareClinicEffects, PostgresEffectJournal } from './clinic-effects.js';
import { WtsConsultationClient } from './wts-consultation-effects.js';
import { PineconeKnowledge } from './pinecone.js';
import { PostgresChatbotContinuations, WtsChatbot } from './wts-chatbot.js';

if (process.env.NODE_ENV !== 'test' || process.env.TEST_AGENT_ENABLED !== 'true') throw new Error('Processador de teste não habilitado');
const databaseUrl = process.env.TEST_AGENT_DATABASE_URL;
const key = process.env.OPENAI_API_KEY;
const header = process.env.OCULLARE_API_HEADER_NAME;
const credential = process.env.OCULLARE_API_HEADER_VALUE;
if (!databaseUrl || !key || !header || !credential) throw new Error('Configuração de teste incompleta');
const pineconeKey = process.env.PINECONE_API_KEY;
if (!pineconeKey) throw new Error('PINECONE_API_KEY não configurada');
const knowledge = new PineconeKnowledge(pineconeKey, key, process.env.PINECONE_INDEX_NAME || 'baseocullare');
await knowledge.validate();
const parsed = new URL(databaseUrl);
if (!['127.0.0.1', 'localhost'].includes(parsed.hostname)) throw new Error('O banco do processador de teste deve ser local');
const interval = Number(process.env.TEST_AGENT_POLL_MS ?? 2000);
if (!Number.isInteger(interval) || interval < 250 || interval > 60000) throw new Error('Intervalo inválido');
const bufferWindowMs = Number(process.env.TEST_AGENT_BUFFER_WINDOW_MS ?? 20000);
const clinic = new OcullareClient(process.env.OCULLARE_API_BASE_URL || 'https://ocullare.ippolo.com.br/api/v1/', { name: header, value: credential }, fetch);
const prompts = { consulta: await loadSystemPrompt('consulta'), exames: await loadSystemPrompt('exames') };
const sendEnabled = process.env.TEST_SEND_ENABLED === 'true';
const wtsToken = process.env.WTS_API_TOKEN;
const fixoNumber = process.env.FIXO_WHATSAPP_NUMBER;
const movelNumber = process.env.MOVEL_WHATSAPP_NUMBER;
const fixoBotKey = process.env.FIXO_BOT_KEY;
const movelBotKey = process.env.MOVEL_BOT_KEY;
if (sendEnabled && (!wtsToken || !fixoNumber)) throw new Error('Envio de teste exige token WTS e número do fixo');
if (sendEnabled && !fixoBotKey) throw new Error('Envio de teste exige FIXO_BOT_KEY');
const consultationEffectsEnabled = process.env.TEST_CONSULTATION_EFFECTS_ENABLED === 'true';
if (consultationEffectsEnabled && !wtsToken) throw new Error('Efeitos de consulta exigem token WTS');
const journal = consultationEffectsEnabled ? new PostgresEffectJournal(databaseUrl) : null;
const effects = journal ? new OcullareClinicEffects(process.env.OCULLARE_API_BASE_URL || 'https://ocullare.ippolo.com.br/api/v1/', { name: header, value: credential }, fetch, journal) : undefined;
const wtsEffects = journal ? new WtsConsultationClient(wtsToken!, fetch, journal) : undefined;
const store = new TestAgentStore(databaseUrl, { prompts, model: () => new OpenAIResponsesModel(key, process.env.OPENAI_MODEL || 'gpt-4.1-mini', fetch), clinic,
  effects, wtsEffects, knowledge, supervisor: process.env.SUPERVISOR_ENABLED === 'true' ? new OpenAISupervisor(key) : undefined, bufferWindowMs, ...(sendEnabled ? { delivery: { senders: { fixo: fixoNumber!, movel: movelNumber ?? '' }, resumeChatbot: true } } : {}) });
const outbox = sendEnabled ? new PostgresOutbox(databaseUrl) : null;
const sender = sendEnabled ? new WtsSender(wtsToken!, fetch) : null;
const continuations = sendEnabled ? new PostgresChatbotContinuations(databaseUrl) : null;
const chatbot = sendEnabled ? new WtsChatbot(wtsToken!, { fixo: fixoBotKey!, movel: movelBotKey ?? '' }) : null;
const watermark = process.env.TEST_AGENT_AFTER_EVENT_ID ?? await store.lastEventId();
if (!/^\d+$/.test(watermark)) throw new Error('Marcador inicial inválido');
let stopping = false;
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => { stopping = true; });
console.log(`Processador isolado de teste iniciado; somente novas mensagens serão processadas. Envio: ${sendEnabled ? 'habilitado' : 'desabilitado'}.`);
try {
  while (!stopping) {
    try {
      if (outbox && sender) {
        const id = await store.nextPendingDelivery(watermark);
        if (id) { const delivery = await deliverOnce(outbox, sender, id); console.log(`Envio de teste: ${delivery.status}`); continue; }
      }
      if (continuations && chatbot) {
        const id = await continuations.next(watermark);
        if (id) { const continuation = await continuations.run(id, chatbot); console.log(`Continuação do chatbot: ${continuation.status}`); continue; }
      }
      const outcome = await store.processNext(undefined, watermark);
      if (outcome !== 'idle') console.log(`Evento de teste: ${outcome}`);
      else await delay(interval);
    } catch { console.error('Falha no processamento de teste'); await delay(interval); }
  }
} finally { await store.close(); if (outbox) await outbox.close(); if (journal) await journal.close(); if (continuations) await continuations.close(); }
