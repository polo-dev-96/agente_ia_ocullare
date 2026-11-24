import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { consultarPacienteCpf, cpfValido } from '../src/consultar-paciente-cpf.js';
const cpf = '52998224725'; // Exemplo fictício usado apenas em testes.
const api = { async specialties() { return { statusCode: 200, body: [] }; }, async doctors() { return { statusCode: 200, body: [] }; },
  async patientByCpf() { return { statusCode: 200, body: [{ id: 1, nome: 'Paciente fictício', cpf, telefone: '00000000000' }] }; } };
test('valida dígitos e bloqueia CPF inválido sem acessar a API', async () => {
  assert.equal(cpfValido(cpf), true); assert.equal(cpfValido('11111111111'), false); assert.equal(cpfValido('52998224724'), false);
  let calls = 0;
  const result = await consultarPacienteCpf({ slot: { id: 1 }, paciente_status: 'sim' }, '000.000.000-00', { ...api, async patientByCpf() { calls++; return { statusCode: 200, body: [] }; } });
  assert.equal(result.response.status, 'dados_invalidos'); assert.equal(calls, 0);
});
test('localização de paciente reproduz nós originais em consulta normal e agenda especial', async () => {
  const dir = resolve(process.cwd(), '../workflows/Ocullare/tools_consulta');
  const file = readdirSync(dir).find(x => x.endsWith('FtvvtqOqk8l4afte.json'))!;
  const raw = JSON.parse(readFileSync(resolve(dir, file), 'utf8')); const workflow = Array.isArray(raw) ? raw[0] : raw;
  const prepareCode = workflow.nodes.find((n: { name: string }) => n.name === 'Preparar CPF V6').parameters.jsCode;
  const patientCode = workflow.nodes.find((n: { name: string }) => n.name === 'Processar Paciente V6').parameters.jsCode;
  const prepare = new Function('$', '$json', prepareCode) as (lookup: () => unknown, json: unknown) => {json: Record<string, unknown>}[];
  const processPatient = new Function('$', '$json', patientCode) as (lookup: () => unknown, json: unknown) => {json: Record<string, unknown>}[];
  for (const special of [false, true]) for (const body of [[], [{ id: 1, nome: 'Paciente fictício', cpf, telefone: '00000000000' }]]) {
    const prior = special ? { medico_transferencia_humana: true, modalidade: 'particular' } : { slot: { id: 1 }, paciente_status: 'sim' };
    const prepared = prepare(() => ({ first: () => ({ json: { cpf } }) }), { stateRaw: structuredClone(prior) })[0]!.json;
    const expected = processPatient(() => ({ first: () => ({ json: prepared }) }), { statusCode: 200, body })[0]!.json;
    const actual = await consultarPacienteCpf(prior, cpf, { ...api, async patientByCpf() { return { statusCode: 200, body }; } });
    assert.deepEqual(actual.state, expected.state); assert.deepEqual(actual.response, expected.resposta);
  }
});
