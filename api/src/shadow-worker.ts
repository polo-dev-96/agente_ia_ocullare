import { setTimeout as delay } from 'node:timers/promises';
import { ShadowStore } from './shadow-store.js';

if (process.env.SHADOW_WORKER_ENABLED !== 'true') throw new Error('SHADOW_WORKER_ENABLED=true é necessário');
if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL é obrigatória');
const interval = Number(process.env.SHADOW_POLL_MS ?? 1000);
if (!Number.isInteger(interval) || interval < 100 || interval > 60000) throw new Error('SHADOW_POLL_MS inválido');
const bufferWindowMs = Number(process.env.SHADOW_BUFFER_WINDOW_MS ?? 20000);
const store = new ShadowStore(process.env.DATABASE_URL, bufferWindowMs);
let stopping = false;
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => { stopping = true; });
try {
  while (!stopping) {
    try {
      const result = await store.processNext();
      if (result === 'idle' || result === 'retry') await delay(interval);
    } catch {
      // Não registrar mensagens de erros de banco, pois podem conter conteúdo sensível.
      console.error('Falha no processamento simulado; nova tentativa após intervalo');
      await delay(interval);
    }
  }
} finally { await store.close(); }
