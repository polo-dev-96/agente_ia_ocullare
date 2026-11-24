import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { definirModalidade } from '../src/definir-modalidade.js';
const insurance = [{ id: 1, nome: 'Particular' }, { id: 2, nome: 'Convênio fictício' }];
const api = { async specialties() { return { statusCode: 200, body: [] }; }, async doctors() { return { statusCode: 200, body: [] }; }, async insurances() { return { statusCode: 200, body: insurance }; } };

test('reproduz modalidades, inclusive busca de convênio para transferência, contra os nós originais', async () => {
  const dir = resolve(process.cwd(), '../workflows/Ocullare/tools_consulta');
  const file = readdirSync(dir).find(x => x.endsWith('X4NABiPb5hpIEBrG.json'))!;
  const raw = JSON.parse(readFileSync(resolve(dir, file), 'utf8')); const workflow = Array.isArray(raw) ? raw[0] : raw;
  const initial = workflow.nodes.find((n: { name: string }) => n.name === 'Processar Modalidade V6.2').parameters.jsCode;
  const later = workflow.nodes.find((n: { name: string }) => n.name === 'Processar Lista Convênios Transferência V6.2').parameters.jsCode;
  const original = new Function('$', '$json', initial) as (lookup: () => unknown, json: unknown) => {json: Record<string, unknown>}[];
  const originalList = new Function('$', '$json', later) as (lookup: () => unknown, json: unknown) => {json: Record<string, unknown>}[];
  for (const special of [false, true]) for (const mode of ['particular', 'convênio', 'invalido']) {
    const prior = { medico: { id: 1 }, medico_transferencia_humana: special, slot: { id: 2 }, paciente: { id: 3 }, convenio: { id: 4 } };
    const lookup = () => ({ first: () => ({ json: { modalidade: mode } }) });
    const step = original(lookup, { stateRaw: structuredClone(prior) })[0]!.json;
    const expected = step.listar_convenios_transferencia ? originalList(() => ({ first: () => ({ json: step }) }), { statusCode: 200, body: insurance })[0]!.json : step;
    const actual = await definirModalidade(prior, mode, api);
    assert.deepEqual(actual.state, expected.state); assert.deepEqual(actual.response, expected.resposta);
  }
});
test('ausência de médico bloqueia e falha de convênios impede transferência', async () => {
  assert.equal((await definirModalidade({}, 'particular', api)).response.status, 'estado_invalido');
  const result = await definirModalidade({ medico: { id: 1 }, medico_transferencia_humana: true }, 'convênio', { ...api, async insurances() { throw new Error('offline'); } });
  assert.equal(result.response.status, 'erro_listar_convenios_transferencia'); assert.equal(result.response.transferir_agora, false);
});
