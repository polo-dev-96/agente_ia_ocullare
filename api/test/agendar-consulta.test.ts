import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { prepararAgendamento, processarAgendamento } from '../src/agendar-consulta.js';
const base = { etapa: 'aguardando_confirmacao', resumo_apresentado: true, especialidade: { id: 1 }, medico: { id: 2 }, modalidade: 'particular',
  paciente: { id: 3, telefone: '92999999999' }, slot: { id: 4, medico: { id: 2 }, especialidade_agendamento: { id: 1 }, especialidades_permitidas: [{ id: 1 }] } };
test('gates bloqueiam sem confirmação explícita ou dados clínicos válidos', () => {
  assert.equal(prepararAgendamento(base, 'sessao-ficticia', false).validacao_ok, false);
  const invalid = prepararAgendamento({ ...base, medico: { id: 99 } }, 'sessao-ficticia', true);
  assert.equal(invalid.validacao_ok, false);
  assert.equal(processarAgendamento(invalid, { statusCode: 200, body: { consulta: { id: 1 } } }).response.status, 'bloqueado_por_estado');
});
test('preparação e resultado reproduzem o workflow original para tentativas válidas', () => {
  const dir = resolve(process.cwd(), '../workflows/Ocullare/tools_consulta');
  const file = readdirSync(dir).find(x => x.endsWith('1sCexzfEOdInqdbD.json'))!;
  const raw = JSON.parse(readFileSync(resolve(dir, file), 'utf8')); const workflow = Array.isArray(raw) ? raw[0] : raw;
  const prepareCode = workflow.nodes.find((n: { name: string }) => n.name === 'Preparar Agendamento V6.2').parameters.jsCode;
  const processCode = workflow.nodes.find((n: { name: string }) => n.name === 'Processar Agendamento V6.2').parameters.jsCode;
  const prepare = new Function('$', '$json', prepareCode) as (lookup: () => unknown, json: unknown) => {json: Record<string, unknown>}[];
  const processBooking = new Function('$', '$json', processCode) as (lookup: () => unknown, json: unknown) => {json: Record<string, unknown>}[];
  const original = prepare(() => ({ first: () => ({ json: { sessionId: 's1' } }) }), { stateRaw: structuredClone(base) })[0]!.json;
  original.valor = '450.00';
  const actual = prepararAgendamento(base, 's1', true);
  assert.deepEqual(actual, original);
  assert.equal(prepararAgendamento({ ...base, modalidade: 'convenio', convenio: { id: 5 } }, 's1', true).valor, '400.00');
  for (const api of [{ statusCode: 201, body: { consulta: { id: 8 }, idempotente: false } }, { statusCode: 409, body: { code: 'slot_indisponivel' } },
    { statusCode: 409, body: { code: 'agendamento_em_processamento' } }, { statusCode: 409, body: { code: 'idempotency_key_reutilizada' } }, { statusCode: 503, body: {} }]) {
    const expected = processBooking(() => ({ first: () => ({ json: structuredClone(original) }) }), api)[0]!.json;
    const outcome = processarAgendamento(actual, api);
    assert.deepEqual(outcome.state, expected.state); assert.deepEqual(outcome.response, expected.resposta);
  }
});
