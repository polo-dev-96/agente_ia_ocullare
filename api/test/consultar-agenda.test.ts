import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { consultarAgenda } from '../src/consultar-agenda.js';
const now = new Date('2026-12-20T14:00:40Z'); // 10:00 em Manaus.
const slots = [
  { id: 1, data: '2026-12-20', hora: '10:14', especialidade: { id: 1, nome: 'Retina' } },
  { id: 2, data: '2026-12-20', hora: '10:15', especialidade: { id: 1, nome: 'Retina' } },
  { id: 3, data: '2026-12-20', hora: '11:00', especialidade: { id: 9, nome: 'Outra' } },
  { id: 4, data: '2026-12-20', hora: 'invalida', especialidade: { id: 1, nome: 'Retina' } }
];
const api = { async specialties() { return { statusCode: 200, body: [] }; }, async doctors() { return { statusCode: 200, body: [] }; }, async slots() { return { statusCode: 200, body: slots }; } };
const base = { especialidade: { id: 1, nome: 'Retina' }, medico: { id: 2, nome: 'Fictício' }, modalidade: 'particular' };
test('margem de 15 minutos e compatibilidade de especialidade reproduzem o nó original', async () => {
  const dir = resolve(process.cwd(), '../workflows/Ocullare/tools_consulta/tools_consulta-29-08-2026');
  const file = readdirSync(dir).find(x => x.endsWith('D4QsfsMSUgPaVWx0.json'))!;
  const raw = JSON.parse(readFileSync(resolve(dir, file), 'utf8')); const workflow = Array.isArray(raw) ? raw[0] : raw;
  const prepareCode = workflow.nodes.find((n: { name: string }) => n.name === 'Preparar Agenda V6').parameters.jsCode;
  const processCode = workflow.nodes.find((n: { name: string }) => n.name === 'Processar Agenda V6.3 - Filtro Horário').parameters.jsCode;
  class FixedDate extends Date { constructor(value?: string | number) { super(value === undefined ? now.getTime() : value); } }
  const prepare = new Function('$', '$json', 'Date', prepareCode) as (lookup: () => unknown, json: unknown, date: typeof Date) => {json: Record<string, unknown>}[];
  const processSlots = new Function('$', '$json', 'Date', processCode) as (lookup: () => unknown, json: unknown, date: typeof Date) => {json: Record<string, unknown>}[];
  const query = { dtinicio_disponiveis: '2026-12-20', dtfim_disponiveis: '2026-12-25' };
  const prepared = prepare(() => ({ first: () => ({ json: query }) }), { stateRaw: structuredClone(base) }, FixedDate)[0]!.json;
  const expected = processSlots(() => ({ first: () => ({ json: prepared }) }), { statusCode: 200, body: slots }, FixedDate)[0]!.json;
  const actual = await consultarAgenda(base, query.dtinicio_disponiveis, query.dtfim_disponiveis, api, now);
  assert.deepEqual(actual.state, expected.state); assert.deepEqual(actual.response, expected.resposta);
  assert.equal(actual.response.total, 1);
});
test('agenda especial, datas inválidas e API indisponível não geram horários', async () => {
  assert.equal((await consultarAgenda({ ...base, medico_transferencia_humana: true }, '2026-12-20', '2026-12-25', api, now)).response.status, 'agenda_bloqueada_transferencia_humana');
  assert.equal((await consultarAgenda(base, '2026-02-30', '2026-12-25', api, now)).response.status, 'estado_invalido');
  const fail = await consultarAgenda(base, '2026-12-20', '2026-12-25', { ...api, async slots() { throw new Error('offline'); } }, now);
  assert.equal(fail.response.status, 'erro_api');
});
