import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { consultarMedicos } from '../src/consultar-medicos.js';

const doctors = [{ id: 1, nome: 'Médico fictício', crm: 'TESTE' }, { id: 2, nome: 'Livia Adnet Done', crm: 'TESTE2' }];
const clinic = { async specialties() { return { statusCode: 200, body: [] }; }, async doctors() { return { statusCode: 200, body: { results: doctors } }; } };
test('sem especialidade não consulta a API', async () => {
  let calls = 0;
  const result = await consultarMedicos({}, 'LISTAR', { ...clinic, async doctors() { calls++; return { statusCode: 200, body: [] }; } });
  assert.equal(result.response.status, 'estado_invalido'); assert.equal(calls, 0);
});
test('médico com agenda especial exige encaminhamento humano', async () => {
  const result = await consultarMedicos({ especialidade: { id: 1 }, modalidade: 'particular' }, '2', clinic);
  assert.equal(result.state.medico_transferencia_humana, true); assert.equal(result.state.etapa, 'aguardando_modalidade_transferencia');
  assert.equal(result.state.modalidade, null); assert.equal(result.response.status, 'medico_selecionado_transferencia');
});
test('compara seleção e estado com o código original da versão selecionada', async () => {
  const dir = resolve(process.cwd(), '../workflows/Ocullare/tools_consulta/tools_consulta-29-08-2026');
  const file = readdirSync(dir).find(x => x.endsWith('bLUG8rpxJQmOAKTN.json'))!;
  const raw = JSON.parse(readFileSync(resolve(dir, file), 'utf8')); const workflow = Array.isArray(raw) ? raw[0] : raw;
  const node = workflow.nodes.find((n: { name: string }) => n.name === 'Processar Médicos V6');
  const original = new Function('$', '$json', node.parameters.jsCode) as (lookup: () => unknown, json: unknown) => {json: Record<string, unknown>}[];
  for (const selection of ['LISTAR', '1', '2', 'ninguém']) {
    const prior = { especialidade: { id: 1 }, modalidade: 'particular', slot: { id: 3 } };
    const lookup = () => ({ first: () => ({ json: { state: structuredClone(prior), selecao: selection } }) });
    const expected = original(lookup, { statusCode: 200, body: { results: doctors } })[0]!.json;
    const actual = await consultarMedicos(prior, selection, clinic);
    assert.deepEqual(actual.state, expected.state); assert.deepEqual(actual.response, expected.resposta);
  }
});
