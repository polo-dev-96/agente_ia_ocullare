import { test } from 'node:test';
import assert from 'node:assert/strict';
import { simulateMainFlow, type MainContext, type ModelAdapter } from '../src/main-agent.js';

const context: MainContext = { channel: 'fixo', sessionId: 'sessao', contactId: 'contato', name: 'Pessoa fictícia', message: '2', consultation: {}, exams: {}, history: [], now: new Date('2026-11-26T14:00:00Z') };
const prompts = { consulta: 'Consulta', exames: 'Exames' };
const model: ModelAdapter = { async step() { throw new Error('a lista deve ser direta'); } };
const pages: number[] = [];
const clinic = { async specialties() { return { statusCode: 200, body: [] }; }, async doctors() { return { statusCode: 200, body: [] }; }, async exams(query: string, page: number) { assert.equal(query, 'LISTAR'); pages.push(page); return { statusCode: 200, body: { count: 3, next: page === 1 ? 'next' : null, previous: page === 2 ? 'previous' : null, results: page === 1 ? [{ id: 1, nome: 'Exame A' }, { id: 2, nome: 'Exame B' }] : [{ id: 3, nome: 'Exame C' }] } }; } };

test('selecionar exames apresenta lista paginada e permite escolher mais de um número', async () => {
  pages.length = 0;
  const first = await simulateMainFlow(context, prompts, model, clinic);
  assert.equal(first.status, 'simulated'); if (first.status !== 'simulated') return;
  assert.match(first.response, /1\. Exame A/); assert.match(first.response, /2\. Exame B/); assert.match(first.response, /próxima/);
  assert.equal(first.exams.etapa, 'aguardando_exame');
  const selected = await simulateMainFlow({ ...context, message: '1, 2', consultation: first.consultation, exams: first.exams }, prompts, model, clinic);
  assert.equal(selected.status, 'simulated'); if (selected.status === 'simulated') { assert.match(selected.response, /Exame A/); assert.match(selected.response, /Exame B/); assert.equal(selected.exams.etapa, 'aguardando_modalidade_exame'); }
  const next = await simulateMainFlow({ ...context, message: 'próxima', consultation: first.consultation, exams: first.exams }, prompts, model, clinic, undefined, undefined, undefined, { async classify() { throw new Error('não deve classificar navegação'); } });
  assert.equal(next.status, 'simulated'); if (next.status === 'simulated') { assert.match(next.response, /1\. Exame C/); assert.match(next.response, /anterior/); }
  assert.deepEqual(pages, [1, 2]);
});
test('falha na consulta da lista é informada ao paciente', async () => {
  const result = await simulateMainFlow(context, prompts, model, { ...clinic, async exams() { return { statusCode: 500, body: null }; } });
  assert.equal(result.status, 'simulated'); if (result.status === 'simulated') assert.match(result.response, /Não consegui consultar/);
});
test('nome de exame já informado continua no agente', async () => {
  const assistant: ModelAdapter = { async step() { return { type: 'final', text: 'Vou procurar o OCT.' }; } };
  const result = await simulateMainFlow({ ...context, message: 'Quero fazer exame OCT' }, prompts, assistant, clinic);
  assert.equal(result.status, 'simulated'); if (result.status === 'simulated') assert.equal(result.response, 'Vou procurar o OCT.');
});
