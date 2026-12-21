import Fastify, { type FastifyReply, type FastifyRequest } from 'fastify';
import swagger from '@fastify/swagger';
import { randomUUID, timingSafeEqual, createHash } from 'node:crypto';
import type { Config, Channel } from './config.js';
import { parseEvent, type EventStore } from './events.js';

function safeEqual(a: string, b: string): boolean {
  return timingSafeEqual(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest());
}

export async function createApp(config: Config, store: EventStore) {
  const app = Fastify({ logger: false, bodyLimit: 262144, genReqId: () => randomUUID(), requestTimeout: 10000 });
  await app.register(swagger, { openapi: {
    info: { title: 'Ocullare API - captura de eventos', version: '0.1.0', description: 'Captura inicial de homologação; não processa nem responde atendimentos.' },
    components: { securitySchemes: { webhookToken: { type: 'apiKey', in: 'header', name: 'x-webhook-token' } } }
  } });
  app.addHook('onSend', async (request, reply, payload) => { reply.header('x-correlation-id', request.id); return payload; });
  app.get('/health/live', { schema: { response: { 200: { type: 'object', properties: { status: { type: 'string' } } } } } }, async () => ({ status: 'ok' }));
  app.get('/health/ready', async (_request, reply) => {
    if (!await store.ready()) return reply.code(503).send({ status: 'unavailable' });
    const processingEnabled = config.processingExpected === true && await store.workerReady?.() === true;
    if (config.processingExpected && !processingEnabled) return reply.code(503).send({ status: 'worker_unavailable', captureEnabled: config.captureWebhooks, processingEnabled: false });
    return { status: 'ok', captureEnabled: config.captureWebhooks, processingEnabled };
  });
  const webhookSchema = {
      security: [{ webhookToken: [] }],
      params: { type: 'object', required: ['canal'], properties: { canal: { type: 'string', enum: ['fixo', 'movel'] } } },
      body: { type: 'object', required: ['sessionId', 'lastMessage'], properties: {
        sessionId: { type: 'string', minLength: 1, maxLength: 256 },
        lastMessage: { type: 'object', required: ['id'], properties: { id: { type: 'string', minLength: 1, maxLength: 256 } }, additionalProperties: true }
      }, additionalProperties: true },
      response: { 202: { type: 'object', properties: { status: { type: 'string' }, correlationId: { type: 'string' } } } }
    };
  const handler = async (request: FastifyRequest<{ Params: { canal: string; secret?: string } }>, reply: FastifyReply) => {
    const channel = request.params.canal as Channel;
    if (!config.enabledChannels.includes(channel)) return reply.code(404).send({ error: 'channel_disabled' });
    const token = request.headers['x-webhook-token'];
    const pathSecret = config.webhookPathSecrets?.[channel] ?? config.testWebhookPathSecret;
    const pathAuthorized = typeof request.params.secret === 'string' && !!pathSecret && safeEqual(request.params.secret, pathSecret);
    if (request.params.secret && !pathAuthorized) return reply.code(401).send({ error: 'unauthorized' });
    if (!pathAuthorized && !config.testUnauthenticatedWebhooks && (typeof token !== 'string' || !config.webhookTokens[channel] || !safeEqual(token, config.webhookTokens[channel]))) return reply.code(401).send({ error: 'unauthorized' });
    if (!config.captureWebhooks) return reply.code(503).send({ error: 'capture_disabled' });
    const event = parseEvent(channel, request.body);
    if (!event) return reply.code(400).send({ error: 'invalid_event' });
    try {
      const status = await store.accept(event);
      return reply.code(202).send({ status, correlationId: request.id });
    } catch { return reply.code(503).send({ error: 'storage_unavailable' }); }
  };
  app.post<{ Params: { canal: string; secret?: string } }>('/webhooks/wts/:canal', { schema: webhookSchema }, handler);
  app.post<{ Params: { canal: string; secret?: string } }>('/webhooks/wts/:canal/:secret', { schema: { ...webhookSchema, hide: true,
    params: { type: 'object', required: ['canal', 'secret'], properties: { canal: { type: 'string', enum: ['fixo', 'movel'] }, secret: { type: 'string', minLength: 1, maxLength: 128 } } } } }, handler);
  app.get('/openapi.json', { schema: { hide: true } }, async () => app.swagger());
  app.addHook('onClose', async () => { await store.close(); });
  return app;
}
