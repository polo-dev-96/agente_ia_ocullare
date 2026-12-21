import type { ApiResult, ConsultationState, SpecialtyResult } from './consultar-especialidades.js';
import { VALOR_CONSULTA_PARTICULAR } from './consulta-valor.js';
const obj = (v: unknown): Record<string, unknown> | null => v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null;
export interface BookingPreparation {
  state: ConsultationState; slot_id: number; paciente_id: number; especialidade_id: number; convenio_id: number | null; telefone: string;
  valor: string; procedimento_id: null; observacao: string; idempotency_key: string; validacao_ok: boolean; erros: string[];
}

/** Migração dos gates 1sCexzfEOdInqdbD. Nenhum POST é feito nesta função. */
export function prepararAgendamento(input: ConsultationState, sessionId: string, explicitConfirmation: boolean): BookingPreparation {
  const state = structuredClone(input); state.versao = 6.2; const errors: string[] = [];
  const slot = obj(state.slot); const patient = obj(state.paciente); const specialty = obj(state.especialidade); const doctor = obj(state.medico);
  if (state.etapa !== 'aguardando_confirmacao') errors.push('o atendimento não está aguardando confirmação do resumo');
  if (state.resumo_apresentado !== true) errors.push('o resumo final não foi registrado');
  if (!slot?.id) errors.push('slot ausente');
  if (!patient?.id) errors.push('paciente ausente');
  if (!['particular', 'convenio'].includes(String(state.modalidade))) errors.push('modalidade ausente');
  if (state.modalidade === 'convenio' && !obj(state.convenio)?.id) errors.push('convênio ausente');
  const specialtyId = Number(obj(slot?.especialidade_agendamento)?.id ?? 0); const stateSpecialtyId = Number(specialty?.id ?? 0);
  const doctorId = Number(doctor?.id ?? 0); const slotDoctorId = Number(obj(slot?.medico)?.id ?? 0);
  const allowed = Array.isArray(slot?.especialidades_permitidas) ? slot.especialidades_permitidas : [];
  if (!specialtyId) errors.push('especialidade_id do agendamento ausente');
  if (specialtyId !== stateSpecialtyId) errors.push('especialidade_id divergente da especialidade selecionada');
  if (!allowed.some(e => Number(obj(e)?.id) === specialtyId)) errors.push('especialidade_id não permitida para o slot');
  if (!slotDoctorId || slotDoctorId !== doctorId) errors.push('médico do slot divergente do médico selecionado');
  let phone = String(patient?.telefone ?? '').replace(/\D/g, '');
  if (phone.startsWith('55') && (phone.length === 12 || phone.length === 13)) phone = phone.slice(2);
  if (![10, 11].includes(phone.length)) errors.push('telefone inválido');
  // Controle adicional determinístico: a confirmação atual não pode ser inferida apenas pelo modelo.
  if (!explicitConfirmation) errors.push('confirmação explícita ausente');
  const sid = String(sessionId ?? '').replace(/[^A-Za-z0-9_-]/g, '').slice(-45) || 'sessao';
  const slotId = Number(slot?.id ?? 0), patientId = Number(patient?.id ?? 0);
  const insuranceId = state.modalidade === 'convenio' ? Number(obj(state.convenio)?.id ?? 0) : null;
  const key = `${sid}-slot-${slotId}-pac-${patientId}-esp-${specialtyId}-conv-${insuranceId === null ? 'null' : insuranceId}-v62`.slice(0, 120);
  // O contrato original da API envia 400.00 como valor técnico para convênios.
  return { state, slot_id: slotId, paciente_id: patientId, especialidade_id: specialtyId, convenio_id: insuranceId,
    telefone: phone, valor: state.modalidade === 'particular' ? VALOR_CONSULTA_PARTICULAR.toFixed(2) : '400.00', procedimento_id: null, observacao: 'Agendamento realizado pelo assistente virtual',
    idempotency_key: key, validacao_ok: errors.length === 0, erros: errors };
}

/** Interpreta exclusivamente uma resposta recebida; não repete tentativas. */
export function processarAgendamento(prepared: BookingPreparation, api: ApiResult): SpecialtyResult {
  const state = structuredClone(prepared.state); const body = obj(api.body); const status = api.statusCode;
  if (!prepared.validacao_ok) return { state, response: { sucesso: false, status: 'bloqueado_por_estado', mensagem: 'O agendamento foi bloqueado porque o estado do atendimento não está pronto.', erros: prepared.erros } };
  if (status >= 200 && status < 300 && body?.consulta) {
    Object.assign(state, { etapa: 'concluido', resumo_apresentado: false, agendamento: { confirmado: true, idempotente: body.idempotente === true, especialidade_id: prepared.especialidade_id, consulta: body.consulta } });
    return { state, response: { sucesso: true, status: 'agendamento_confirmado', idempotente: body.idempotente === true, especialidade_id: prepared.especialidade_id, consulta: body.consulta } };
  }
  if (status === 400 && body?.especialidade_id) {
    Object.assign(state, { slot: null, slots: [], resumo_apresentado: false, etapa: 'pronto_consultar_agenda' });
    return { state, response: { sucesso: false, status: 'especialidade_invalida_no_slot', status_code: 400, acao_recomendada: 'reconsultar_agenda', mensagem: 'A especialidade selecionada não é válida para este horário.', detalhes: body.especialidade_id } };
  }
  if (status === 409 && body?.code === 'slot_indisponivel') {
    Object.assign(state, { slot: null, slots: [], resumo_apresentado: false, etapa: 'pronto_consultar_agenda' });
    return { state, response: { sucesso: false, status: 'slot_indisponivel', acao_recomendada: 'reconsultar_agenda', mensagem: 'O horário selecionado não está mais disponível.' } };
  }
  if (status === 409 && body?.code === 'agendamento_em_processamento') return { state, response: { sucesso: false, status: 'agendamento_em_processamento', status_code: 409,
    acao_recomendada: 'aguardar_ou_repetir_mesma_tentativa', mensagem: 'O agendamento ainda está sendo processado.' } };
  if (status === 409 && body?.code === 'idempotency_key_reutilizada') {
    Object.assign(state, { resumo_apresentado: false, etapa: 'erro_agendamento' });
    return { state, response: { sucesso: false, status: 'erro_idempotencia', status_code: 409, acao_recomendada: 'atendimento_humano', mensagem: 'A tentativa entrou em conflito de idempotência.' } };
  }
  Object.assign(state, { resumo_apresentado: false, etapa: 'erro_agendamento' });
  return { state, response: { sucesso: false, status: 'erro_agendamento', status_code: status || null, code: body?.code ?? null,
    mensagem: body?.message ?? 'A API não confirmou o agendamento.', detalhes: api.body } };
}
