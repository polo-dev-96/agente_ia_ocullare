import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { selecionarSlot } from '../src/selecionar-slot.js';
import { definirStatusPaciente } from '../src/definir-status-paciente.js';
const dir = resolve(process.cwd(), '../workflows/Ocullare/tools_consulta');
function loadCode(id: string, nodeName: string): string {
  const file = readdirSync(dir).find(x => x.endsWith(`${id}.json`))!;
  const raw = JSON.parse(readFileSync(resolve(dir, file), 'utf8')); const workflow = Array.isArray(raw) ? raw[0] : raw;
  return workflow.nodes.find((n: { name: string }) => n.name === nodeName).parameters.jsCode;
}
test('seleção de slot valida médico e especialidade como no nó original', () => {
  const original = new Function('$', '$json', loadCode('XPAQOvPqi0UwvuHr', 'Processar Seleção Slot V6.2')) as (lookup: () => unknown, json: unknown) => {json: Record<string, unknown>}[];
  const base = { especialidade: { id: 1, nome: 'Retina' }, medico: { id: 2, nome: 'Fictício' }, slots: [
    { opcao: 1, slot_id: 9, data: '2026-12-20', hora: '10:00', medico: { id: 2 }, especialidades_permitidas: [{ id: 1, nome: 'Retina' }] },
    { opcao: 2, slot_id: 10, data: '2026-12-20', hora: '11:00', medico: { id: 3 }, especialidades_permitidas: [{ id: 1 }] },
    { opcao: 3, slot_id: 11, data: '2026-12-20', hora: '12:00', medico: { id: 2 }, especialidades_permitidas: [] }
  ] };
  for (const selection of ['1', '2', '3', '4', 'inválido']) {
    const expected = original(() => ({ first: () => ({ json: { selecao: selection } }) }), { stateRaw: structuredClone(base) })[0]!.json;
    const actual = selecionarSlot(base, selection);
    assert.deepEqual(actual.state, expected.state); assert.deepEqual(actual.response, expected.resposta);
  }
});
test('status declarado mantém gates e transições do nó original', () => {
  const original = new Function('$', '$json', loadCode('OuytUJCbjRc0OUmO', 'Processar Status Paciente V6')) as (lookup: () => unknown, json: unknown) => {json: Record<string, unknown>}[];
  for (const base of [{}, { slot: { id: 1 }, cpf: 'fictício' }]) for (const selection of ['sim', 'não', 'incerto']) {
    const expected = original(() => ({ first: () => ({ json: { status: selection } }) }), { stateRaw: structuredClone(base) })[0]!.json;
    const actual = definirStatusPaciente(base, selection);
    assert.deepEqual(actual.state, expected.state); assert.deepEqual(actual.response, expected.resposta);
  }
});
