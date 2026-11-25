import { test } from 'node:test';
import assert from 'node:assert/strict';
import { simulateMainFlow, type MainContext, type ModelAdapter } from '../src/main-agent.js';

const context: MainContext = { channel: 'fixo', sessionId: 'sessao', contactId: 'contato', name: 'Pessoa', message: 'Dra Nara\nOftalmologia Geral', consultation: { etapa: 'inicio' }, exams: {}, history: [], now: new Date('2026-11-25T13:00:00Z') };
const prompts = { consulta: 'Consulta', exames: 'Exames' };
const clinic = { async specialties() { return { statusCode: 200, body: [{ id: 1, nome: 'Oftalmologia Geral' }, { id: 2, nome: 'Glaucoma' }] }; },
  async doctors() { return { statusCode: 200, body: [{ id: 10, nome: 'Dra Nara Lídia Vieira Lopes' }] }; } };
const model = (): ModelAdapter => { let calls = 0; return { async step() { return calls++ === 0
  ? { type: 'tool', name: 'consultar_especialidades_medico', arguments: { medico: 'Dra Nara' }, callId: 'c' }
  : { type: 'final', text: 'Qual especialidade você deseja?' }; } }; };

test('aproveita especialidade em mensagens agrupadas e valida médico antes de perguntar modalidade', async () => {
  const result = await simulateMainFlow(context, prompts, model(), clinic);
  assert.equal(result.status, 'simulated'); if (result.status !== 'simulated') return;
  assert.equal(result.response, 'O atendimento será particular ou por convênio?');
  assert.equal((result.consultation.especialidade as { id: number }).id, 1);
  assert.equal((result.consultation.medico as { id: number }).id, 10);
  assert.equal(result.consultation.etapa, 'aguardando_modalidade');
});
test('não escolhe especialidade quando a mensagem é ambígua ou nega a opção', async () => {
  for (const message of ['Dra Nara, Glaucoma ou Oftalmologia Geral?', 'Dra Nara, não quero Oftalmologia Geral']) {
    const result = await simulateMainFlow({ ...context, message }, prompts, model(), clinic);
    assert.equal(result.status, 'simulated'); if (result.status === 'simulated') assert.equal(result.consultation.especialidade, undefined);
  }
});
test('ao voltar para horário pendente retoma pergunta sem detalhes comerciais', async () => {
  let called = false;
  const never: ModelAdapter = { async step() { called = true; return { type: 'final', text: 'Informação desnecessária.' }; } };
  const result = await simulateMainFlow({ ...context, message: 'sim', consultation: { etapa: 'aguardando_slot', modalidade: 'particular', modalidade_confirmada_paciente: 'particular', modulo_rota_ocullare: 'exames', supervisor_troca_pendente: { origem: 'exames', destino: 'consulta', mensagem: 'quero continuar com a consulta' } }, exams: { ativo: true, iniciado_explicitamente: true, etapa: 'aguardando_exame' } }, prompts, never, clinic, undefined, undefined, undefined, { async classify() { throw new Error('não chamar'); } });
  assert.equal(result.status, 'simulated'); if (result.status === 'simulated') { assert.match(result.response, /dia e horário/); assert.doesNotMatch(result.response, /inclui|adicional/i); }
  assert.equal(called, false);
});
