import { test } from 'node:test';
import assert from 'node:assert/strict';
import { routeMessage } from '../src/router.js';

test('roteador sem supervisor prioriza sintomas após contato ocular com MDF', () => {
  const consultation = { modulo_rota_ocullare: 'exames' };
  const exams = { ativo: true, iniciado_explicitamente: true, etapa: 'aguardando_exame' };
  const urgent = routeMessage('Entrou poeira de MDF no olho e ficou inchado', consultation, exams);
  assert.equal(urgent.route, 'consulta');
  assert.equal(urgent.reason, 'urgencia_prioritaria');
  assert.equal(urgent.exams.suspenso_por_troca_de_modulo, true);
  assert.equal(routeMessage('Trabalho com MDF e quero fazer OCT', consultation, exams).route, 'exames');
  assert.equal(routeMessage('Entrou poeira no olho, sem dor e sem inchaço', consultation, exams).route, 'exames');
});

test('seleciona exames e preserva o contexto de resposta curta', () => {
  assert.equal(routeMessage('Preciso agendar um exame').route, 'exames');
  const exam = { ativo: true, iniciado_explicitamente: true, etapa: 'aguardando_data', exames: [{ exame_id: 1 }] };
  const result = routeMessage('15/12/2026', { modulo_rota_ocullare: 'exames' }, exam);
  assert.equal(result.route, 'exames'); assert.deepEqual(result.exams, exam);
});
test('consulta em andamento tem prioridade inclusive para o número 2', () => {
  for (const text of ['2', 'quero marcar exame']) {
    assert.equal(routeMessage(text, { etapa: 'aguardando_medico', modulo_rota_ocullare: 'consulta' }).route, 'consulta');
  }
});
test('troca explícita de exames para consulta suspende e preserva dados', () => {
  const result = routeMessage('Quero marcar uma consulta', { modulo_rota_ocullare: 'exames' },
    { ativo: true, iniciado_explicitamente: true, etapa: 'aguardando_data', exames: [{ exame_id: 1 }] });
  assert.equal(result.route, 'consulta');
  assert.equal(result.exams.ativo, false);
  assert.equal(result.exams.suspenso_por_troca_de_modulo, true);
  assert.deepEqual(result.exams.exames, [{ exame_id: 1 }]);
});
test('pergunta lateral não inicia exame e consulta explícita é identificada', () => {
  assert.equal(routeMessage('Quero resultado do exame').route, 'consulta');
  assert.equal(routeMessage('Quero marcar consulta').reason, 'intencao_consulta');
});
