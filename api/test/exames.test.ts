import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { consultarExames, selecionarExames, definirModalidadeExame, selecionarConvenioExame, prepararResumoExame } from '../src/exames.js';

const dir = resolve(process.cwd(), '../workflows/Ocullare/tools_exame');
function nodeCode(id: string, prefix: string): string {
  const file = readdirSync(dir).find(x => x.endsWith(`${id}.json`))!;
  const raw = JSON.parse(readFileSync(resolve(dir, file), 'utf8')); const workflow = Array.isArray(raw) ? raw[0] : raw;
  return workflow.nodes.find((n: { name: string }) => n.name.startsWith(prefix)).parameters.jsCode;
}
type NodeResult = { json: Record<string, unknown> }[];
const prepare = new Function('$', '$json', nodeCode('2yn0ea2Nj3HkO5m1', 'Preparar Consulta')) as (lookup: () => unknown, json: unknown) => NodeResult;
const normalize = new Function('$', '$json', nodeCode('2yn0ea2Nj3HkO5m1', 'Normalizar Exames')) as (lookup: () => unknown, json: unknown) => NodeResult;
const select = new Function('$', '$json', nodeCode('ui3FY1pTAhyAPcjb', 'Processar Sele')) as (lookup: () => unknown, json: unknown) => NodeResult;
const base = { etapa: 'inicio_exames', exames: [] };
const body = { count: 2, next: null, previous: null, results: [{ id: 1, nome: 'Exame A', procedimento: null }, { id: 2, nome: 'Exame B', procedimento: 7 }] };
const api = { async specialties() { return { statusCode: 200, body: [] }; }, async doctors() { return { statusCode: 200, body: [] }; }, async exams() { return { statusCode: 200, body }; } };
test('consulta de exames corresponde aos nós originais', async () => {
  const query = { consulta: 'LISTAR', pagina: 1 };
  const prepared = prepare(() => ({ first: () => ({ json: query }) }), { stateRaw: structuredClone(base) })[0]!.json;
  const expected = normalize(() => ({ first: () => ({ json: prepared }) }), { statusCode: 200, body })[0]!.json;
  const actual = await consultarExames(base, query.consulta, query.pagina, api);
  assert.deepEqual(actual.state, expected.state); assert.deepEqual(actual.response, expected.resposta);
});
test('seleção múltipla e inválida correspondem ao nó original', async () => {
  const listed = await consultarExames(base, 'LISTAR', 1, api);
  for (const selection of ['2, 1; 2', '1, 9', '']) {
    const expected = select(() => ({ first: () => ({ json: { selecao: selection } }) }), { stateRaw: structuredClone(listed.state) })[0]!.json;
    const actual = selecionarExames(listed.state, selection);
    assert.deepEqual(actual.state, expected.state); assert.deepEqual(actual.response, expected.resposta);
  }
});
test('modalidade particular e convênio reproduzem os nós originais de exames', async () => {
  const mode = new Function('$', '$json', nodeCode('bwcsew4z3bg79fcs', 'Processar Modalidade')) as (lookup: () => unknown, json: unknown) => NodeResult;
  const normalizeInsurance = new Function('$', '$json', nodeCode('bwcsew4z3bg79fcs', 'Normalizar Conv')) as (lookup: () => unknown, json: unknown) => NodeResult;
  const state = { exames: [{ exame_id: 1, nome: 'Exame fictício' }], ultima_lista: { tipo: 'anterior' } };
  const insurances = [{ id: 1, nome: 'Particular' }, { id: 2, nome: 'Convênio fictício' }];
  for (const modalidade of ['particular', 'convênio', 'outro']) {
    const processed = mode(() => ({ first: () => ({ json: { modalidade } }) }), { stateRaw: structuredClone(state) })[0]!.json;
    const expected = processed.acao === 'convenios' ? normalizeInsurance(() => ({ first: () => ({ json: processed }) }), { statusCode: 200, body: insurances })[0]!.json : processed;
    const actual = await definirModalidadeExame(state, modalidade, { ...api, async insurances() { return { statusCode: 200, body: insurances }; } });
    assert.deepEqual(actual.state, expected.state); assert.deepEqual(actual.response, expected.resposta);
  }
});
test('seleção de convênio de exame corresponde ao nó original', () => {
  const original = new Function('$', '$json', nodeCode('ltFuhZeWCeuHeRFT', 'Processar Conv')) as (lookup: () => unknown, json: unknown) => NodeResult;
  const state = { modalidade: 'convenio', ultima_lista: { tipo: 'convenios_exame', opcoes: [{ opcao: 1, convenio_id: 7, nome: 'Convênio Fictício' }] } };
  for (const selection of ['1', 'Convenio Ficticio', 'outro']) {
    const expected = original(() => ({ first: () => ({ json: { selecao: selection } }) }), { stateRaw: structuredClone(state) })[0]!.json;
    const actual = selecionarConvenioExame(state, selection);
    assert.deepEqual(actual.state, expected.state); assert.deepEqual(actual.response, expected.resposta);
  }
});
test('resumo mínimo de exame mantém gates e resultado do nó original', () => {
  const original = new Function('$json', nodeCode('me3xgJn6L3v9gsQA', 'Processar Resumo')) as (json: unknown) => NodeResult;
  const valid = { exames: [{ nome: 'Exame fictício' }], modalidade: 'convenio', convenio: { id: 1, nome: 'Convênio fictício' },
    preferencias: { data_preferencial: '2026-12-01' }, paciente: { id: 1, nome: 'Pessoa Fictícia', cpf: '12345678901' }, pedido_medico: false };
  for (const state of [valid, {}, { ...valid, paciente: null }]) {
    const expected = original({ stateRaw: structuredClone(state) })[0]!.json;
    const actual = prepararResumoExame(state);
    assert.deepEqual(actual.state, expected.state); assert.deepEqual(actual.response, expected.resposta);
  }
});
