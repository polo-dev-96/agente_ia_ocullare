/** Migração de Ul4UtnNk28Zoa1Wy: lista especialidades e, após seleção, lista médicos. */
export interface ApiResult { statusCode: number; body: unknown }
export interface SpecialtyApi { specialties(): Promise<ApiResult>; doctors(specialtyId: number): Promise<ApiResult>; insurances?(): Promise<ApiResult>; patientByCpf?(cpf: string): Promise<ApiResult>; slots?(args: { inicio: string; fim: string; especialidade: number; medico: number }): Promise<ApiResult>; exams?(query: string, page: number): Promise<ApiResult> }
export type ConsultationState = Record<string, unknown>;
export interface SpecialtyResult { state: ConsultationState; response: Record<string, unknown> }
type Specialty = { opcao: number; especialidade_id: number; nome: string };
type Doctor = { opcao: number; medico_id: number; nome: string; crm: unknown };
const norm = (v: string) => v.normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase();
const obj = (v: unknown): Record<string, unknown> | null => v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null;
function specialtyOptions(body: unknown[]): Specialty[] {
  return body.filter(x => { const v = obj(x); return !!v && Number(v.id) > 0 && String(v.nome ?? '').trim(); })
    .map((x, i) => { const v = obj(x)!; return { opcao: i + 1, especialidade_id: Number(v.id), nome: String(v.nome).trim() }; });
}
function doctorOptions(body: unknown[]): Doctor[] {
  return body.filter(x => { const v = obj(x); return !!v && Number(v.id) > 0 && String(v.nome ?? '').trim(); })
    .map((x, i) => { const v = obj(x)!; return { opcao: i + 1, medico_id: Number(v.id), nome: String(v.nome).trim(), crm: v.crm ?? null }; });
}

export async function consultarEspecialidades(stateInput: ConsultationState, selection: string, api: SpecialtyApi): Promise<SpecialtyResult> {
  const state = structuredClone(stateInput);
  state.versao = '6.2.1';
  const raw = String(selection ?? '').trim();
  let result: ApiResult;
  try { result = await api.specialties(); } catch { result = { statusCode: 0, body: null }; }
  if (result.statusCode < 200 || result.statusCode >= 300 || !Array.isArray(result.body)) {
    return { state, response: { sucesso: false, status: 'erro_api', mensagem: 'Não foi possível consultar as especialidades.' } };
  }
  const options = specialtyOptions(result.body);
  if (raw.toUpperCase() === 'LISTAR') {
    state.etapa = 'aguardando_especialidade';
    state.ultima_lista = { tipo: 'especialidades', opcoes: options };
    return { state, response: { sucesso: true, status: 'lista_especialidades', total: options.length, opcoes: options } };
  }
  let selected: Specialty | null = null;
  const index = Number(raw);
  if (Number.isInteger(index) && index >= 1 && index <= options.length) selected = options[index - 1]!;
  if (!selected && raw) {
    const matches = options.filter(option => norm(option.nome) === norm(raw));
    if (matches.length === 1) selected = matches[0]!;
  }
  if (!selected) return { state, response: { sucesso: false, status: 'opcao_invalida', mensagem: 'A especialidade informada não corresponde a uma opção válida.', opcoes: options } };
  Object.assign(state, { especialidade: { id: selected.especialidade_id, nome: selected.nome }, medico: null, modalidade: null,
    convenio: null, slots: [], slot: null, paciente_status: null, cpf: null, paciente: null, resumo_apresentado: false, ultima_lista: null });
  let doctors: ApiResult;
  try { doctors = await api.doctors(selected.especialidade_id); } catch { doctors = { statusCode: 0, body: null }; }
  state.etapa = 'aguardando_medico';
  if (doctors.statusCode < 200 || doctors.statusCode >= 300) {
    return { state, response: { sucesso: false, status: 'erro_medicos', especialidade: selected, mensagem: 'A especialidade foi selecionada, mas não foi possível consultar os médicos.' } };
  }
  const data = Array.isArray(doctors.body) ? doctors.body : obj(doctors.body)?.results;
  if (!Array.isArray(data)) return { state, response: { sucesso: false, status: 'retorno_medicos_invalido', especialidade: selected, mensagem: 'A API de médicos retornou um formato inesperado.' } };
  const medicos = doctorOptions(data);
  state.ultima_lista = { tipo: 'medicos', opcoes: medicos };
  return { state, response: { sucesso: true, status: 'especialidade_selecionada_medicos_listados', especialidade: selected, total_medicos: medicos.length, medicos } };
}
