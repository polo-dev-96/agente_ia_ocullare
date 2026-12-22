import { test } from 'node:test';
import assert from 'node:assert/strict';
import { simulateMainFlow, type MainContext, type ModelAdapter } from '../src/main-agent.js';
import { validarCadastrarPacienteExame, dadosExameFornecidos, pedidoMedicoDireto, dataExameDireto, prepararPreAgendamentoExame } from '../src/exames-fluxo.js';
import { OcullareClinicEffects } from '../src/clinic-effects.js';
import { WtsConsultationClient } from '../src/wts-consultation-effects.js';

const now = new Date('2026-11-25T14:00:00Z');
const prompts = { consulta: 'Consulta', exames: 'Exames' };
const patient = { nome: 'Pessoa Fictícia', cpf: '52998224725', data_nascimento: '01/01/2000', telefone: '92999999999' };
const state = { ativo: true, iniciado_explicitamente: true, etapa: 'aguardando_dados_paciente_exame', modalidade: 'particular', modalidade_confirmada_paciente: 'particular', exames: [{ exame_id: 7, nome: 'Exame Fictício' }] };
const context: MainContext = { channel: 'fixo', sessionId: 'sessao', contactId: 'contato', messageId: 'm1', name: 'Pessoa', message: `Pessoa Fictícia ${patient.cpf} ${patient.data_nascimento} ${patient.telefone}`, consultation: { modulo_rota_ocullare: 'exames' }, exams: state, history: [], now };
const model = (name: string, args: Record<string, unknown>): ModelAdapter => { let called = false; return { async step() { if (!called) { called = true; return { type: 'tool', name, arguments: args, callId: 'id' }; } return { type: 'final', text: 'Dados incompletos.' }; } }; };
const clinic = { async specialties() { return { statusCode: 200, body: [] }; }, async doctors() { return { statusCode: 200, body: [] }; }, async patientByCpf() { return { statusCode: 200, body: [{ id: 5, ...patient }] }; } };

test('percorre paciente existente, pedido, data, resumo e confirmação com serviços simulados', async () => {
  const order: string[] = [];
  const effects = { async registerPatient() { throw new Error('não cadastrar existente'); }, async bookConsultation() { throw new Error('não agendar consulta'); }, async preScheduleExam(payload: Record<string, unknown>) { order.push('post'); assert.deepEqual(payload.exames, [7]); assert.equal(payload.paciente_id, 5); return { statusCode: 201, body: { id: 99 } }; } };
  const wts = { async createSummaryCard() { throw new Error('card consulta não deve ser criado'); }, async createExamCard() { order.push('card'); throw new Error('falha complementar'); }, async transfer(_s: string, _t: string, kind: string) { order.push(kind); } };
  const first = await simulateMainFlow(context, prompts, model('validar_cadastrar_paciente_exame', patient), clinic, effects, wts);
  assert.equal(first.status, 'simulated'); if (first.status !== 'simulated') return;
  assert.match(first.response, /pedido médico/); assert.equal(first.exams.etapa, 'aguardando_pedido_medico_exame');
  const second = await simulateMainFlow({ ...context, message: 'não', exams: first.exams }, prompts, model('consultar_exames_ex', {}), clinic, effects, wts);
  assert.equal(second.status, 'simulated'); if (second.status !== 'simulated') return; assert.equal(second.exams.pedido_medico, false);
  const third = await simulateMainFlow({ ...context, message: '30/11/2026', exams: second.exams }, prompts, model('consultar_exames_ex', {}), clinic, effects, wts);
  assert.equal(third.status, 'simulated'); if (third.status !== 'simulated') return;
  assert.match(third.response, /pré-agendamento/); assert.match(third.response, /ainda serão analisados/); assert.equal(third.exams.etapa, 'aguardando_confirmacao_exame'); assert.deepEqual(order, []);
  const fourth = await simulateMainFlow({ ...context, message: 'sim', exams: third.exams }, prompts, model('consultar_exames_ex', {}), clinic, effects, wts);
  assert.equal(fourth.status, 'simulated'); if (fourth.status !== 'simulated') return;
  assert.equal(fourth.exams.pre_agendamento_criado, true); assert.match(fourth.response, /ainda não estão confirmados/); assert.deepEqual(order, ['post', 'card', 'exames']);
});
test('CPF não encontrado cadastra apenas após consulta válida; falha na consulta não cria cadastro', async () => {
  let count = 0;
  const effects = { async registerPatient(p: any) { count++; assert.equal(p.cpf, patient.cpf); return { statusCode: 201, body: { id: 9 } }; }, async bookConsultation() { throw new Error('não chamar'); } };
  const foundNone = { ...clinic, async patientByCpf() { return { statusCode: 200, body: [] }; } };
  const result = await validarCadastrarPacienteExame(state, patient, foundNone, effects, now);
  assert.equal(result.response.cadastro_criado, true); assert.equal(count, 1);
  const failed = await validarCadastrarPacienteExame(state, patient, { ...clinic, async patientByCpf() { return { statusCode: 500, body: null }; } }, effects, now);
  assert.equal(failed.response.status, 'erro_consulta_paciente_exame'); assert.equal(count, 1);
  const invalid = await validarCadastrarPacienteExame(state, { ...patient, cpf: '12345678900' }, foundNone, effects, now);
  assert.equal(invalid.response.status, 'dados_paciente_exame_invalidos'); assert.equal(count, 1);
});
test('dados de cadastro precisam ter sido informados pelo paciente', () => {
  assert.equal(dadosExameFornecidos(patient, [`Pessoa Fictícia, CPF ${patient.cpf}`, '01/01/2000 e (92) 99999-9999']), true);
  assert.equal(dadosExameFornecidos(patient, [`Pessoa Fictícia, CPF ${patient.cpf}`, '01/01/2000']), false);
  assert.equal(dadosExameFornecidos({ ...patient, nome: 'Outra Pessoa' }, [context.message]), false);
});
test('pedido médico opcional e data não aceita inválida ou passada', () => {
  const selected = pedidoMedicoDireto({ ...state, etapa: 'aguardando_pedido_medico_exame', paciente: { id: 5 } }, 'sim');
  assert.equal(selected.state.pedido_medico, true); assert.equal(selected.state.etapa, 'aguardando_data_exame');
  assert.match(dataExameDireto(selected.state, '31/02/2027', now).output, /não é válida/);
  assert.match(dataExameDireto(selected.state, '24/11/2026', now).output, /já passou/);
});
test('não cria pré-agendamento sem resumo, confirmação e dados válidos', () => {
  const prepared = { ...state, etapa: 'aguardando_confirmacao_exame', resumo_apresentado: true, paciente: { id: 1 }, preferencias: { data_preferencial: '2026-12-01' } };
  assert.equal(prepararPreAgendamentoExame(prepared, false).validacao_ok, false);
  assert.equal(prepararPreAgendamentoExame({ ...prepared, resumo_apresentado: false }, true).validacao_ok, false);
  assert.equal(prepararPreAgendamentoExame({ ...prepared, pre_agendamento_criado: true }, true).validacao_ok, false);
  assert.equal(prepararPreAgendamentoExame(prepared, true).validacao_ok, true);
});
test('POST de exame reproduz endpoint e não repete a mesma intenção', async () => {
  let posts = 0; const cache = new Map<string, any>();
  const journal = { async execute(key: string, _request: unknown, action: () => Promise<any>) { if (!cache.has(key)) cache.set(key, await action()); return cache.get(key); }, async close() {} };
  const fetcher: typeof fetch = async (url, init) => { posts++; assert.match(String(url), /pre-agendamentos\/exames\/$/); assert.equal(init?.method, 'POST'); return new Response(JSON.stringify({ id: 1 }), { status: 201 }); };
  const client = new OcullareClinicEffects('https://clinic.example/api/v1/', { name: 'Authorization', value: 'token' }, fetcher, journal);
  const payload = { paciente_id: 5, exames: [7], data_preferencial: '2026-12-01' };
  assert.equal((await client.preScheduleExam(payload, 'sessao')).statusCode, 201); assert.equal((await client.preScheduleExam(payload, 'sessao')).statusCode, 201); assert.equal(posts, 1);
});
test('reagendamento prevalece sobre pedido médico e não confirma transferência se falhar', async () => {
  const exams = { ...state, etapa: 'aguardando_pedido_medico_exame' };
  const effects = { async createSummaryCard() { return { statusCode: 200, body: {} }; }, async transfer() { throw new Error('erro'); } };
  const response = await simulateMainFlow({ ...context, message: 'Quero reagendar', exams }, prompts, model('consultar_exames_ex', {}), clinic, undefined, effects);
  assert.equal(response.status, 'simulated'); if (response.status === 'simulated') { assert.match(response.response, /Não consegui encaminhar/); assert.equal(response.exams.pedido_medico, undefined); }
});
test('erro no POST não cria card nem transfere atendimento', async () => {
  const exams = { ...state, etapa: 'aguardando_confirmacao_exame', resumo_apresentado: true, paciente: { id: 5 }, preferencias: { data_preferencial: '2026-12-01' } };
  let cards = 0, transfers = 0;
  const effects = { async registerPatient() { throw new Error('não chamar'); }, async bookConsultation() { throw new Error('não chamar'); }, async preScheduleExam() { return { statusCode: 500, body: null }; } };
  const wts = { async createSummaryCard() { throw new Error('não chamar'); }, async createExamCard() { cards++; return { statusCode: 200, body: {} }; }, async transfer() { transfers++; } };
  const result = await simulateMainFlow({ ...context, message: 'sim', exams }, prompts, model('consultar_exames_ex', {}), clinic, effects, wts);
  assert.equal(result.status, 'simulated'); if (result.status === 'simulated') { assert.match(result.response, /Não consegui registrar/); assert.notEqual(result.exams.pre_agendamento_criado, true); }
  assert.equal(cards, 0); assert.equal(transfers, 0);
});
test('card e transferência de exames usam os parâmetros do workflow com transporte simulado', async () => {
  const requests: { path: string; body: any }[] = [];
  const journal = { async execute(_key: string, _request: unknown, action: () => Promise<any>) { return action(); }, async close() {} };
  const fetcher: typeof fetch = async (url, init) => { requests.push({ path: new URL(String(url)).pathname, body: JSON.parse(String(init?.body)) }); return new Response('{}', { status: 201 }); };
  const wts = new WtsConsultationClient('token-ficticio', fetcher, journal);
  await wts.createExamCard('sessao', 'contato', { ...state, pre_agendamento_criado: true, pre_agendamento: { id: 99 }, paciente: { nome: 'Pessoa Fictícia', cpf: patient.cpf }, preferencias: { data_preferencial: '2026-12-01' } }, 'escopo');
  await wts.transfer('sessao', 'Resumo fictício', 'exames', 'escopo');
  assert.equal(requests[0]!.path, '/crm/v1/panel/card'); assert.equal(requests[0]!.body.stepId, 'bce35772-9ea9-45fe-9e45-9690e5320035');
  assert.equal(requests[2]!.body.newDepartmentId, 'f1f2f400-dc5c-412e-9a5c-93c24bbe8a75');
});
test('confirmar troca para exames não confirma pré-agendamento pendente', async () => {
  const exams = { ...state, etapa: 'aguardando_confirmacao_exame', ativo: false, suspenso_por_troca_de_modulo: true, resumo_apresentado: true, paciente: { id: 5 }, preferencias: { data_preferencial: '2026-12-01' } };
  let posts = 0;
  const effects = { async registerPatient() { throw new Error('não chamar'); }, async bookConsultation() { throw new Error('não chamar'); }, async preScheduleExam() { posts++; return { statusCode: 201, body: {} }; } };
  const specialist: ModelAdapter = { async step() { return { type: 'final', text: 'Vamos continuar os exames.' }; } };
  const result = await simulateMainFlow({ ...context, message: 'sim', exams, consultation: { modulo_rota_ocullare: 'consulta', etapa: 'aguardando_slot', supervisor_troca_pendente: { origem: 'consulta', destino: 'exames', mensagem: 'quero voltar aos exames' } } }, prompts, specialist, clinic, effects, undefined, undefined, { async classify() { throw new Error('não chamar'); } });
  assert.equal(result.status, 'simulated'); assert.equal(posts, 0);
});
test('pedido de atendimento humano em exames usa a equipe correta sem criar pré-agendamento', async () => {
  const calls: string[] = [];
  let summary = '';
  const effects = { async registerPatient() { throw new Error('não chamar'); }, async bookConsultation() { throw new Error('não chamar'); }, async preScheduleExam() { calls.push('post'); return { statusCode: 201, body: {} }; } };
  const wts = { async createSummaryCard() { throw new Error('não chamar'); }, async createExamCard() { calls.push('card'); return { statusCode: 200, body: {} }; }, async transfer(_session: string, value: string, kind: string) { calls.push(kind); summary = value; } };
  const assistant: ModelAdapter = { async step() { throw new Error('não deve consultar modelo'); } };
  const names = 'Retinografia; Campimetria 24-2; OCT de disco CFN; Tonometria';
  const history = [{ role: 'user' as const, text: names }, { role: 'user' as const, text: 'Proasa. Dr. José Arthur mencionou sexta-feira à tarde.' }];
  const supervisor = { async classify() { throw new Error('não deve consultar supervisor'); } };
  const exams = { ...state, etapa: 'aguardando_confirmacao_exame', resumo_apresentado: true, imagem_exames_pendente: names };
  const result = await simulateMainFlow({ ...context, now: new Date('2026-12-24T14:00:00Z'), message: 'Pode me passar para alguém?', exams, history }, prompts, assistant, clinic, effects, wts, undefined, supervisor);
  assert.equal(result.status, 'simulated');
  if (result.status !== 'simulated') return;
  assert.match(result.response, /Encaminhei/); assert.equal(result.exams.etapa, 'aguardando_confirmacao_exame');
  assert.match(result.response, /em recesso de Natal.*segunda-feira, 28\/12/);
  assert.equal(result.exams.imagem_exames_pendente, names); assert.notEqual(result.exams.pre_agendamento_criado, true);
  assert.equal(result.exams.transferencia_atendimento_exame_concluida, true);
  for (const word of ['Retinografia', 'Campimetria 24-2', 'OCT de disco CFN', 'Tonometria', 'Proasa', 'sexta-feira à tarde']) assert.ok(summary.includes(word));
  assert.match(summary, /pendentes de confirmação/);
  for (const message of ['ok', 'eu aguardo', 'sim']) {
    const acknowledged = await simulateMainFlow({ ...context, exams: result.exams, consultation: result.consultation, message }, prompts, assistant, clinic, effects, wts, undefined, supervisor);
    assert.equal(acknowledged.status, 'simulated');
    if (acknowledged.status === 'simulated') assert.match(acknowledged.response, /já foi encaminhado/);
  }
  assert.deepEqual(calls, ['exames']);
});
test('pedido hipotético ou negativo não transfere e falha de encaminhamento é informada', async () => {
  let transfers = 0;
  const wts = { async createSummaryCard() { throw new Error('não chamar'); }, async transfer() { transfers++; } };
  const unsolicited = await simulateMainFlow({ ...context, message: 'Quais exames existem?' }, prompts, model('atribuirAtendimentoExame', { resumo: 'Solicitação fictícia' }), clinic, undefined, wts);
  assert.equal(unsolicited.status, 'simulated'); assert.equal(transfers, 0);
  for (const message of ['Posso falar com alguém se precisar?', 'Não quero atendente', 'A atendente me informou o nome do exame']) {
    await simulateMainFlow({ ...context, message }, prompts, model('atribuirAtendimentoExame', { resumo: 'Solicitação fictícia' }), clinic, undefined, wts);
  }
  assert.equal(transfers, 0);
  const failedWts = { ...wts, async transfer() { throw new Error('falha'); } };
  const human = await simulateMainFlow({ ...context, message: 'Me transfere' }, prompts, model('atribuirAtendimentoExame', { resumo: 'Solicitação fictícia' }), clinic, undefined, failedWts);
  assert.equal(human.status, 'simulated'); if (human.status === 'simulated') assert.match(human.response, /Não consegui encaminhar/);
  assert.equal(transfers, 0);
});
test('ferramenta de pré-agendamento não registra sem confirmação expressa', async () => {
  let posts = 0;
  const effects = { async registerPatient() { throw new Error('não chamar'); }, async bookConsultation() { throw new Error('não chamar'); }, async preScheduleExam() { posts++; return { statusCode: 201, body: {} }; } };
  const exams = { ...state, etapa: 'aguardando_confirmacao_exame', resumo_apresentado: true, paciente: { id: 5 }, preferencias: { data_preferencial: '2026-12-01' } };
  const result = await simulateMainFlow({ ...context, message: 'Gostaria de saber mais', exams }, prompts, model('registrar_pre_agendamento_exame', {}), clinic, effects);
  assert.equal(result.status, 'simulated'); assert.equal(posts, 0);
});
