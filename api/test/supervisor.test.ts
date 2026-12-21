import { test } from 'node:test';
import assert from 'node:assert/strict';
import { supervisedRoute, OpenAISupervisor, type Supervisor } from '../src/supervisor.js';
import { simulateMainFlow, type MainContext, type ModelAdapter } from '../src/main-agent.js';

const mock = (destino: 'consulta' | 'exames' | 'esclarecer', solicitou_troca = false): Supervisor => ({ async classify() { return { destino, solicitou_troca }; } });
const broken: Supervisor = { async classify() { throw new Error('indisponível'); } };
const active = { etapa: 'aguardando_confirmacao', modulo_rota_ocullare: 'consulta', resumo_apresentado: true, slot: { id: 123 } };
const base: MainContext = { channel: 'fixo', sessionId: 'sessao', contactId: 'contato', name: 'Teste', message: 'Quero agendar OCT', consultation: active, exams: {}, history: [], now: new Date('2026-11-24T12:00:00Z') };
const clinic = { async specialties() { throw new Error('não chamar'); }, async doctors() { throw new Error('não chamar'); } };
const prompts = { consulta: 'Consulta', exames: 'Exames' };

test('classifica exame sem palavra exame e consulta por nome', async () => {
  const exam = await supervisedRoute(mock('exames'), 'Quero fazer OCT', { etapa: 'inicio' }, {}, []);
  assert.equal(exam.decision.route, 'exames'); assert.equal(exam.decision.exams.iniciado_explicitamente, true);
  const consult = await supervisedRoute(mock('consulta'), 'Quero agendar com Dra Afra', { etapa: 'inicio' }, {}, []);
  assert.equal(consult.decision.route, 'consulta');
  const ambiguous = await supervisedRoute(mock('esclarecer'), 'preciso de ajuda', { etapa: 'inicio' }, {}, []);
  assert.match(ambiguous.reply!, /consulta, um exame/); assert.equal(ambiguous.decision.persistLock, false);
  const greeting = await supervisedRoute(broken, '#ocullare', { etapa: 'inicio' }, {}, []);
  assert.equal(greeting.decision.persistLock, false);
  assert.equal((await supervisedRoute(broken, '1', { etapa: 'inicio' }, {}, [])).decision.route, 'consulta');
  assert.equal((await supervisedRoute(broken, '2', { etapa: 'inicio' }, {}, [])).decision.route, 'exames');
});
test('confirmação de troca preserva consulta e não aciona confirmação de agendamento', async () => {
  let calls = 0; let received = '';
  const model: ModelAdapter = { async step(input) { calls++; received = input.transcript.at(-1)!.text; assert.ok(input.tools.some(t => t.name === 'consultar_exames_ex')); return { type: 'final', text: 'Vamos aos exames.' }; } };
  const first = await simulateMainFlow(base, prompts, model, clinic, undefined, undefined, undefined, mock('exames', true));
  assert.equal(first.status, 'simulated'); if (first.status !== 'simulated') return;
  assert.match(first.response, /trocar/); assert.equal(calls, 0);
  const second = await simulateMainFlow({ ...base, message: 'sim', consultation: first.consultation, exams: first.exams }, prompts, model, clinic, undefined, undefined, undefined, broken);
  assert.equal(second.status, 'simulated'); if (second.status !== 'simulated') return;
  assert.equal(second.route, 'exames'); assert.equal(second.consultation.etapa, active.etapa); assert.deepEqual(second.consultation.slot, active.slot);
  assert.equal(received, base.message); assert.equal(calls, 1); assert.equal(second.consultation.supervisor_troca_pendente, undefined);
});
test('recusa e resposta ambígua não executam especialista', async () => {
  const first = await supervisedRoute(mock('exames', true), 'quero exame', active, {}, []);
  const unclear = await supervisedRoute(broken, 'talvez', first.decision.consultation, first.decision.exams, []);
  assert.match(unclear.reply!, /Responda sim/); assert.ok(unclear.decision.consultation.supervisor_troca_pendente);
  const no = await supervisedRoute(broken, 'não', unclear.decision.consultation, unclear.decision.exams, []);
  assert.equal(no.decision.route, 'consulta'); assert.equal(no.decision.consultation.etapa, active.etapa); assert.equal(no.decision.consultation.supervisor_troca_pendente, undefined);
});
test('troca em ambos os sentidos restaura dados dos exames', async () => {
  const exam = { ativo: true, iniciado_explicitamente: true, etapa: 'aguardando_modalidade', exames: ['OCT'] };
  const first = await supervisedRoute(mock('consulta', true), 'quero consulta', { ...active, modulo_rota_ocullare: 'exames' }, exam, []);
  const switched = await supervisedRoute(broken, 'sim', first.decision.consultation, first.decision.exams, []);
  assert.equal(switched.decision.route, 'consulta'); assert.equal(switched.decision.exams.ativo, false);
  const back = await supervisedRoute(mock('exames', true), 'quero voltar aos exames', switched.decision.consultation, switched.decision.exams, []);
  const resumed = await supervisedRoute(broken, 'sim', back.decision.consultation, back.decision.exams, []);
  assert.equal(resumed.decision.route, 'exames'); assert.equal(resumed.decision.exams.etapa, exam.etapa); assert.deepEqual(resumed.decision.exams.exames, ['OCT']);
});
test('respostas curtas permanecem no contexto e indisponibilidade usa fallback seguro', async () => {
  for (const s of ['sim', '2', '30/11 às 07:45', '529.982.247-25']) {
    const result = await supervisedRoute(broken, s, active, {}, []); assert.equal(result.decision.route, 'consulta'); assert.equal(result.decision.reason, 'supervisor_resposta_contextual');
  }
  assert.equal((await supervisedRoute(broken, 'quero agendar exame', {}, {}, [])).decision.route, 'exames');
  assert.ok((await supervisedRoute(broken, 'quero OCT', {}, {}, [])).reply);
  assert.match((await supervisedRoute(broken, 'quero exame', active, {}, [])).reply!, /trocar/);
});
test('urgência tem prioridade mesmo durante troca pendente', async () => {
  const initial = await supervisedRoute(mock('consulta', true), 'quero consulta', { modulo_rota_ocullare: 'exames' }, { ativo: true, iniciado_explicitamente: true, etapa: 'inicio_exames' }, []);
  const urgent = await supervisedRoute(broken, 'Perdi a visão de repente, urgente!', initial.decision.consultation, initial.decision.exams, []);
  assert.equal(urgent.decision.route, 'consulta'); assert.equal(urgent.reply, undefined); assert.equal(urgent.decision.consultation.supervisor_troca_pendente, undefined); assert.equal(urgent.decision.exams.suspenso_por_troca_de_modulo, true);
});
test('exposição ocular a partículas com sintomas interrompe exames mesmo sem classificador', async () => {
  const exam = { ativo: true, iniciado_explicitamente: true, etapa: 'aguardando_exame', exames: ['OCT'] };
  const pending = await supervisedRoute(mock('consulta', true), 'quero consulta', { modulo_rota_ocullare: 'exames' }, exam, []);
  for (const message of ['Entrou poeira de MDF no meu olho e está muito inchado', 'Caiu serragem no olho.\nEstou com dor', 'Partículas no olho, não consigo abrir']) {
    const result = await supervisedRoute(broken, message, pending.decision.consultation, pending.decision.exams, []);
    assert.equal(result.decision.reason, 'supervisor_urgencia');
    assert.equal(result.decision.route, 'consulta');
    assert.equal(result.reply, undefined);
    assert.equal(result.decision.consultation.supervisor_troca_pendente, undefined);
    assert.equal(result.decision.exams.suspenso_por_troca_de_modulo, true);
    assert.deepEqual(result.decision.exams.exames, ['OCT']);
  }
  const routine = await supervisedRoute(mock('exames'), 'Quero fazer OCT. Trabalho com MDF.', { modulo_rota_ocullare: 'exames' }, exam, []);
  assert.equal(routine.decision.route, 'exames');
});
test('transferência de urgência informa o resultado real e encerra as ações automáticas', async () => {
  const context = { ...base, messageId: 'msg', message: 'Entrou poeira de MDF no meu olho e está inchado',
    consultation: { modulo_rota_ocullare: 'exames' }, exams: { ativo: true, iniciado_explicitamente: true, etapa: 'aguardando_exame' } };
  for (const fail of [false, true]) {
    let transfers = 0, calls = 0;
    const wts = { async createSummaryCard() { throw new Error('não chamar'); }, async transfer(_id: string, _summary: string, kind: string) {
      assert.equal(kind, 'urgencia'); transfers++; if (fail) throw new Error('falha');
    } };
    const model: ModelAdapter = { async step(input) {
      calls++;
      if (calls === 1) return { type: 'tool', name: 'atribuirUrgencia', arguments: { resumo: 'Contato ocular com poeira de MDF e inchaço.' }, callId: 'urgente' };
      assert.deepEqual(input.tools, []);
      assert.match(input.transcript.at(-1)!.text, /Encaminhamento confirmado/);
      return { type: 'final', text: 'Encaminhei seu atendimento para nossa equipe de urgência.' };
    } };
    const result = await simulateMainFlow(context, prompts, model, clinic, undefined, wts, undefined, broken);
    assert.equal(result.status, 'simulated');
    if (result.status !== 'simulated') continue;
    assert.equal(result.route, 'consulta');
    assert.equal(transfers, 1);
    assert.equal(calls, fail ? 1 : 2);
    assert.match(result.response, fail ? /Não consegui confirmar/ : /Encaminhei/);
    if (fail) assert.match(result.response, /avaliação médica presencial de urgência/);
    else {
      assert.equal(result.consultation.transferencia_urgencia_concluida, true);
      const next = await simulateMainFlow({ ...context, message: 'ok', consultation: result.consultation, exams: result.exams }, prompts, model, clinic, undefined, wts, undefined, broken);
      assert.equal(next.status, 'simulated');
      if (next.status === 'simulated') assert.match(next.response, /já foi encaminhado/);
      assert.equal(transfers, 1);
      assert.equal(calls, 2);
    }
  }
});
test('urgência ignora a seleção de horário pendente e chega ao agente de consultas', async () => {
  let calls = 0;
  const model: ModelAdapter = { async step() { calls++; return { type: 'final', text: 'Vou direcionar sua urgência.' }; } };
  const result = await simulateMainFlow({ ...base, message: 'Perdi a visão, urgente!', consultation: { etapa: 'aguardando_slot', modulo_rota_ocullare: 'consulta' } }, prompts, model, clinic, undefined, undefined, undefined, broken);
  assert.equal(result.status, 'simulated'); assert.equal(calls, 1);
});
test('confirmação de troca para consulta não oferece ferramentas de escrita nem transfere automaticamente', async () => {
  const c = { etapa: 'pronto_transferir_humano', medico_transferencia_humana: true, modulo_rota_ocullare: 'exames' };
  const first = await supervisedRoute(mock('consulta', true), 'quero consulta', c, { ativo: true, iniciado_explicitamente: true, etapa: 'inicio_exames' }, []);
  const model: ModelAdapter = { async step(input) { assert.ok(!input.tools.some(t => ['cadastrar_paciente', 'agendar_consulta', 'atribuirAtendimento'].includes(t.name))); return { type: 'final', text: 'Vamos à consulta.' }; } };
  const result = await simulateMainFlow({ ...base, message: 'sim', consultation: first.decision.consultation, exams: first.decision.exams }, prompts, model, clinic, {} as never, {} as never, undefined, broken);
  assert.equal(result.status, 'simulated');
});
test('requisição do supervisor força função estruturada e valida retorno', async () => {
  let body: any;
  const fake: typeof fetch = async (_url, init) => { body = JSON.parse(String(init!.body)); return new Response(JSON.stringify({ status: 'completed', output: [{ type: 'function_call', name: 'classificar', call_id: 'id', arguments: JSON.stringify({ destino: 'exames', solicitou_troca: false }) }] }), { status: 200 }); };
  const result = await new OpenAISupervisor('key', fake).classify({ message: 'OCT', current: null, history: [] });
  assert.equal(result.destino, 'exames'); assert.equal(body.model, 'gpt-6-luna'); assert.deepEqual(body.tool_choice, { type: 'function', name: 'classificar' }); assert.equal(body.store, false);
});
