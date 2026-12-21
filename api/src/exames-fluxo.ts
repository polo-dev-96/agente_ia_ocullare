import type { ApiResult, SpecialtyApi, ConsultationState, SpecialtyResult } from './consultar-especialidades.js';
import type { PatientInput, PatientPreparation } from './cadastrar-paciente.js';
import type { ClinicEffects } from './clinic-effects.js';
import { cpfValido } from './consultar-paciente-cpf.js';
import { prepararResumoExame } from './exames.js';

const obj = (v: unknown): Record<string, any> => v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, any> : {};

/** Reúne o pedido completo e separa o que está validado do que foi relatado. */
export function resumoEncaminhamentoExame(state: ConsultationState, contact: { name: string; phone?: string }, reported: string[]): string {
  const name = (value: unknown) => typeof value === 'string' ? value.trim() : '';
  const selected = Array.isArray(state.exames) ? state.exames.map(item => name(obj(item).nome)).filter(Boolean) : [];
  const items = obj(state.selecao_multiplos_pendente).itens;
  const requested = Array.isArray(items) ? items.map(item => name(obj(item).pedido_original) || name(obj(item).pedido)).filter(Boolean) : [];
  const document = name(state.imagem_exames_pendente);
  const patient = obj(state.paciente), preferences = obj(state.preferencias);
  const insurer = name(obj(state.convenio).nome);
  const lines = [
    'Paciente solicita atendimento humano da equipe de exames.',
    ...(name(patient.nome) || contact.name ? [`Paciente/contato: ${name(patient.nome) || contact.name}`] : []),
    ...(name(patient.telefone) || contact.phone ? [`Telefone: ${name(patient.telefone) || contact.phone}`] : []),
    ...(selected.length ? [`Exames selecionados no catálogo: ${[...new Set(selected)].join('; ')}`] : []),
    ...(requested.length ? [`Pedido informado, para conferência: ${[...new Set(requested)].join('; ')}`] : []),
    ...(document ? [`Exames identificados em documento, pendentes de confirmação: ${document}`] : []),
    ...(name(state.modalidade) ? [`Modalidade registrada: ${name(state.modalidade)}`] : []),
    ...(insurer ? [`Convênio selecionado: ${insurer}`] : []),
    ...(name(preferences.data_preferencial) ? [`Data preferencial: ${name(preferences.data_preferencial)}`] : []),
    state.pre_agendamento_criado === true ? 'Já existe pré-agendamento registrado.' : 'Nenhum novo pré-agendamento foi registrado neste encaminhamento.',
    'Data, horário e cobertura dependem de confirmação oficial.'
  ];
  const official = lines.join('\n');
  const patientMessages = reported.map(text => text.trim()).filter(Boolean).join('\n');
  const heading = '\nInformações relatadas pelo paciente (conferir):\n';
  return official.slice(0, 4900) + (patientMessages && official.length + heading.length < 4900
    ? heading + patientMessages.slice(0, 4900 - official.length - heading.length) : '');
}
const norm = (v: string) => v.normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase();
const localDate = (date: Date) => { const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Manaus', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(date).map(p => [p.type, p.value])); return `${parts.year}-${parts.month}-${parts.day}`; };
function dateValue(v: string): string | null {
  const raw = v.trim(), m = raw.match(/^(\d{2})\/(\d{2})\/(\d{4})$/), iso = m ? `${m[3]}-${m[2]}-${m[1]}` : raw;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return null;
  const d = new Date(`${iso}T00:00:00Z`); return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== iso ? null : iso;
}
function phoneValue(v: string): string { let p = v.replace(/\D/g, ''); if (p.startsWith('55') && [12, 13].includes(p.length)) p = p.slice(2); return p; }

export function dadosExameFornecidos(patient: PatientInput, messages: string[]): boolean {
  const name = norm(patient.nome).replace(/[^a-z0-9]+/g, ' ').trim();
  const cpf = patient.cpf.replace(/\D/g, ''), phone = phoneValue(patient.telefone), date = dateValue(patient.data_nascimento);
  if (!name || !cpf || !phone || !date) return false;
  const normalizedMessages = messages.map(m => ({ words: norm(m).replace(/[^a-z0-9]+/g, ' '), digits: m.replace(/\D/g, '') }));
  const brDate = `${date.slice(8,10)}${date.slice(5,7)}${date.slice(0,4)}`, isoDate = date.replace(/-/g, '');
  return normalizedMessages.some(m => m.words.includes(name)) && normalizedMessages.some(m => m.digits.includes(cpf))
    && normalizedMessages.some(m => m.digits.includes(phone)) && normalizedMessages.some(m => m.digits.includes(brDate) || m.digits.includes(isoDate));
}

/** EX1.5: dados obrigatórios, consulta por CPF e cadastro somente quando não localizado. */
export async function validarCadastrarPacienteExame(input: ConsultationState, patient: PatientInput, clinic: SpecialtyApi, effects: ClinicEffects | undefined, now: Date): Promise<SpecialtyResult> {
  const state = structuredClone(input), nome = patient.nome.trim(), cpf = patient.cpf.replace(/\D/g, ''), data = dateValue(patient.data_nascimento), telefone = phoneValue(patient.telefone);
  const missing = ['nome', 'cpf', 'data_nascimento', 'telefone'].filter(k => !String(patient[k as keyof PatientInput] ?? '').trim());
  const invalid = [...(nome && nome.length < 3 ? ['nome'] : []), ...(cpf && !cpfValido(cpf) ? ['cpf'] : []), ...(patient.data_nascimento && (!data || data > localDate(now)) ? ['data_nascimento'] : []), ...(patient.telefone && ![10, 11].includes(telefone.length) ? ['telefone'] : [])];
  const stateErrors = [...(!Array.isArray(state.exames) || !state.exames.length ? ['exames ausentes'] : []), ...(!['particular', 'convenio'].includes(String(state.modalidade)) ? ['modalidade ausente'] : []), ...(state.modalidade === 'convenio' && !obj(state.convenio).id ? ['convênio ausente'] : []), ...(state.etapa !== 'aguardando_dados_paciente_exame' ? ['etapa inválida para dados do paciente'] : [])];
  if (missing.length || invalid.length || stateErrors.length) return { state, response: { sucesso: false, status: 'dados_paciente_exame_invalidos', cadastro_pendente: true, campos_faltantes: missing, campos_invalidos: invalid, erros_estado: stateErrors, mensagem: 'Revise somente os dados indicados antes de continuar.' } };
  let found: ApiResult;
  try { found = clinic.patientByCpf ? await clinic.patientByCpf(cpf) : { statusCode: 0, body: null }; } catch { found = { statusCode: 0, body: null }; }
  if (found.statusCode < 200 || found.statusCode >= 300 || !Array.isArray(found.body)) return { state, response: { sucesso: false, status: 'erro_consulta_paciente_exame', cadastro_pendente: true, mensagem: 'Não foi possível validar o cadastro do paciente neste momento.' } };
  const existing = found.body.length > 0; let record = existing ? obj(found.body[0]) : null;
  if (existing && (!Number.isInteger(Number(record?.id)) || Number(record?.id) <= 0 || (record?.cpf && String(record.cpf).replace(/\D/g, '') !== cpf))) return { state, response: { sucesso: false, status: 'retorno_paciente_invalido_exame', cadastro_pendente: true, mensagem: 'O cadastro localizado retornou dados incompletos.' } };
  if (!existing) {
    if (!effects) return { state, response: { sucesso: false, status: 'cadastro_indisponivel', cadastro_pendente: true, mensagem: 'Não foi possível cadastrar o paciente neste momento.' } };
    const prepared: PatientPreparation = { state, nome, cpf, data_nascimento: data!, telefone, convenio: state.modalidade === 'convenio' ? Number(obj(state.convenio).id) : null, validacao_ok: true, campos_faltantes: [], campos_invalidos: [], erros_estado: [], erros: [] };
    let created: ApiResult; try { created = await effects.registerPatient(prepared); } catch { throw new Error('patient_registration_uncertain'); }
    record = obj(created.body);
    if (created.statusCode !== 201 || !Number.isInteger(Number(record.id)) || Number(record.id) <= 0) return { state, response: { sucesso: false, status: 'erro_cadastro_paciente_exame', cadastro_pendente: true, mensagem: 'Não foi possível cadastrar o paciente.' } };
  }
  const p = record!;
  state.cpf = cpf; state.consulta_cadastro_realizada = true; state.cadastro_localizado = true;
  state.paciente = { id: Number(p.id), nome: String(p.nome ?? nome).trim(), cpf: String(p.cpf ?? cpf).replace(/\D/g, ''), data_nascimento: p.data_nascimento ?? data, telefone: String(p.telefone ?? telefone).replace(/\D/g, '') };
  state.resumo_apresentado = false; state.etapa = 'aguardando_pedido_medico_exame';
  return { state, response: { sucesso: true, status: 'paciente_exame_validado', paciente_id: Number(p.id), cadastro_existente: existing, cadastro_criado: !existing, checagem_silenciosa: true, proximo_passo: 'perguntar_pedido_medico' } };
}

/** Interceptações físicas EX1.5.3 do fluxo principal. */
export function pedidoMedicoDireto(input: ConsultationState, message: string): { state: ConsultationState; output: string } {
  const state = structuredClone(input), text = norm(message);
  const yes = ['1','sim','s','tenho','possuo','sim tenho','sim possuo','tenho pedido','tenho pedido medico','possuo pedido medico'].includes(text);
  const no = ['2','nao','n','nao tenho','nao possuo','sem pedido','ainda nao'].includes(text);
  if (!yes && !no) return { state, output: 'Você possui pedido médico para este(s) exame(s)? Pode responder sim ou não. Mesmo sem pedido médico, podemos continuar normalmente.' };
  Object.assign(state, { versao: 'EX1.5.3', pedido_medico: yes, pedido_medico_arquivo_recebido: false, etapa: 'aguardando_data_exame' });
  return { state, output: yes ? 'Perfeito! Registrei que você possui pedido médico. Qual a data de preferência para realização do exame?' : 'Sem problema! O pedido médico não é obrigatório para continuar este pré-agendamento. Qual a data de preferência para realização do exame?' };
}
export function dataExameDireto(input: ConsultationState, message: string, now: Date): { state: ConsultationState; output: string } {
  const state = structuredClone(input), text = norm(message);
  if (['nao quero enviar','nao vou enviar','nao tenho agora','depois','mais tarde','continuar','seguir','pular','sem enviar','agora nao'].includes(text)) return { state, output: 'Tudo bem! O envio do pedido médico é opcional. Qual a data de preferência para realização do exame?' };
  const date = dateValue(message);
  if (!date) return { state, output: 'A data informada não é válida. Por favor, envie no formato DD/MM/AAAA.' };
  if (date < localDate(now)) return { state, output: 'Essa data já passou. Por favor, informe uma data futura para o pré-agendamento.' };
  if (!obj(state.paciente).id) { state.etapa = 'aguardando_dados_paciente_exame'; state.resumo_apresentado = false; return { state, output: 'Antes de continuar, preciso confirmar os dados do paciente. Envie nome completo, CPF, data de nascimento e telefone com DDD.' }; }
  state.preferencias = { ...obj(state.preferencias), data_preferencial: date };
  const summary = prepararResumoExame(state); const r = obj(summary.response.resumo);
  if (summary.response.sucesso !== true) return { state: summary.state, output: 'Ainda faltam dados para preparar o resumo do exame. Vamos confirmar essas informações.' };
  return { state: summary.state, output: `Resumo do pré-agendamento de exames:\n\nPaciente: ${r.paciente}\nCPF: ${r.cpf_mascarado}\nExame(s): ${(r.exames as string[]).join(', ')}\nAtendimento: ${r.modalidade}${r.convenio ? `\nConvênio: ${r.convenio}` : ''}\nPedido médico: ${r.pedido_medico}\nData preferencial: ${date.slice(8,10)}/${date.slice(5,7)}/${date.slice(0,4)}\n\nEste é um pré-agendamento. A data e o horário ainda serão analisados pela equipe. Está tudo correto?` };
}

export function prepararPreAgendamentoExame(state: ConsultationState, confirmed: boolean): { validacao_ok: boolean; payload: Record<string, unknown> } {
  const ids = Array.isArray(state.exames) ? [...new Set(state.exames.map(x => Number(obj(x).exame_id)).filter(x => Number.isInteger(x) && x > 0))] : [];
  const prefs = obj(state.preferencias), patient = obj(state.paciente), ins = obj(state.convenio), phone = phoneValue(String(patient.telefone ?? ''));
  const payload: Record<string, unknown> = { paciente_id: Number(patient.id ?? 0), convenio_id: state.modalidade === 'convenio' ? Number(ins.id ?? 0) : null, data_preferencial: prefs.data_preferencial, origem: 'n8n_api', exames: ids,
    observacoes: state.pedido_medico === true ? 'Pedido médico informado pelo paciente: SIM.' : state.pedido_medico === false ? 'Pedido médico informado pelo paciente: NÃO.' : 'Pedido médico: não informado.' };
  if ([10, 11].includes(phone.length)) payload.telefone = phone;
  return { validacao_ok: confirmed && state.etapa === 'aguardando_confirmacao_exame' && state.resumo_apresentado === true && state.pre_agendamento_criado !== true && Number(patient.id) > 0 && ids.length > 0 && !!dateValue(String(prefs.data_preferencial ?? '')) && ['particular','convenio'].includes(String(state.modalidade)) && (state.modalidade !== 'convenio' || Number(ins.id) > 0), payload };
}
