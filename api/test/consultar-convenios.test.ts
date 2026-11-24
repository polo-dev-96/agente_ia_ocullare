import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { consultarConvenios } from '../src/consultar-convenios.js';
const list = [{ id: 1, nome: 'Particular' }, { id: 2, nome: 'Convênio fictício' }];
const api = { async specialties() { return { statusCode: 200, body: [] }; }, async doctors() { return { statusCode: 200, body: [] }; }, async insurances() { return { statusCode: 200, body: list }; } };
test('comparação de convênios normal e transferência com o workflow selecionado', async () => {
  const dir = resolve(process.cwd(), '../workflows/Ocullare/tools_consulta');
  const file = readdirSync(dir).find(x => x.endsWith('0FeOiXa65kqNlp0P.json'))!;
  const raw = JSON.parse(readFileSync(resolve(dir, file), 'utf8')); const workflow = Array.isArray(raw) ? raw[0] : raw;
  const node = workflow.nodes.find((n: { name: string }) => n.name === 'Processar Convênios V6.2');
  const original = new Function('$', '$json', node.parameters.jsCode) as (lookup: (name: string) => unknown, json: unknown) => {json: Record<string, unknown>}[];
  for (const transfer of [false, true]) for (const selection of ['LISTAR', '1', 'Convênio fictício', 'inválido']) {
    const prior = { modalidade: 'convenio', medico_transferencia_humana: transfer, slot: { id: 1 }, paciente: { id: 2 } };
    const lookup = (name: string) => ({ first: () => ({ json: name === 'Entrada - Convênios V6' ? { selecao: selection } : { stateRaw: structuredClone(prior) } }) });
    const expected = original(lookup, { statusCode: 200, body: list })[0]!.json;
    const actual = await consultarConvenios(prior, selection, api);
    assert.deepEqual(actual.state, expected.state); assert.deepEqual(actual.response, expected.resposta);
  }
});
test('modo errado ou falha de API não seleciona convênio', async () => {
  assert.equal((await consultarConvenios({ modalidade: 'particular' }, 'LISTAR', api)).response.status, 'estado_invalido');
  assert.equal((await consultarConvenios({ modalidade: 'convenio' }, 'LISTAR', { ...api, async insurances() { throw new Error('offline'); } })).response.status, 'erro_api');
});
