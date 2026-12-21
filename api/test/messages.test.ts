import { test } from 'node:test';
import assert from 'node:assert/strict';
import { orderPending, prepareMessages, searchStart, type IncomingMessage, type MediaProcessors } from '../src/messages.js';
import { WtsMessageReader, sharedWtsMessageSource } from '../src/wts-reader.js';

const media: MediaProcessors = {
  transcribe: async () => 'áudio transcrito',
  analyzeImage: async (_file, prompt) => { assert.equal(prompt, 'O que tem nessa imagem?'); return 'imagem descrita'; },
  extractPdf: async () => 'texto do documento'
};
const msg = (id: string, sec: number, text = id): IncomingMessage => ({ id, createdAt: `2026-01-01T00:00:0${sec}.000Z`, type: 'TEXT', text });
const attachment = (id: string, sec: number, mimeType: string): IncomingMessage => ({ ...msg(id, sec, ''), type: 'FILE', details: { file: { mimeType, publicUrl: 'https://example.invalid/ficticio' } } });

test('deduplica, ordena e mantém mensagens posteriores ao marcador encontrado', () => {
  const result = orderPending([msg('b', 2), msg('a', 1), msg('b', 2, 'versão nova'), msg('c', 3)], 'a');
  assert.deepEqual(result.map(m => [m.id, m.text]), [['b', 'versão nova'], ['c', 'c']]);
  assert.equal(searchStart(result, ''), '2026-01-01T00:00:01.000Z');
  assert.equal(searchStart([], '2026-01-01T00:00:00Z'), '2026-01-01T00:00:00Z');
  assert.equal(orderPending([msg('a', 1)], 'ausente').length, 1);
});
test('prepara texto, áudio, imagem e PDF na ordem da mensagem', async () => {
  const result = await prepareMessages([attachment('4', 4, 'application/pdf'), attachment('3', 3, 'image/png'), msg('1', 1, 'Olá'), attachment('2', 2, 'audio/ogg')], media);
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.text, 'Olá\náudio transcrito\nimagem descrita\nConteudo de um PDF fornecido: texto do documento');
    assert.deepEqual(result.ids, ['1', '2', '3', '4']);
    assert.equal(result.lastProcessedId, '4');
  }
});
test('mídia indisponível e dados inválidos não resultam em mensagem parcial', async () => {
  const broken = { ...media, transcribe: async () => { throw new Error('dados sensíveis'); } };
  const result = await prepareMessages([msg('1', 1), attachment('2', 2, 'audio/ogg')], broken);
  assert.equal(result.ok, false);
  if (!result.ok) { assert.equal(result.reason, 'media_unavailable'); assert.doesNotMatch(JSON.stringify(result), /dados sensíveis/); }
  assert.deepEqual((await prepareMessages([{ ...msg('1', 1), createdAt: 'inválido' }], media)).ok, false);
  assert.equal((await prepareMessages([attachment('2', 2, 'video/mp4')], media)).ok, false);
});
test('leitor wts usa contrato de busca e filtra direção e origem com transporte simulado', async () => {
  let calls = 0;
  const fetcher: typeof fetch = async (url, options) => {
    calls++;
    const request = new URL(String(url));
    assert.equal(request.hostname, 'api.wts.chat');
    assert.equal(request.pathname, '/chat/v1/session/sessao%2Fficticia/message');
    assert.equal(request.searchParams.get('OrderDirection'), 'ASCENDING');
    assert.equal(request.searchParams.get('CreatedAt.After'), '2026-01-01T00:00:00.000Z');
    assert.equal(options?.redirect, 'error');
    return new Response(JSON.stringify({ items: [
      { ...msg('1', 1), direction: 'FROM_HUB', origin: 'GATEWAY' },
      { ...msg('2', 2), direction: 'FROM_AGENT', origin: 'GATEWAY' }
    ] }), { status: 200 });
  };
  const reader = new WtsMessageReader(fetcher, { name: 'Authorization', value: 'fake' });
  assert.deepEqual((await reader.list('sessao/ficticia', '2026-01-01T00:00:00.000Z')).map(m => m.id), ['1']);
  await assert.rejects(reader.list('..', '2026-01-01T00:00:00.000Z'));
  assert.equal(calls, 1);
});
test('leitor wts rejeita falhas e respostas acima do limite', async () => {
  const bad: typeof fetch = async () => new Response('erro', { status: 503 });
  await assert.rejects(new WtsMessageReader(bad, { name: 'Authorization', value: 'fake' }).list('x', '2026-01-01T00:00:00Z'));
  const large: typeof fetch = async () => new Response(JSON.stringify({ items: ['a'.repeat(300)] }), { status: 200 });
  await assert.rejects(new WtsMessageReader(large, { name: 'Authorization', value: 'fake' }, 1000, 100).list('x', '2026-01-01T00:00:00Z'));
  const partial: typeof fetch = async () => new Response(JSON.stringify({ items: [], next: '/page/2' }), { status: 200 });
  await assert.rejects(new WtsMessageReader(partial, { name: 'Authorization', value: 'fake' }).list('x', '2026-01-01T00:00:00Z'), /incomplete_response/);
});
test('o mesmo token wts é enviado como Bearer para fixo e móvel', async () => {
  const fetcher: typeof fetch = async (_url, options) => {
    assert.equal(new Headers(options?.headers).get('authorization'), 'Bearer token-ficticio');
    return new Response(JSON.stringify({ items: [] }), { status: 200 });
  };
  const source = sharedWtsMessageSource('token-ficticio', fetcher);
  await source.list('fixo', 'sessao-fixa', '2026-01-01T00:00:00Z', []);
  await source.list('movel', 'sessao-movel', '2026-01-01T00:00:00Z', []);
  assert.throws(() => sharedWtsMessageSource('Bearer token-ficticio', fetcher));
});
