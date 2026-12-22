import { test } from 'node:test';
import assert from 'node:assert/strict';
import { interpretarEscolhaHorario } from '../src/escolha-horario.js';
import { simulateMainFlow, type MainContext, type ModelAdapter } from '../src/main-agent.js';

const base = { etapa: 'aguardando_slot', modulo_rota_ocullare: 'consulta', modalidade: 'particular', modalidade_confirmada_paciente: 'particular', especialidade: { id: 1, nome: 'Geral' }, medico: { id: 2, nome: 'Médico fictício' }, slots: [
  { opcao: 3, slot_id: 12, data: '2026-11-30', hora: '07:45', medico: { id: 2, nome: 'Médico fictício' }, especialidades_permitidas: [{ id: 1, nome: 'Geral' }] },
  { opcao: 4, slot_id: 13, data: '2026-12-01', hora: '07:45', medico: { id: 2 }, especialidades_permitidas: [{ id: 1 }] }
] };
const model: ModelAdapter = { async step() { throw new Error('modelo não deve decidir transição determinística'); } };
const prompts = { consulta: 'fictício', exames: 'fictício' };
const context: MainContext = { channel: 'fixo', sessionId: 'sessao', contactId: 'contato', messageId: 'mensagem', name: 'Pessoa', message: '', consultation: base, exams: {}, history: [], now: new Date('2026-11-24T15:00:00Z') };
const cpf = '52998224725';
const clinic = { async specialties() { return { statusCode: 200, body: [] }; }, async doctors() { return { statusCode: 200, body: [] }; },
  async patientByCpf(input: string) { assert.equal(input, cpf); return { statusCode: 200, body: [{ id: 9, nome: 'Paciente fictício', cpf, telefone: '92999999999' }] }; } };

test('a escolha natural exige data quando o mesmo horário aparece em mais de um dia', () => {
  assert.deepEqual(interpretarEscolhaHorario(base, '07:45 pode ser'), { kind: 'ambiguous', hour: '07:45' });
  assert.deepEqual(interpretarEscolhaHorario({ ...base, hora_pendente_escolha: '07:45' }, '30/11'), { kind: 'chosen', option: '3' });
  assert.deepEqual(interpretarEscolhaHorario(base, '30/11 às 07:45'), { kind: 'chosen', option: '3' });
  assert.deepEqual(interpretarEscolhaHorario(base, 'não posso às 07:45'), { kind: 'unrecognized' });
});

test('data, status e CPF chamam subfluxos reais em ordem e exibem resumo somente após o card', async () => {
  const first = await simulateMainFlow({ ...context, message: '07:45 pode ser' }, prompts, model, clinic);
  assert.equal(first.status, 'simulated'); if (first.status !== 'simulated') return;
  assert.match(first.response, /mais de uma data/); assert.equal(first.consultation.etapa, 'aguardando_slot');
  const selected = await simulateMainFlow({ ...context, message: '30/11', consultation: first.consultation }, prompts, model, clinic);
  assert.equal(selected.status, 'simulated'); if (selected.status !== 'simulated') return;
  assert.equal((selected.consultation.slot as { id: number }).id, 12); assert.equal(selected.consultation.etapa, 'aguardando_status_paciente');
  assert.doesNotMatch(selected.response, /agendamento confirmado/i);
  const status = await simulateMainFlow({ ...context, message: 'sim', consultation: selected.consultation }, prompts, model, clinic);
  assert.equal(status.status, 'simulated'); if (status.status !== 'simulated') return;
  assert.equal(status.consultation.paciente_status, 'sim'); assert.equal(status.consultation.etapa, 'aguardando_cpf');
  let cards = 0;
  const effects = { async createSummaryCard() { cards++; return { statusCode: 201, body: {} }; }, async transfer() {} };
  const found = await simulateMainFlow({ ...context, message: '529.982.247-25', consultation: status.consultation }, prompts, model, clinic, undefined, effects);
  assert.equal(found.status, 'simulated'); if (found.status !== 'simulated') return;
  assert.equal(cards, 1); assert.equal(found.consultation.etapa, 'aguardando_confirmacao'); assert.match(found.response, /^Resumo do agendamento:/);
  assert.match(found.response, /📅 Data: 30\/11\/2026\n🕐 Horário: 07:45/);
  assert.match(found.response, /🪪 CPF: XXX\.XXX\.XXX-25/);
  assert.match(found.response, /💰 Valor: R\$ 450,00/);
  assert.match(found.response, /📞 Telefone: 92 99999-9999/);
  assert.doesNotMatch(found.response, /529/);
});

test('CPF prematuro ou API indisponível não é tratado como cadastro inexistente', async () => {
  let calls = 0;
  const offline = { ...clinic, async patientByCpf() { calls++; return { statusCode: 503, body: null }; } };
  const early = await simulateMainFlow({ ...context, message: cpf }, prompts, model, offline);
  assert.equal(early.status, 'simulated'); if (early.status === 'simulated') assert.match(early.response, /horário/); assert.equal(calls, 0);
  const invalid = await simulateMainFlow({ ...context, message: cpf, consultation: { ...base, etapa: 'aguardando_cpf', slot: { id: 12 }, paciente_status: 'sim' } }, prompts, model, offline);
  assert.equal(invalid.status, 'simulated'); if (invalid.status === 'simulated') { assert.match(invalid.response, /Não consegui consultar/); assert.doesNotMatch(invalid.response, /não encontrei cadastro/i); }
  assert.equal(calls, 1);
});
