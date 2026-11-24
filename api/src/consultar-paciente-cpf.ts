import type { SpecialtyApi, ConsultationState, SpecialtyResult } from './consultar-especialidades.js';
const obj = (v: unknown): Record<string, unknown> | null => v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null;
export function cpfValido(value: string): boolean {
  if (!/^\d{11}$/.test(value) || /^(\d)\1{10}$/.test(value)) return false;
  const digit = (length: number) => { let sum = 0; for (let i = 0; i < length; i++) sum += Number(value[i]) * (length + 1 - i); const n = (sum * 10) % 11; return n === 10 ? 0 : n; };
  return digit(9) === Number(value[9]) && digit(10) === Number(value[10]);
}

/** Migração FtvvtqOqk8l4afte; sem cadastro ou agendamento. */
export async function consultarPacienteCpf(input: ConsultationState, cpfInput: string, api: SpecialtyApi): Promise<SpecialtyResult> {
  const state = structuredClone(input); const cpf = String(cpfInput ?? '').replace(/\D/g, '');
  const special = state.medico_transferencia_humana === true; const errors: string[] = [];
  if (!special && !obj(state.slot)?.id) errors.push('slot não selecionado');
  if (!special && !['sim', 'nao'].includes(String(state.paciente_status))) errors.push('status de paciente não definido');
  if (special && !['particular', 'convenio'].includes(String(state.modalidade))) errors.push('modalidade não definida');
  if (special && state.modalidade === 'convenio' && !obj(state.convenio)?.id) errors.push('convênio não selecionado');
  if (!cpfValido(cpf)) errors.push('CPF inválido');
  if (errors.length) return { state, response: { sucesso: false, status: 'dados_invalidos', mensagem: 'Não foi possível consultar o paciente com os dados recebidos.', erros: errors } };
  let result;
  try { result = api.patientByCpf ? await api.patientByCpf(cpf) : { statusCode: 0, body: null }; } catch { result = { statusCode: 0, body: null }; }
  if (result.statusCode < 200 || result.statusCode >= 300) return { state, response: { sucesso: false, status: 'erro_api', mensagem: 'Não foi possível localizar o paciente.' } };
  if (!Array.isArray(result.body)) return { state, response: { sucesso: false, status: 'retorno_invalido', mensagem: 'A API de pacientes retornou formato inesperado.' } };
  if (!result.body.length) {
    Object.assign(state, { cpf, paciente: null, paciente_status: 'nao', resumo_apresentado: false,
      etapa: special ? 'aguardando_cadastro_transferencia_humana' : 'aguardando_dados_novo_paciente' });
    return { state, response: { sucesso: true, status: special ? 'paciente_nao_encontrado_transferencia' : 'paciente_nao_encontrado', cadastrado: false,
      transferencia_humana: special, cpf, acao_recomendada: special ? 'cadastrar_paciente_com_dados_coletados' : null } };
  }
  const patient = obj(result.body[0]); const id = Number(patient?.id);
  if (!Number.isInteger(id) || id <= 0) return { state, response: { sucesso: false, status: 'retorno_invalido', mensagem: 'Paciente retornado sem ID válido.' } };
  const normalized = { id, nome: String(patient?.nome ?? '').trim(), cpf: String(patient?.cpf ?? cpf).replace(/\D/g, ''),
    data_nascimento: patient?.data_nascimento ?? null, telefone: String(patient?.telefone ?? '').replace(/\D/g, '') };
  Object.assign(state, { cpf, paciente_status: 'sim', paciente: normalized, resumo_apresentado: false, etapa: special ? 'pronto_resumo_transferencia_humana' : 'pronto_resumo' });
  return { state, response: { sucesso: true, status: special ? 'paciente_encontrado_transferencia' : 'paciente_encontrado', cadastrado: true,
    transferencia_humana: special, paciente_id: id, paciente: normalized, acao_recomendada: special ? 'preparar_resumo' : null } };
}
