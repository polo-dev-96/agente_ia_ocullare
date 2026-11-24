import type { ConsultationState, SpecialtyResult } from './consultar-especialidades.js';
const obj = (v: unknown): Record<string, unknown> | null => v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null;

/** Migração OuytUJCbjRc0OUmO: estado declarado, sem consulta nem cadastro. */
export function definirStatusPaciente(input: ConsultationState, selection: string): SpecialtyResult {
  const state = structuredClone(input);
  const normalized = String(selection ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase();
  const status = ['sim', 's', '1', 'ja sou paciente'].includes(normalized) ? 'sim' : ['nao', 'n', '2', 'nao sou paciente'].includes(normalized) ? 'nao' : null;
  if (!obj(state.slot)?.id) return { state, response: { sucesso: false, status: 'estado_invalido', mensagem: 'Selecione um horário antes de informar o status do paciente.' } };
  if (!status) return { state, response: { sucesso: false, status: 'status_invalido', mensagem: 'Informe Sim ou Não.' } };
  Object.assign(state, { paciente_status: status, cpf: null, paciente: null, resumo_apresentado: false, etapa: 'aguardando_cpf' });
  return { state, response: { sucesso: true, status: 'status_paciente_definido', paciente_existente_declarado: status === 'sim' } };
}
