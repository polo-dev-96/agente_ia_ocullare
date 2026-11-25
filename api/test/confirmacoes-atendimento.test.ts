import { test } from 'node:test';
import assert from 'node:assert/strict';
import { modalidadeDeclarada, octConfirmado } from '../src/confirmacoes-atendimento.js';
import { simulateMainFlow, type MainContext, type ModelAdapter } from '../src/main-agent.js';

const context: MainContext = { channel: 'fixo', sessionId: 'sessao', contactId: 'contato', messageId: 'm1', name: 'Teste', message: '4', consultation: { etapa: 'aguardando_medico', especialidade: { id: 1 } }, exams: {}, history: [], now: new Date('2026-11-24T15:00:00Z') };
const prompts = { consulta: 'consulta', exames: 'exames' };
const clinic = { async specialties() { return { statusCode: 200, body: [{ id: 1, nome: 'Geral' }] }; }, async doctors() { return { statusCode: 200, body: [{ id: 10, nome: 'Médico A' }, { id: 11, nome: 'Médico B' }, { id: 12, nome: 'Médico C' }, { id: 13, nome: 'Médico D' }] }; } };
const tool = (name: string, args: object): ModelAdapter => ({ async step() { return { type: 'tool', name, arguments: args, callId: 'c' }; } });

test('após seleção do médico, pergunta modalidade e não deduz de número anterior', async () => {
  const result = await simulateMainFlow(context, prompts, tool('consultar_medicos', { selecao: '4' }), clinic);
  assert.equal(result.status, 'simulated'); if (result.status !== 'simulated') return;
  assert.match(result.response, /particular ou por convênio/); assert.equal(result.consultation.etapa, 'aguardando_modalidade'); assert.equal(result.consultation.modalidade, null);
});
test('impede o modelo de escolher modalidade sem declaração e de confirmar resumo antigo', async () => {
  const attempt = await simulateMainFlow({ ...context, message: 'quero marcar', consultation: { etapa: 'aguardando_modalidade', medico: { id: 13 } } }, prompts, tool('definir_modalidade', { modalidade: 'particular' }), clinic);
  assert.equal(attempt.status, 'simulated'); if (attempt.status === 'simulated') { assert.match(attempt.response, /particular ou por convênio/); assert.notEqual(attempt.consultation.modalidade_confirmada_paciente, 'particular'); }
  let booked = 0;
  const effects = { async registerPatient() { throw new Error('não chamar'); }, async bookConsultation() { booked++; throw new Error('não chamar'); } };
  const old = await simulateMainFlow({ ...context, message: 'sim', consultation: { etapa: 'aguardando_confirmacao', resumo_apresentado: true, modalidade: 'particular', medico: { id: 13 }, slot: { id: 5 }, paciente: { id: 8 } } }, prompts, tool('agendar_consulta', {}), clinic, effects);
  assert.equal(old.status, 'simulated'); if (old.status === 'simulated') { assert.match(old.response, /particular ou por convênio/); assert.equal(old.consultation.resumo_apresentado, false); assert.deepEqual(old.consultation.slot, { id: 5 }); }
  assert.equal(booked, 0);
});
test('opção numérica só vale na pergunta de modalidade e perguntas de preço não são escolha', () => {
  assert.equal(modalidadeDeclarada('1', { etapa: 'aguardando_medico' }, []), null);
  assert.equal(modalidadeDeclarada('1', { etapa: 'aguardando_modalidade', modalidade_perguntada_paciente: true }, []), 'particular');
  assert.equal(modalidadeDeclarada('2', { etapa: 'aguardando_modalidade', modalidade_perguntada_paciente: true }, []), 'convenio');
  assert.equal(modalidadeDeclarada('quanto custa particular?', {}, []), null);
  assert.equal(modalidadeDeclarada('não quero particular', {}, []), null);
});
test('escolha explícita confirma modalidade através do subfluxo', async () => {
  let i = 0; const model: ModelAdapter = { async step() { return i++ === 0 ? { type: 'tool', name: 'definir_modalidade', arguments: { modalidade: 'particular' }, callId: 'c' } : { type: 'final', text: 'Vou verificar a agenda.' }; } };
  const result = await simulateMainFlow({ ...context, message: '1', consultation: { etapa: 'aguardando_modalidade', modalidade_perguntada_paciente: true, medico: { id: 13 } } }, prompts, model, clinic);
  assert.equal(result.status, 'simulated'); if (result.status === 'simulated') assert.equal(result.consultation.modalidade_confirmada_paciente, 'particular');
});
const exams = { ativo: true, iniciado_explicitamente: true, etapa: 'aguardando_exame', ultima_lista: { tipo: 'exames', opcoes: [{ opcao: 1, exame_id: 28, nome: 'TOMOGRAFIA DE COERENCIA ÓPTICA (OCT) MONOCULAR' }, { opcao: 2, exame_id: 29, nome: 'OCT BILATERAL' }] } };
test('OCT não seleciona unilateralidade sem evidência; permite resposta explícita ou opção apresentada', async () => {
  assert.equal(octConfirmado('1', exams, 'Quero fazer OCT', []), false);
  const pergunta = [{ role: 'assistant' as const, text: 'Seu OCT é monocular ou para ambos os olhos?' }];
  assert.equal(octConfirmado('1', exams, 'um olho', pergunta), true);
  assert.equal(octConfirmado('1', exams, 'ambos os olhos', pergunta), false);
  assert.equal(octConfirmado('2', exams, 'ambos os olhos', pergunta), true);
  assert.equal(octConfirmado('1', exams, 'Quero fazer OCT', [{ role: 'user', text: 'tenho dor em um olho' }]), false);
  assert.equal(octConfirmado('1', exams, '1', [{ role: 'assistant', text: 'Escolha:\n1. OCT monocular\n2. OCT bilateral' }]), true);
  const result = await simulateMainFlow({ ...context, message: 'Quero fazer OCT', consultation: { modulo_rota_ocullare: 'exames' }, exams }, prompts, tool('selecionar_exames_ex', { selecao: '1' }), clinic);
  assert.equal(result.status, 'simulated'); if (result.status === 'simulated') { assert.match(result.response, /monocular ou para ambos/); assert.equal(result.exams.oct_lateralidade_pendente, true); assert.equal(result.exams.exames, undefined); }
});
test('exame legado não confirmado é removido da seleção ao retomar', async () => {
  const result = await simulateMainFlow({ ...context, message: 'particular', consultation: { modulo_rota_ocullare: 'exames' }, exams: { ativo: true, iniciado_explicitamente: true, etapa: 'aguardando_modalidade_exame', exames: [{ exame_id: 28, nome: 'OCT MONOCULAR' }] } }, prompts, tool('definir_modalidade_exame', { modalidade: 'particular' }), clinic);
  assert.equal(result.status, 'simulated'); if (result.status === 'simulated') { assert.match(result.response, /confirmar o exame/); assert.deepEqual(result.exams.exames, []); }
});
