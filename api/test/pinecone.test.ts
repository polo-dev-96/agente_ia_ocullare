import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PineconeKnowledge } from '../src/pinecone.js';
import { simulateMainFlow, type ModelAdapter } from '../src/main-agent.js';

test('consulta os três namespaces, usando os mesmos embeddings e topK do n8n', async () => {
  const calls: { url: string; body: any }[] = [];
  const fetcher: typeof fetch = async (url, init) => {
    const u = String(url); const body = init?.body ? JSON.parse(String(init.body)) : null;
    calls.push({ url: u, body });
    if (u.includes('/indexes/')) return Response.json({ name: 'baseocullare', host: 'index.svc.pinecone.io', dimension: 3072, status: { ready: true } });
    if (u.includes('openai.com')) { assert.equal(body.model, 'text-embedding-3-large'); return Response.json({ data: [{ embedding: Array(3072).fill(0.1) }] }); }
    assert.equal(body.topK, 10); assert.equal(body.includeMetadata, true); assert.equal(body.includeValues, false);
    return Response.json({ matches: [{ metadata: { text: 'Conteúdo fictício', source: 'fictícia' } }] });
  };
  const knowledge = new PineconeKnowledge('chave-ficticia', 'chave-ficticia', 'baseocullare', fetcher);
  for (const area of ['geral', 'direcionamento', 'comercial'] as const) {
    assert.deepEqual(await knowledge.search(area, 'teste fictício'), [{ pageContent: 'Conteúdo fictício', metadata: { source: 'fictícia' } }]);
  }
  assert.equal(calls.filter(c => c.url.includes('/indexes/')).length, 1);
  assert.deepEqual(calls.filter(c => c.url.endsWith('/query')).map(c => c.body.namespace), ['', 'direcionamento', 'comercial']);
});

test('rejeita índice incompatível antes de enviar consulta', async () => {
  let calls = 0;
  const fetcher: typeof fetch = async () => { calls++; return Response.json({ name: 'baseocullare', host: 'index.svc.pinecone.io', dimension: 1536, status: { ready: true } }); };
  const knowledge = new PineconeKnowledge('chave', 'chave', 'baseocullare', fetcher);
  await assert.rejects(knowledge.search('geral', 'teste')); assert.equal(calls, 1);
});

test('agentes recebem ferramentas e resultados corretos e bloqueiam falha de busca', async () => {
  const context = { channel: 'fixo' as const, sessionId: 's', contactId: 'c', name: 'Teste', message: 'Quero consulta', consultation: { etapa: 'inicio' }, exams: {}, history: [], now: new Date() };
  const prompts = { consulta: 'teste', exames: 'teste' };
  const clinic = { async specialties() { return { statusCode: 200, body: [] }; }, async doctors() { return { statusCode: 200, body: [] }; } };
  for (const [message, tool, area] of [['Quero consulta', 'direcionar_especialidade_ocullare', 'direcionamento'], ['Preciso agendar exame', 'consultar_comercial_ocullare', 'comercial']] as const) {
    let step = 0;
    const model: ModelAdapter = { async step(input) {
      assert.ok(input.tools.some(t => t.name === tool));
      if (step++ === 0) return { type: 'tool', name: tool, arguments: { query: 'consulta fictícia' }, callId: 'id' };
      assert.match(input.transcript.at(-1)!.text, /conteúdo fictício/);
      return { type: 'final', text: 'Resposta fictícia' };
    } };
    const result = await simulateMainFlow({ ...context, message }, prompts, model, clinic, undefined, undefined,
      { async search(actual, query) { assert.equal(actual, area); assert.equal(query, 'consulta fictícia'); return [{ pageContent: 'conteúdo fictício', metadata: {} }]; } });
    assert.equal(result.status, 'simulated');
  }
  const failingModel: ModelAdapter = { async step() { return { type: 'tool', name: 'pinecone_ocullare1', arguments: { query: 'teste' }, callId: 'id' }; } };
  const result = await simulateMainFlow(context, prompts, failingModel, clinic, undefined, undefined, { async search() { throw new Error('falha'); } });
  assert.deepEqual(result, { status: 'blocked', reason: 'knowledge_unavailable' });
});
