import { test } from 'node:test';
import assert from 'node:assert/strict';
import { routeMessage } from '../src/router.js';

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
