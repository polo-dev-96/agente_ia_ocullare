import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { consultarEspecialidades, type SpecialtyApi } from '../src/consultar-especialidades.js';
import { OcullareClient } from '../src/ocullare-client.js';

const specialties = [{ id: 1, nome: 'Clínica' }, { id: 2, nome: 'Retina' }];
const doctors = [{ id: 8, nome: 'Profissional fictício', crm: 'TESTE' }];
const api: SpecialtyApi = { async specialties() { return { statusCode: 200, body: specialties }; }, async doctors() { return { statusCode: 200, body: { results: doctors } }; } };

test('selecionar especialidade limpa dados dependentes e lista médicos', async () => {
  const result = await consultarEspecialidades({ etapa: 'inicio', paciente: { id: 1 }, slot: { id: 1 } }, 'retina', api);
  assert.equal(result.response.status, 'especialidade_selecionada_medicos_listados');
  assert.deepEqual(result.state.especialidade, { id: 2, nome: 'Retina' });
  assert.equal(result.state.paciente, null); assert.equal(result.state.slot, null);
  assert.equal(result.state.etapa, 'aguardando_medico');
  assert.deepEqual(result.response.medicos, [{ opcao: 1, medico_id: 8, nome: 'Profissional fictício', crm: 'TESTE' }]);
});
test('trata lista, opção inválida e falha parcial na busca de médicos', async () => {
  assert.equal((await consultarEspecialidades({}, 'LISTAR', api)).response.status, 'lista_especialidades');
  assert.equal((await consultarEspecialidades({}, '99', api)).response.status, 'opcao_invalida');
  const fail = await consultarEspecialidades({}, '1', { ...api, async doctors() { throw new Error('offline'); } });
  assert.equal(fail.response.status, 'erro_medicos'); assert.equal(fail.state.etapa, 'aguardando_medico');
  assert.deepEqual(fail.state.especialidade, { id: 1, nome: 'Clínica' });
});
test('compara os resultados com os dois nós JavaScript originais do workflow', async () => {
  const dir = resolve(process.cwd(), '../workflows/Ocullare/tools_consulta');
  const file = readdirSync(dir).find(x => x.endsWith('Ul4UtnNk28Zoa1Wy.json'))!;
  const parsed = JSON.parse(readFileSync(resolve(dir, file), 'utf8'));
  const workflow = Array.isArray(parsed) ? parsed[0] : parsed;
  const originalProcessorCode = workflow.nodes.find((n: { name: string }) => n.name === 'Processar Especialidades V6.2.1').parameters.jsCode;
  const normalize = workflow.nodes.find((n: { name: string }) => n.name === 'Normalizar Médicos Após Especialidade V6.2.1').parameters.jsCode;
  const original = new Function('$', '$json', originalProcessorCode) as (lookup: (name: string) => unknown, json: unknown) => {json: Record<string, unknown>}[];
  const originalDoctors = new Function('$', '$json', normalize) as (lookup: (name: string) => unknown, json: unknown) => {json: Record<string, unknown>}[];
  for (const selection of ['LISTAR', '2', 'retina', 'inexistente']) {
    const prior = { etapa: 'inicio', paciente: { id: 1 } };
    const lookup = (name: string) => ({ first: () => ({ json: name === 'Entrada - Especialidades V6' ? { selecao: selection } : { stateRaw: structuredClone(prior) } }) });
    const step = original(lookup, { statusCode: 200, body: specialties })[0]!.json;
    const expected = step.consultar_medicos ? originalDoctors(() => ({ first: () => ({ json: step }) }), { statusCode: 200, body: { results: doctors } })[0]!.json : step;
    const actual = await consultarEspecialidades(prior, selection, api);
    assert.deepEqual(actual.state, expected.state); assert.deepEqual(actual.response, expected.resposta);
  }
});
test('cliente da clínica reproduz método, caminhos e query usando serviço simulado', async () => {
  const urls: URL[] = [];
  const fetcher: typeof fetch = async (url, options) => { urls.push(new URL(String(url))); assert.equal(options?.method, 'GET'); return new Response(JSON.stringify([])); };
  const client = new OcullareClient('https://clinic.example/api/v1/', { name: 'Authorization', value: 'ficticio' }, fetcher);
  await client.specialties(); await client.doctors(2);
  assert.equal(urls[0]!.pathname, '/api/v1/especialidades/'); assert.equal(urls[0]!.searchParams.get('ordering'), 'nome');
  assert.equal(urls[1]!.pathname, '/api/v1/medicos/'); assert.equal(urls[1]!.searchParams.get('especialidade'), '2');
});
