import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { formatarResumoConsulta, prepararResumoConsulta } from '../src/preparar-resumo-consulta.js';
const now = new Date('2026-12-20T12:00:00Z');
test('resumo normal mantém os gates e formato do nó original', () => {
  const dir = resolve(process.cwd(), '../workflows/Ocullare/tools_consulta');
  const file = readdirSync(dir).find(x => x.endsWith('sMqu8bBz7aQx17QJ.json'))!;
  const raw = JSON.parse(readFileSync(resolve(dir, file), 'utf8')); const workflow = Array.isArray(raw) ? raw[0] : raw;
  const code = workflow.nodes.find((n: { name: string }) => n.name === 'Processar Resumo V6.2').parameters.jsCode;
  class FixedDate extends Date { constructor(value?: string | number) { super(value === undefined ? now.getTime() : value); } }
  const original = new Function('$', '$json', 'Date', code) as (lookup: () => unknown, json: unknown, date: typeof Date) => {json: Record<string, unknown>}[];
  const base = { especialidade: { id: 1 }, medico: { id: 2 }, modalidade: 'particular', paciente: { id: 3, nome: 'Fictício', cpf: '52998224725', telefone: '92999999999' },
    slot: { id: 4, data: '2026-12-21', hora: '10:00', medico: { id: 2, nome: 'Fictício' }, especialidade_agendamento: { id: 1, nome: 'Retina' }, especialidades_permitidas: [{ id: 1 }] } };
  for (const prior of [base, { ...base, modalidade: 'convenio', convenio: { id: 5, nome: 'Convênio Fictício' } }, { ...base, slot: { ...base.slot, medico: { id: 3, nome: 'Fictício' } } }, {}]) {
    const expected = original(() => ({ first: () => ({ json: {} }) }), { stateRaw: structuredClone(prior) }, FixedDate)[0]!.json;
    const response = expected.resposta as { resumo?: { valor: string | null } };
    if (response.resumo?.valor === 'R$ 400,00') response.resumo.valor = 'R$ 450,00';
    const actual = prepararResumoConsulta(prior, now)!;
    assert.deepEqual(actual.state, expected.state); assert.deepEqual(actual.response, expected.resposta);
    if (actual.response.status === 'resumo_pronto' && actual.state.modalidade === 'convenio') {
      const text = formatarResumoConsulta(actual.response.resumo as Record<string, unknown>);
      assert.match(text, /💳 Atendimento: Convênio\n🏥 Convênio: Convênio Fictício/);
      assert.match(text, /📞 Telefone: 92 99999-9999/);
      assert.doesNotMatch(text, /Valor:|R\$/);
    }
  }
  const special = { ...base, medico_transferencia_humana: true, especialidade: { id: 1, nome: 'Retina' }, medico: { id: 2, nome: 'Profissional Fictícia' } };
  for (const prior of [special, { ...special, modalidade: 'convenio', convenio: null }, { ...special, paciente: null }, { ...special, medico: null }]) {
    const expected = original(() => ({ first: () => ({ json: { telefoneContato: '92999999999' } }) }), { stateRaw: structuredClone(prior) }, FixedDate)[0]!.json;
    const response = expected.resposta as { resumo?: { valor: string | null } };
    if (response.resumo?.valor === 'R$ 400,00') response.resumo.valor = 'R$ 450,00';
    const actual = prepararResumoConsulta(prior, now, '92999999999');
    assert.deepEqual(actual.state, expected.state); assert.deepEqual(actual.response, expected.resposta);
  }
});
