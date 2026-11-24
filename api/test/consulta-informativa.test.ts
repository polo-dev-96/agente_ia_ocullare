import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { verificarConvenio } from '../src/verificar-convenio.js';
import { consultarEspecialidadesMedico } from '../src/especialidades-medico.js';

function code(id: string, prefix: string): string {
  const dir = resolve(process.cwd(), '../workflows/Ocullare/tools_consulta');
  const name = readdirSync(dir).find(x => x.endsWith(`${id}.json`))!;
  const raw = JSON.parse(readFileSync(resolve(dir, name), 'utf8')); const workflow = Array.isArray(raw) ? raw[0] : raw;
  return workflow.nodes.find((n: {name: string}) => n.name.startsWith(prefix)).parameters.jsCode;
}
type Item = { json: Record<string, unknown> };
const base = { async specialties() { return { statusCode: 200, body: [] }; }, async doctors() { return { statusCode: 200, body: [] }; } };
test('verificação de convênio corresponde ao nó original e não confirma cobertura', async () => {
  const original = new Function('$', '$input', code('8sjT4bqrMMOFE39L', 'Interpretar Conv')) as (lookup: () => unknown, input: unknown) => Item[];
  const insurances = [{ id: 1, nome: 'Particular' }, { id: 2, nome: 'Saúde Fictício' }, { id: 3, nome: 'Saúde Fictício Plus' }, { id: 4, nome: 'Inativo', ativo: false }];
  for (const search of ['Saúde Fictício', 'saude fict', 'ausente', '']) {
    const expected = original(() => ({ first: () => ({ json: { nome_convenio: search } }) }), { first: () => ({ json: { statusCode: 200, body: insurances } }) })[0]!.json;
    const actual = await verificarConvenio(search, { ...base, async insurances() { return { statusCode: 200, body: insurances }; } });
    assert.deepEqual(actual, expected);
  }
  const partial = await verificarConvenio('Saúde', { ...base, async insurances() { return { statusCode: 200, body: { results: insurances, next: 'pagina' } }; } });
  assert.equal(partial.status, 'consulta_incompleta');
});
test('busca de especialidades por médico preserva correspondência e ambiguidade do n8n', async () => {
  const explode = new Function('$', '$json', code('4jMwgqaGFHarVzH2', 'Explodir Especialidades')) as (lookup: () => unknown, json: unknown) => Item[];
  const consolidate = new Function('$', '$input', code('4jMwgqaGFHarVzH2', 'Consolidar Especialidades')) as (lookup: () => unknown, input: unknown) => Item[];
  const specialties = [{ id: 1, nome: 'Retina' }, { id: 2, nome: 'Córnea' }];
  const docs = [[{ id: 11, nome: 'Ana Fictícia Silva', crm: 'f1' }, { id: 12, nome: 'Ana Fictícia Souza', crm: 'f2' }], [{ id: 11, nome: 'Ana Fictícia Silva', crm: 'f1' }]];
  const api = { async specialties() { return { statusCode: 200, body: specialties }; }, async doctors(id: number) { return { statusCode: 200, body: docs[id - 1] }; } };
  for (const medico of ['Ana Fictícia Silva', 'Ana Fictícia', 'Dra. Ana Ficticia Silv', 'Pessoa Ausente']) {
    const origin = explode(() => ({ first: () => ({ json: { medico } }) }), { statusCode: 200, body: specialties });
    const expected = consolidate(() => ({ all: () => origin }), { all: () => docs.map(body => ({ json: { statusCode: 200, body } })) })[0]!.json.resposta;
    assert.deepEqual(await consultarEspecialidadesMedico(medico, api), expected);
  }
});
