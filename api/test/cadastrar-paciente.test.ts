import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { prepararCadastroPaciente, processarCadastroPaciente } from '../src/cadastrar-paciente.js';
const patient = { nome: 'Paciente fictício', cpf: '52998224725', data_nascimento: '01/02/2000', telefone: '92999999999' };
test('gates e resposta de cadastro reproduzem os nós originais sem efetuar POST', () => {
  const dir = resolve(process.cwd(), '../workflows/Ocullare/tools_consulta');
  const file = readdirSync(dir).find(x => x.endsWith('Yrk3Cvf9x61CWrGv.json'))!;
  const raw = JSON.parse(readFileSync(resolve(dir, file), 'utf8')); const workflow = Array.isArray(raw) ? raw[0] : raw;
  const prepareCode = workflow.nodes.find((n: { name: string }) => n.name === 'Preparar Cadastro Completo V6.4.4').parameters.jsCode;
  const resultCode = workflow.nodes.find((n: { name: string }) => n.name === 'Processar Cadastro V6').parameters.jsCode;
  const prepare = new Function('$', '$json', prepareCode) as (lookup: () => unknown, json: unknown) => {json: Record<string, unknown>}[];
  const processPatient = new Function('$', '$json', resultCode) as (lookup: () => unknown, json: unknown) => {json: Record<string, unknown>}[];
  for (const state of [{ slot: { id: 1 }, paciente_status: 'nao', modalidade: 'particular', cpf: patient.cpf },
    { medico_transferencia_humana: true, paciente_status: 'nao', modalidade: 'particular', cpf: patient.cpf }, {}]) {
    const original = prepare(() => ({ first: () => ({ json: patient }) }), { stateRaw: structuredClone(state) })[0]!.json;
    const actual = prepararCadastroPaciente(state, patient);
    assert.deepEqual(actual, original);
    if (actual.validacao_ok) for (const api of [{ statusCode: 201, body: { id: 10 } }, { statusCode: 400, body: {} }]) {
      const expected = processPatient(() => ({ first: () => ({ json: structuredClone(original) }) }), api)[0]!.json;
      const outcome = processarCadastroPaciente(actual, api);
      assert.deepEqual(outcome.state, expected.state); assert.deepEqual(outcome.response, expected.resposta);
    }
  }
});
test('não reconhece resposta de sucesso quando os gates não passaram', () => {
  const invalid = prepararCadastroPaciente({}, patient);
  assert.equal(invalid.validacao_ok, false);
  assert.notEqual(processarCadastroPaciente(invalid, { statusCode: 201, body: { id: 10 } }).response.status, 'paciente_cadastrado');
});
