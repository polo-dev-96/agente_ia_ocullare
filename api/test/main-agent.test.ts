import { test } from 'node:test';
import assert from 'node:assert/strict';
import { simulateMainFlow, type MainContext, type ModelAdapter } from '../src/main-agent.js';
import { loadSystemPrompt, renderSystemPrompt } from '../src/prompts.js';
import { simulateIncomingTurn } from '../src/main-flow.js';
import { disabledMedia, localMessageSource } from '../src/shadow-pipeline.js';

const context: MainContext = { channel: 'fixo', sessionId: 'sessao-ficticia', contactId: 'contato-ficticio', name: 'Pessoa Fictícia',
  message: 'Quero consulta', consultation: { etapa: 'inicio' }, exams: {}, history: [], now: new Date('2026-11-23T14:00:00Z') };
const api = { async specialties() { return { statusCode: 200, body: [{ id: 1, nome: 'Retina' }] }; }, async doctors() { return { statusCode: 200, body: [] }; } };
const prompts = { consulta: await loadSystemPrompt('consulta'), exames: await loadSystemPrompt('exames') };

test('prompts originais são carregados e os campos conhecidos são renderizados', () => {
  const text = renderSystemPrompt(prompts.consulta, 'consulta', { name: 'Pessoa Fictícia', state: { etapa: 'inicio' }, now: context.now });
  assert.match(text, /Pessoa Fictícia/); assert.match(text, /Bom dia/); assert.match(text, /"etapa":"inicio"/);
  assert.doesNotMatch(text, /\{\{ \$json\.estado_operacional \}\}/);
});
test('comunicado de recesso vale para os dois agentes e expira à meia-noite de Manaus', () => {
  for (const module of ['consulta', 'exames'] as const) {
    const render = (date: string) => renderSystemPrompt(prompts[module], module, { name: 'Pessoa Fictícia', state: {}, now: new Date(date) });
    assert.doesNotMatch(render('2026-12-22T03:59:59Z'), /COMUNICADO TEMPORÁRIO DE RECESSO/);
    assert.match(render('2026-12-24T03:59:59Z'), /expediente até 23\/12.*segunda-feira, 28\/12/);
    assert.match(render('2026-12-24T04:00:00Z'), /em recesso de Natal.*segunda-feira, 28\/12/);
    assert.match(render('2026-12-28T03:59:59Z'), /em recesso de Natal/);
    assert.doesNotMatch(render('2026-12-28T04:00:00Z'), /COMUNICADO TEMPORÁRIO DE RECESSO|aviso_recesso_humano/);
  }
  const menuBefore = renderSystemPrompt(prompts.consulta, 'consulta', { name: 'Pessoa Fictícia', state: {}, now: new Date('2026-12-23T14:00:00Z') });
  assert.match(menuBefore, /Seja bem-vindo\(a\) à Ocullare Oftalmologia\. 👁️\s+📢 \*Comunicado de recesso\*\s+Nossa equipe.*expediente até 23\/12.*segunda-feira, 28\/12[\s\S]*?O atendimento virtual continua disponível\. 😊\s+Como posso te ajudar hoje\?/);
  const menuDuring = renderSystemPrompt(prompts.consulta, 'consulta', { name: 'Pessoa Fictícia', state: {}, now: new Date('2026-12-25T14:00:00Z') });
  assert.match(menuDuring, /Seja bem-vindo\(a\) à Ocullare Oftalmologia\. 👁️\s+📢 \*Comunicado de recesso\*\s+Nossa equipe.*em recesso de Natal/);
  const menuAfter = renderSystemPrompt(prompts.consulta, 'consulta', { name: 'Pessoa Fictícia', state: {}, now: new Date('2026-12-28T14:00:00Z') });
  assert.match(menuAfter, /Seja bem-vindo\(a\) à Ocullare Oftalmologia\. 👁️\s+Como posso te ajudar hoje\?/);
  assert.doesNotMatch(menuAfter, /📢 \*Comunicado de recesso\*|aviso_recesso_menu/);
});
test('fluxo principal simulado chama a ferramenta de especialidades e retorna resposta', async () => {
  let step = 0;
  const model: ModelAdapter = { async step(input) {
    if (step++ === 0) { assert.deepEqual(input.tools.map(t => t.name), ['consultar_especialidades', 'consultar_medicos', 'definir_modalidade', 'consultar_convenios', 'consultar_agenda_disponivel', 'selecionar_slot', 'definir_status_paciente', 'consultar_paciente_cpf', 'preparar_resumo', 'verificar_convenio', 'consultar_especialidades_medico']); return { type: 'tool', name: 'consultar_especialidades', arguments: { selecao: 'LISTAR' }, callId: 'call-ficticia' }; }
    assert.match(input.transcript.at(-1)!.text, /lista_especialidades/);
    return { type: 'final', text: 'Temos Retina.' };
  } };
  const result = await simulateMainFlow(context, prompts, model, api);
  assert.equal(result.status, 'simulated');
  if (result.status === 'simulated') { assert.equal(result.route, 'consulta'); assert.equal(result.consultation.etapa, 'aguardando_especialidade'); }
});
test('exames não recebem ferramenta de consulta e chamadas indevidas são bloqueadas', async () => {
  const model: ModelAdapter = { async step(input) { assert.deepEqual(input.tools.map(t => t.name), ['consultar_exames_ex', 'selecionar_exames_ex', 'definir_modalidade_exame', 'selecionar_convenio_exame', 'preparar_resumo_exame_minimo', 'validar_cadastrar_paciente_exame', 'definir_pedido_medico_exame', 'definir_data_preferencial_exame']); return { type: 'tool', name: 'consultar_especialidades', arguments: { selecao: 'LISTAR' }, callId: 'call-ficticia' }; } };
  const result = await simulateMainFlow({ ...context, message: 'Preciso agendar exame fictício' }, prompts, model, api);
  assert.deepEqual(result, { status: 'blocked', reason: 'tool_not_available' });
});
test('fluxo de exames consulta e seleciona preservando os dados de consulta', async () => {
  let step = 0;
  const model: ModelAdapter = { async step(input) {
    if (step++ === 0) return { type: 'tool', name: 'consultar_exames_ex', arguments: { consulta: 'LISTAR', pagina: 1 }, callId: 'c1' };
    if (step === 2) { assert.match(input.transcript.at(-1)!.text, /lista_exames/); return { type: 'tool', name: 'selecionar_exames_ex', arguments: { selecao: '1' }, callId: 'c2' }; }
    return { type: 'final', text: 'Exame selecionado.' };
  } };
  const clinic = { ...api, async exams() { return { statusCode: 200, body: [{ id: 1, nome: 'Exame fictício', procedimento: null }] }; } };
  const result = await simulateMainFlow({ ...context, message: 'Preciso agendar exame fictício' }, prompts, model, clinic);
  assert.equal(result.status, 'simulated');
  if (result.status === 'simulated') { assert.equal(result.exams.etapa, 'aguardando_modalidade_exame'); assert.deepEqual(result.consultation, { ...context.consultation, modulo_rota_ocullare: 'exames' }); }
});
test('erro do modelo e argumentos indevidos não geram saída', async () => {
  assert.deepEqual(await simulateMainFlow(context, prompts, { async step() { throw new Error('falha'); } }, api), { status: 'blocked', reason: 'model_unavailable' });
  assert.deepEqual(await simulateMainFlow(context, prompts, { async step() { return { type: 'tool', name: 'consultar_especialidades', arguments: { selecao: 'LISTAR', sessionId: 'outra' }, callId: 'call-ficticia' }; } }, api), { status: 'blocked', reason: 'invalid_tool_input' });
});
test('agendamento só executa o efeito depois de confirmação explícita e estado válido', async () => {
  const state = { etapa: 'aguardando_confirmacao', resumo_apresentado: true, especialidade: { id: 1 }, medico: { id: 2 }, modalidade: 'particular', modalidade_confirmada_paciente: 'particular',
    paciente: { id: 3, telefone: '92999999999' }, slot: { id: 4, medico: { id: 2 }, especialidade_agendamento: { id: 1 }, especialidades_permitidas: [{ id: 1 }] } };
  let calls = 0;
  const effects = { async registerPatient() { throw new Error('não esperado'); }, async bookConsultation() { calls++; return { statusCode: 201, body: { consulta: { id: 5 } } }; } };
  const model = (): ModelAdapter => { let step = 0; return { async step(input) {
    if (step++ === 0) return { type: 'tool', name: 'agendar_consulta', arguments: {}, callId: 'agendar-ficticio' };
    return { type: 'final', text: input.transcript.at(-1)!.text };
  } }; };
  const rejected = await simulateMainFlow({ ...context, message: 'Tenho dúvida sobre o resumo', consultation: state }, prompts, model(), api, effects);
  assert.equal(rejected.status, 'simulated'); assert.equal(calls, 0);
  const accepted = await simulateMainFlow({ ...context, message: 'Sim, confirmo', consultation: state }, prompts, model(), api, effects);
  assert.equal(accepted.status, 'simulated'); assert.equal(calls, 1);
  if (accepted.status === 'simulated') assert.equal(accepted.consultation.etapa, 'concluido');
});
test('agenda especial cria card antes de autorizar transferência humana', async () => {
  const state = { etapa: 'pronto_resumo_transferencia_humana', medico_transferencia_humana: true, especialidade: { id: 1, nome: 'Retina' },
    medico: { id: 2, nome: 'Médica Fictícia' }, modalidade: 'particular', modalidade_confirmada_paciente: 'particular', paciente: { id: 3, nome: 'Pessoa Fictícia', cpf: '52998224725', telefone: '92999999999' } };
  const order: string[] = []; let step = 0;
  const model: ModelAdapter = { async step() {
    if (step++ === 0) return { type: 'tool', name: 'preparar_resumo', arguments: {}, callId: 'c1' };
    if (step === 2) return { type: 'tool', name: 'atribuirAtendimento', arguments: { resumo: 'Resumo fictício' }, callId: 'c2' };
    return { type: 'final', text: 'Encaminhado.' };
  } };
  const wts = { async createSummaryCard() { order.push('card'); return { statusCode: 201, body: {} }; }, async transfer() { order.push('transfer'); } };
  const result = await simulateMainFlow({ ...context, now: new Date('2026-12-25T14:00:00Z'), messageId: 'mensagem-ficticia', message: 'Quero consulta', consultation: state }, prompts, model, api, undefined, wts);
  assert.equal(result.status, 'simulated'); assert.deepEqual(order, ['card', 'transfer']);
  if (result.status === 'simulated') assert.match(result.response, /em recesso de Natal.*segunda-feira, 28\/12/);
});
test('falha da transferência de urgência informa a falha e orienta avaliação', async () => {
  const model: ModelAdapter = { async step() { return { type: 'tool', name: 'atribuirUrgencia', arguments: { resumo: 'Resumo fictício' }, callId: 'c1' }; } };
  const wts = { async createSummaryCard() { return { statusCode: 201, body: {} }; }, async transfer() { throw new Error('falha'); } };
  const result = await simulateMainFlow({ ...context, messageId: 'mensagem-ficticia' }, prompts, model, api, undefined, wts);
  assert.equal(result.status, 'simulated');
  if (result.status === 'simulated') {
    assert.match(result.response, /Não consegui confirmar o encaminhamento/);
    assert.match(result.response, /avaliação médica presencial de urgência sem demora/);
  }
});
test('consulta percorre cadastro, resumo com card e agendamento confirmado usando efeitos simulados', async () => {
  const state = { etapa: 'aguardando_dados_cadastro', paciente_status: 'nao', cpf: '52998224725', modalidade: 'particular', modalidade_confirmada_paciente: 'particular',
    especialidade: { id: 1, nome: 'Retina' }, medico: { id: 2, nome: 'Médica Fictícia' },
    slot: { id: 4, data: '2026-12-01', hora: '10:00', medico: { id: 2, nome: 'Médica Fictícia' }, especialidade_agendamento: { id: 1, nome: 'Retina' }, especialidades_permitidas: [{ id: 1 }] } };
  const calls: string[] = [];
  const effects = { async registerPatient() { calls.push('cadastro'); return { statusCode: 201, body: { id: 3 } }; }, async bookConsultation() { calls.push('agendamento'); return { statusCode: 201, body: { consulta: { id: 9 } } }; } };
  const wts = { async createSummaryCard() { calls.push('card'); return { statusCode: 201, body: {} }; }, async transfer() { calls.push('transferência'); } };
  const modelFor = (name: string, args: unknown): ModelAdapter => { let step = 0; return { async step() { return step++ === 0 ? { type: 'tool', name, arguments: args, callId: 'chamada-ficticia' } : { type: 'final', text: 'Resposta fictícia.' }; } }; };
  const first = await simulateMainFlow({ ...context, messageId: 'm1', message: 'Dados fictícios', consultation: state }, prompts,
    modelFor('cadastrar_paciente', { nome: 'Pessoa Fictícia', cpf: '52998224725', data_nascimento: '01/02/2000', telefone: '92999999999' }), api, effects, wts);
  assert.equal(first.status, 'simulated'); if (first.status !== 'simulated') return;
  const second = await simulateMainFlow({ ...context, messageId: 'm2', message: 'Pode apresentar o resumo', consultation: first.consultation }, prompts, modelFor('preparar_resumo', {}), api, effects, wts);
  assert.equal(second.status, 'simulated'); if (second.status !== 'simulated') return;
  assert.match(second.response, /Resumo do agendamento:\n\n👤 Paciente: Pessoa Fictícia/);
  assert.match(second.response, /🪪 CPF: XXX\.XXX\.XXX-25/);
  assert.match(second.response, /💳 Atendimento: Particular\n💰 Valor: R\$ 450,00/);
  const third = await simulateMainFlow({ ...context, messageId: 'm3', message: 'Sim, confirmo', consultation: second.consultation }, prompts, modelFor('agendar_consulta', {}), api, effects, wts);
  assert.equal(third.status, 'simulated'); if (third.status === 'simulated') assert.equal(third.consultation.etapa, 'concluido');
  assert.deepEqual(calls, ['cadastro', 'card', 'agendamento']);
});
test('não confirma agendamento quando o modelo responde sem executar a ferramenta', async () => {
  const model: ModelAdapter = { async step() { return { type: 'final', text: 'Consulta agendada.' }; } };
  const result = await simulateMainFlow({ ...context, message: 'Sim', consultation: { etapa: 'aguardando_confirmacao', resumo_apresentado: true, modalidade: 'particular', modalidade_confirmada_paciente: 'particular' } }, prompts, model, api);
  assert.deepEqual(result, { status: 'blocked', reason: 'booking_not_evaluated' });
});
test('resumo especial executa transferência mesmo quando o modelo não chama a ferramenta seguinte', async () => {
  const state = { etapa: 'pronto_resumo_transferencia_humana', medico_transferencia_humana: true, especialidade: { id: 1, nome: 'Retina' },
    medico: { id: 2, nome: 'Médica Fictícia' }, modalidade: 'particular', modalidade_confirmada_paciente: 'particular', paciente: { id: 3, nome: 'Pessoa Fictícia', cpf: '52998224725', telefone: '92999999999' } };
  let step = 0;
  const model: ModelAdapter = { async step() { return step++ === 0 ? { type: 'tool', name: 'preparar_resumo', arguments: {}, callId: 'c1' } : { type: 'final', text: 'Transferido.' }; } };
  let transfers = 0; let cards = 0;
  const wts = { async createSummaryCard() { cards++; return { statusCode: 201, body: {} }; }, async transfer(_session: string, summary: string, kind: string) { transfers++; assert.equal(kind, 'agenda_especial'); assert.match(summary, /TRANSFERÊNCIA HUMANA/); } };
  const result = await simulateMainFlow({ ...context, messageId: 'm-ficticia', consultation: state }, prompts, model, api, undefined, wts);
  assert.equal(result.status, 'simulated'); assert.equal(transfers, 1);
  if (result.status === 'simulated') {
    assert.equal(result.consultation.transferencia_humana_concluida, true);
    const repeatedModel: ModelAdapter = { async step() { return { type: 'tool', name: 'preparar_resumo', arguments: {}, callId: 'c2' }; } };
    const repeated = await simulateMainFlow({ ...context, messageId: 'outra-mensagem', consultation: result.consultation }, prompts, repeatedModel, api, undefined, wts);
    assert.equal(repeated.status, 'simulated'); assert.equal(transfers, 1); assert.equal(cards, 1);
  }
});
test('falha da transferência especial após card não envia confirmação falsa', async () => {
  const state = { etapa: 'pronto_resumo_transferencia_humana', medico_transferencia_humana: true, especialidade: { id: 1, nome: 'Retina' },
    medico: { id: 2, nome: 'Médica Fictícia' }, modalidade: 'particular', modalidade_confirmada_paciente: 'particular', paciente: { id: 3, nome: 'Pessoa Fictícia', cpf: '52998224725', telefone: '92999999999' } };
  const model: ModelAdapter = { async step() { return { type: 'tool', name: 'preparar_resumo', arguments: {}, callId: 'c1' }; } };
  const wts = { async createSummaryCard() { return { statusCode: 201, body: {} }; }, async transfer() { throw new Error('falha'); } };
  assert.deepEqual(await simulateMainFlow({ ...context, messageId: 'm-ficticia', consultation: state }, prompts, model, api, undefined, wts), { status: 'blocked', reason: 'human_transfer_not_confirmed' });
});
test('recebe o webhook e executa o caminho simulado de consulta nos dois canais', async () => {
  for (const channel of ['fixo', 'movel'] as const) {
    let step = 0;
    const model: ModelAdapter = { async step(input) {
      if (step++ === 0) {
        assert.equal(input.transcript.at(-1)?.text, 'Quero consulta');
        return { type: 'tool', name: 'consultar_especialidades', arguments: { selecao: 'LISTAR' }, callId: 'call-ficticia' };
      }
      return { type: 'final', text: 'Temos Retina.' };
    } };
    const result = await simulateIncomingTurn({ channel, sessionId: 's1', payloads: [{ sessionId: 's1', contact: { id: 'p1', name: 'Pessoa Fictícia' },
      lastMessage: { id: 'm1', type: 'TEXT', text: 'Quero consulta', createdAt: '2026-11-23T12:00:00Z' } }],
      state: { contactId: null, consultation: { etapa: 'inicio' }, exams: {} }, marker: null, processedIds: new Set(), history: [], now: context.now },
      { source: localMessageSource, media: disabledMedia, prompts, model, clinic: api });
    assert.equal(result.status, 'simulated');
    if (result.status === 'simulated') { assert.equal(result.response, 'Temos Retina.'); assert.equal(result.consultation.etapa, 'aguardando_especialidade'); }
  }
});
