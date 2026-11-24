import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prepareShadowPipeline, localMessageSource, type PipelineInput } from '../src/shadow-pipeline.js';
import { WtsMessageReader, wtsMessageSource } from '../src/wts-reader.js';
import type { MediaProcessors } from '../src/messages.js';

const state = { contactId: 'p1', consultation: { etapa: 'inicio', modulo_rota_ocullare: 'exames' }, exams: { ativo: true, iniciado_explicitamente: true, etapa: 'aguardando_data' } };
const media: MediaProcessors = { transcribe: async () => '20/12/2026', analyzeImage: async () => 'imagem', extractPdf: async () => 'texto' };
const event = (id: string, date: string, text = '20/12/2026') => ({ sessionId: 's1', contact: { id: 'p1' }, lastMessage: { id, type: 'TEXT', text, createdAt: date } });
const base: PipelineInput = { channel: 'fixo', sessionId: 's1', payloads: [event('2', '2026-01-01T00:00:02Z')], state,
  marker: { id: '1', createdAt: '2026-01-01T00:00:01Z' }, processedIds: new Set(['1']) };

test('pipeline busca histórico com marcador e roteia apenas as mensagens inéditas', async () => {
  const fetcher: typeof fetch = async (url) => {
    assert.equal(new URL(String(url)).searchParams.get('CreatedAt.After'), '2026-01-01T00:00:00.000Z');
    return new Response(JSON.stringify({ items: [
      { id: '1', type: 'TEXT', text: 'quero exame', createdAt: '2026-01-01T00:00:01Z', origin: 'GATEWAY', direction: 'FROM_HUB' },
      { id: '2', type: 'TEXT', text: '20/12/2026', createdAt: '2026-01-01T00:00:02Z', origin: 'GATEWAY', direction: 'FROM_HUB' }
    ] }));
  };
  const source = wtsMessageSource(new WtsMessageReader(fetcher, { name: 'Authorization', value: 'fake' }));
  const result = await prepareShadowPipeline(base, source, media);
  assert.equal(result.status, 'routed');
  if (result.status === 'routed') {
    assert.equal(result.decision.route, 'exames');
    assert.deepEqual(result.messages.map(x => x.id), ['2']);
    assert.equal(result.marker.id, '2');
  }
});
test('histórico incompleto, marcador ausente e mensagem atrasada bloqueiam', async () => {
  const local = { id: '2', type: 'TEXT', text: 'data', createdAt: '2026-01-01T00:00:02Z' };
  assert.deepEqual(await prepareShadowPipeline(base, { requiresMarker: true, async list() { return [local]; } }, media), { status: 'blocked', reason: 'marker_missing' });
  assert.deepEqual(await prepareShadowPipeline(base, { requiresMarker: true, async list() { return []; } }, media), { status: 'blocked', reason: 'incomplete_source_response' });
  const old = { id: 'old', type: 'TEXT', text: 'atrasada', createdAt: '2025-12-31T23:59:59Z' };
  assert.deepEqual(await prepareShadowPipeline(base, { requiresMarker: false, async list() { return [old, local]; } }, media), { status: 'blocked', reason: 'late_message' });
});
test('áudio usa provedor simulado e falha não declara processamento', async () => {
  const p: PipelineInput = { ...base, marker: null, processedIds: new Set(), payloads: [{ sessionId: 's1', contact: { id: 'p1' },
    lastMessage: { id: '2', type: 'FILE', createdAt: '2026-01-01T00:00:02Z', file: { mimeType: 'audio/ogg', publicUrl: 'https://example.invalid/audio' } } }] };
  const source = { requiresMarker: false, async list(_a: unknown, _b: unknown, _c: unknown, local: import('../src/messages.js').IncomingMessage[]) { return local; } };
  assert.equal((await prepareShadowPipeline(p, source, media)).status, 'routed');
  const broken = { ...media, transcribe: async () => { throw new Error('segredo'); } };
  assert.deepEqual(await prepareShadowPipeline(p, source, broken), { status: 'blocked', reason: 'media_unavailable' });
});
test('tipo null com texto e sem arquivo segue o fallback de texto do buffer n8n', async () => {
  const event = { sessionId: 's1', session: { id: 's1' }, contact: { id: 'p1', name: 'Pessoa fictícia' },
    lastMessage: { id: '2', createdAt: '2026-11-23T17:42:51.0004875Z', type: null, text: 'quero exame', fileId: null, file: null }, lastMessagesAggregated: null };
  const input: PipelineInput = { ...base, payloads: [event], marker: null, processedIds: new Set(), state: { contactId: null, consultation: { etapa: 'inicio' }, exams: {} } };
  const result = await prepareShadowPipeline(input, localMessageSource, media);
  assert.equal(result.status, 'routed');
  if (result.status === 'routed') assert.equal(result.decision.route, 'exames');
  const ambiguous = { ...event, lastMessage: { ...event.lastMessage, fileId: 'arquivo-ficticio' } };
  assert.deepEqual(await prepareShadowPipeline({ ...input, payloads: [ambiguous] }, localMessageSource, media), { status: 'blocked', reason: 'invalid_event' });
});
