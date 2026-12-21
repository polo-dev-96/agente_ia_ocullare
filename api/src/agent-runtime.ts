import { setTimeout as delay } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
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
import { OpenAIImageProcessor } from './openai-image.js';
import { readAgentWorkerConfig, type WorkerMode } from './agent-worker-config.js';

/** Os modos compartilham os agentes e a fila durável; produção retoma todo o backlog. */
export async function runAgentWorker(mode: WorkerMode): Promise<void> {
  const config = readAgentWorkerConfig(mode, process.env);
  const { databaseUrl, key, header, credential, production, interval } = config;
  const knowledge = new PineconeKnowledge(config.pineconeKey, key, config.pineconeIndex);
  await knowledge.validate();
  const clinic = new OcullareClient(config.clinicUrl, { name: header, value: credential }, fetch);
  const prompts = { consulta: await loadSystemPrompt('consulta'), exames: await loadSystemPrompt('exames') };
  const journal = config.effectsEnabled ? new PostgresEffectJournal(databaseUrl) : null;
  const effects = journal ? new OcullareClinicEffects(config.clinicUrl, { name: header, value: credential }, fetch, journal) : undefined;
  const wtsEffects = journal ? new WtsConsultationClient(config.token, fetch, journal) : undefined;
  const media = config.imageHosts.length ? new OpenAIImageProcessor(key, config.model, config.imageHosts, fetch, undefined, config.transcriptionModel) : undefined;
  const store = new TestAgentStore(databaseUrl, { prompts, model: () => new OpenAIResponsesModel(key, config.model, fetch), clinic,
    effects, wtsEffects, knowledge, media, supervisor: config.supervisorEnabled ? new OpenAISupervisor(key) : undefined,
    bufferWindowMs: config.bufferWindowMs, enabledChannels: config.enabledChannels,
    ...(config.sendEnabled ? { delivery: { senders: config.senders, resumeChatbot: true } } : {}) });
  const outbox = config.sendEnabled ? new PostgresOutbox(databaseUrl) : null;
  const sender = config.sendEnabled ? new WtsSender(config.token, fetch) : null;
  const continuations = config.sendEnabled ? new PostgresChatbotContinuations(databaseUrl) : null;
  const chatbot = config.sendEnabled ? new WtsChatbot(config.token, config.botKeys) : null;
  const heartbeatPool = production ? new pg.Pool({ connectionString: databaseUrl, connectionTimeoutMillis: 5000, max: 1 }) : null;
  const workerId = randomUUID();
  let heartbeatTimer: ReturnType<typeof setInterval> | undefined;
  let heartbeatWrite: Promise<unknown> | undefined;
  let stopping = false;
  const stop = () => { stopping = true; };
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, stop);
  try {
    const watermark = config.watermark ?? await store.lastEventId();
    if (heartbeatPool) {
      await heartbeatPool.query("DELETE FROM agent_worker_heartbeat WHERE heartbeat_at < now() - interval '1 day'");
      await heartbeatPool.query('INSERT INTO agent_worker_heartbeat (worker_id) VALUES ($1)', [workerId]);
      heartbeatTimer = setInterval(() => {
        if (heartbeatWrite) return;
        heartbeatWrite = heartbeatPool.query('UPDATE agent_worker_heartbeat SET heartbeat_at=clock_timestamp() WHERE worker_id=$1', [workerId])
          .catch(() => console.error('Falha no heartbeat do agente')).finally(() => { heartbeatWrite = undefined; });
      }, 10000);
      heartbeatTimer.unref();
    }
    console.log(production
      ? `Processador de produção iniciado; canais: ${config.enabledChannels.join(', ')}. Retomada da fila habilitada.`
      : `Processador isolado de teste iniciado; somente novas mensagens serão processadas. Envio: ${config.sendEnabled ? 'habilitado' : 'desabilitado'}.`);
    while (!stopping) {
      try {
        if (outbox && sender) {
          const id = await store.nextPendingDelivery(watermark);
          if (id) { const delivery = await deliverOnce(outbox, sender, id); console.log(`Envio: ${delivery.status}`); continue; }
        }
        if (continuations && chatbot) {
          const id = await continuations.next(watermark, config.enabledChannels);
          if (id) { const continuation = await continuations.run(id, chatbot); console.log(`Continuação do chatbot: ${continuation.status}`); continue; }
        }
        const outcome = await store.processNext(undefined, watermark);
        if (outcome !== 'idle') console.log(`Evento: ${outcome}`);
        else await delay(interval);
      } catch { console.error('Falha no processamento do agente'); await delay(interval); }
    }
  } finally {
    for (const signal of ['SIGINT', 'SIGTERM'] as const) process.removeListener(signal, stop);
    if (heartbeatTimer) clearInterval(heartbeatTimer);
    if (heartbeatWrite) await heartbeatWrite;
    if (heartbeatPool) {
      await heartbeatPool.query('DELETE FROM agent_worker_heartbeat WHERE worker_id=$1', [workerId]).catch(() => undefined);
      await heartbeatPool.end();
    }
    await Promise.all([store.close(), outbox?.close(), journal?.close(), continuations?.close()]);
  }
}
