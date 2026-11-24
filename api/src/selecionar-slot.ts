import type { ConsultationState, SpecialtyResult } from './consultar-especialidades.js';
const obj = (v: unknown): Record<string, unknown> | null => v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null;

/** Migração XPAQOvPqi0UwvuHr; não reserva nem agenda o horário. */
export function selecionarSlot(input: ConsultationState, selection: string): SpecialtyResult {
  const state = structuredClone(input); state.versao = 6.2;
  const n = Number(String(selection ?? '').trim());
  const slots = Array.isArray(state.slots) ? state.slots : [];
  if (!Number.isInteger(n) || n < 1) return { state, response: { sucesso: false, status: 'opcao_invalida', mensagem: 'Informe o número de um horário apresentado.' } };
  const slot = slots.map(obj).find(x => Number(x?.opcao) === n);
  if (!slot) return { state, response: { sucesso: false, status: 'opcao_invalida', mensagem: 'A opção de horário não existe na última lista apresentada.' } };
  const specialty = obj(state.especialidade); const doctor = obj(state.medico);
  const specialtyId = Number(specialty?.id ?? 0); const doctorId = Number(doctor?.id ?? 0);
  const allowed = Array.isArray(slot.especialidades_permitidas) ? slot.especialidades_permitidas : [];
  const selectedSpecialty = allowed.map(obj).find(x => Number(x?.id) === specialtyId) ?? null;
  const slotDoctor = obj(slot.medico); const slotDoctorId = Number(slotDoctor?.id ?? 0);
  if (!specialtyId || !selectedSpecialty) {
    Object.assign(state, { slot: null, resumo_apresentado: false, etapa: 'pronto_consultar_agenda' });
    return { state, response: { sucesso: false, status: 'especialidade_nao_permitida_no_slot', acao_recomendada: 'reconsultar_agenda', mensagem: 'O horário selecionado não aceita a especialidade escolhida.' } };
  }
  if (!doctorId || slotDoctorId !== doctorId) {
    Object.assign(state, { slot: null, resumo_apresentado: false, etapa: 'pronto_consultar_agenda' });
    return { state, response: { sucesso: false, status: 'medico_inconsistente_no_slot', acao_recomendada: 'reconsultar_agenda', mensagem: 'O horário selecionado não corresponde ao médico escolhido.' } };
  }
  const selected = { id: Number(slot.slot_id), data: slot.data, hora: slot.hora, data_atendimento: slot.data_atendimento ?? null,
    medico: { id: slotDoctorId, nome: slotDoctor?.nome ?? doctor?.nome ?? null, crm: slotDoctor?.crm ?? null },
    especialidade_base: slot.especialidade_base ?? null, especialidades_permitidas: allowed,
    especialidade_agendamento: { id: specialtyId, nome: selectedSpecialty.nome ?? specialty?.nome ?? null } };
  state.slot = selected; state.ultima_lista = null; state.resumo_apresentado = false;
  state.etapa = obj(state.paciente)?.id ? 'pronto_resumo' : state.paciente_status ? 'aguardando_cpf' : 'aguardando_status_paciente';
  return { state, response: { sucesso: true, status: 'slot_selecionado', selecionado: { opcao: n, slot_id: selected.id, data: selected.data, hora: selected.hora,
    medico_nome: selected.medico.nome, especialidade_nome: selected.especialidade_agendamento.nome, especialidade_id: specialtyId } } };
}
