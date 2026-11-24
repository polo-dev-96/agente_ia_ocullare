import type { ApiResult, ConsultationState, SpecialtyResult } from './consultar-especialidades.js';
import { cpfValido } from './consultar-paciente-cpf.js';
const obj = (v: unknown): Record<string, unknown> | null => v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null;
export interface PatientInput { nome: string; data_nascimento: string; cpf: string; telefone: string }
export interface PatientPreparation extends PatientInput { state: ConsultationState; convenio: number | null; validacao_ok: boolean;
  campos_faltantes: string[]; campos_invalidos: string[]; erros_estado: string[]; erros: string[] }
function validDate(value: string): boolean { if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false; const d = new Date(`${value}T00:00:00Z`); return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value; }

/** Prepara os gates de Yrk3Cvf9x61CWrGv; nenhuma escrita é realizada. */
export function prepararCadastroPaciente(input: ConsultationState, patient: PatientInput): PatientPreparation {
  const state = structuredClone(input), nome = String(patient.nome ?? '').trim(), cpf = String(patient.cpf ?? '').replace(/\D/g, '');
  let birth = String(patient.data_nascimento ?? '').trim(), phone = String(patient.telefone ?? '').replace(/\D/g, '');
  if (phone.startsWith('55') && [12, 13].includes(phone.length)) phone = phone.slice(2);
  const match = birth.match(/^(\d{2})\/(\d{2})\/(\d{4})$/); if (match) birth = `${match[3]}-${match[2]}-${match[1]}`;
  const missing: string[] = [], invalid: string[] = [], stateErrors: string[] = [];
  if (!nome) missing.push('nome'); else if (nome.length < 3) invalid.push('nome');
  if (!cpf) missing.push('cpf'); else if (!cpfValido(cpf)) invalid.push('cpf');
  if (!birth) missing.push('data_nascimento'); else if (!validDate(birth)) invalid.push('data_nascimento');
  if (!phone) missing.push('telefone'); else if (![10, 11].includes(phone.length)) invalid.push('telefone');
  const special = state.medico_transferencia_humana === true;
  if (!special && !obj(state.slot)?.id) stateErrors.push('slot não selecionado');
  if (!special && !['sim', 'nao'].includes(String(state.paciente_status))) stateErrors.push('status do paciente não definido');
  if (special && state.paciente_status !== 'nao') stateErrors.push('CPF ainda não validado como paciente não encontrado');
  if (obj(state.paciente)?.id) stateErrors.push('paciente já localizado');
  if (!['particular', 'convenio'].includes(String(state.modalidade))) stateErrors.push('modalidade não definida');
  if (state.modalidade === 'convenio' && !obj(state.convenio)?.id) stateErrors.push('convênio não selecionado');
  const checked = String(state.cpf ?? '').replace(/\D/g, '');
  if (!checked) stateErrors.push('CPF ainda não consultado'); else if (cpf && checked !== cpf) stateErrors.push('CPF diferente do CPF previamente consultado');
  const errors = [...missing.map(x => `${x} ausente`), ...invalid.map(x => `${x} inválido`), ...stateErrors];
  return { state, nome, data_nascimento: birth, cpf, telefone: phone, convenio: state.modalidade === 'convenio' ? Number(obj(state.convenio)?.id ?? 0) : null,
    validacao_ok: errors.length === 0, campos_faltantes: missing, campos_invalidos: invalid, erros_estado: stateErrors, erros: errors };
}
export function processarCadastroPaciente(prepared: PatientPreparation, api: ApiResult): SpecialtyResult {
  const state = structuredClone(prepared.state);
  if (!prepared.validacao_ok) {
    const status = prepared.campos_faltantes.length ? 'dados_cadastro_incompletos' : prepared.erros_estado.includes('CPF ainda não consultado') ? 'cpf_nao_consultado' : 'dados_cadastro_invalidos';
    return { state, response: { sucesso: false, status, mensagem: status === 'cpf_nao_consultado' ? 'O CPF precisa ser consultado antes de cadastrar o paciente.'
      : prepared.campos_faltantes.length ? 'Ainda faltam dados obrigatórios para o cadastro.' : 'Um ou mais dados do cadastro estão inválidos.',
      campos_faltantes: prepared.campos_faltantes, campos_invalidos: prepared.campos_invalidos, erros_estado: prepared.erros_estado, erros: prepared.erros } };
  }
  const body = obj(api.body);
  if (api.statusCode === 201 && body && Number(body.id) > 0) {
    const patient = { id: Number(body.id), nome: String(body.nome ?? prepared.nome).trim(), cpf: String(body.cpf ?? prepared.cpf).replace(/\D/g, ''),
      data_nascimento: body.data_nascimento ?? prepared.data_nascimento, telefone: String(body.telefone ?? prepared.telefone).replace(/\D/g, '') };
    Object.assign(state, { cpf: prepared.cpf, paciente: patient, resumo_apresentado: false,
      etapa: state.medico_transferencia_humana === true ? 'pronto_resumo_transferencia_humana' : 'pronto_resumo' });
    return { state, response: { sucesso: true, status: 'paciente_cadastrado', paciente_id: patient.id, paciente: patient } };
  }
  return { state, response: { sucesso: false, status: 'erro_cadastro', status_code: api.statusCode || null, mensagem: 'Não foi possível cadastrar o paciente.', detalhes: api.body } };
}
