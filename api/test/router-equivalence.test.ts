import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { routeMessage, type ConsultationState, type ExamState } from '../src/router.js';

test('decisões do roteador coincidem com os dois exports nos cenários de contexto', () => {
  const inputs = ['2', '1', '15/12/2026', 'quero marcar um exame', 'quero consulta', 'valor da consulta', 'quero resultado do exame', 'olá'];
  const states: [ConsultationState, ExamState][] = [
    [{ etapa: 'inicio' }, { ativo: false, iniciado_explicitamente: false, etapa: null }],
    [{ etapa: 'aguardando_medico', modulo_rota_ocullare: 'consulta' }, { ativo: false }],
    [{ etapa: 'inicio', modulo_rota_ocullare: 'exames' }, { ativo: true, iniciado_explicitamente: true, etapa: 'aguardando_data', exames: [{ exame_id: 1 }] }],
    [{ etapa: 'concluido', modulo_rota_ocullare: 'consulta' }, { ativo: false }]
  ];
  const directory = resolve(process.cwd(), '../workflows/Ocullare/IA PRODUCAO');
  for (const file of ['IA[HOMOLOGAÇÃO FIXO]_rKq5wekBpPich4zw.json', 'IA[HOMOLOGAÇÃO-MOVEL]_C67LlDqLUNscK4Yg.json']) {
    const parsed = JSON.parse(readFileSync(resolve(directory, file), 'utf8'));
    const workflow = Array.isArray(parsed) ? parsed[0] : parsed;
    const node = workflow.nodes.find((n: { name: string }) => n.name === 'Roteador Módulo V6.3.11 - Trava de Contexto');
    assert.ok(node);
    // Código local do export, usado apenas contra entradas fictícias.
    const execute = new Function('$', node.parameters.jsCode) as (lookup: (name: string) => unknown) => { json: Record<string, unknown> }[];
    for (const text of inputs) for (const [consultation, exams] of states) {
      const lookup = (name: string) => ({ first: () => ({ json: name === 'Preparar Contexto V6.2'
        ? { messagem: text, estado_operacional: structuredClone(consultation) }
        : { estadoExamesRaw: structuredClone(exams) } }) });
      const expected = execute(lookup)[0]!.json;
      const actual = routeMessage(text, consultation, exams);
      assert.equal(actual.route, expected.rota_modulo, `${file}: ${text}`);
      assert.equal(actual.reason, expected.motivo_rota, `${file}: ${text}`);
      assert.equal(actual.startExams, expected.iniciou_modulo_exames, `${file}: ${text}`);
      assert.equal(actual.persistLock, expected.persistir_trava_modulo, `${file}: ${text}`);
      assert.deepEqual(actual.consultation, expected.estado_consulta_persistir);
      assert.deepEqual(actual.exams, expected.estado_exames_obj);
    }
  }
});
