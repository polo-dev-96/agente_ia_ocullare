import type { ConsultationState, SpecialtyResult } from './consultar-especialidades.js';
import { VALOR_CONSULTA_PARTICULAR_FORMATADO } from './consulta-valor.js';
const obj = (v: unknown): Record<string, unknown> | null => v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null;

export function formatarResumoConsulta(resumo: Record<string, unknown>): string {
  const data = String(resumo.data ?? '').replace(/^(\d{4})-(\d{2})-(\d{2})$/, '$3/$2/$1');
  const telefone = String(resumo.telefone ?? '').replace(/^(55)?(\d{2})(\d{4,5})(\d{4})$/, (_, ddi, ddd, numero, final) => `${ddi ? '+55 ' : ''}${ddd} ${numero}-${final}`);
  return [
    'Resumo do agendamento:',
    '',
    `👤 Paciente: ${resumo.paciente}`,
    `🪪 CPF: ${resumo.cpf_mascarado}`,
    `🩺 Especialidade: ${resumo.especialidade}`,
    `👨‍⚕️ Profissional: ${resumo.medico}`,
    `📅 Data: ${data}`,
    `🕐 Horário: ${resumo.hora}`,
    `💳 Atendimento: ${resumo.modalidade}`,
    resumo.modalidade === 'Convênio' ? `🏥 Convênio: ${resumo.convenio}` : `💰 Valor: ${resumo.valor}`,
    `📞 Telefone: ${telefone}`,
    '',
    'Está tudo correto para eu confirmar sua consulta?'
  ].join('\n');
}

/** Regras do nó Processar Resumo V6.2; a criação do card é um efeito separado. */
export function prepararResumoConsulta(input: ConsultationState, now: Date, contactPhone = ''): SpecialtyResult {
  const state = structuredClone(input); state.versao = 6.2;
  const specialty = obj(state.especialidade), doctor = obj(state.medico), patient = obj(state.paciente), slot = obj(state.slot), insurance = obj(state.convenio);
  if (state.medico_transferencia_humana === true) {
    const errors: string[] = [];
    if (!specialty?.id) errors.push('especialidade'); if (!doctor?.id) errors.push('médico');
    if (!['particular', 'convenio'].includes(String(state.modalidade))) errors.push('modalidade');
    if (state.modalidade === 'convenio' && !insurance?.id) {
      state.resumo_apresentado = false; state.etapa = 'aguardando_convenio_transferencia';
      const list = obj(state.ultima_lista), options = list?.tipo === 'convenios' && Array.isArray(list.opcoes) ? list.opcoes : [];
      return { state, response: { sucesso: false, status: 'convenio_pendente_transferencia', transferencia_humana: true, convenio_pendente: true,
        cadastro_pendente: true, transferir_agora: false, criar_card: false, mensagem: 'É necessário selecionar o convênio antes de coletar/cadastrar os dados do paciente.', opcoes: options,
        acao_recomendada: options.length ? 'apresentar_lista_e_aguardar_convenio' : 'listar_convenios' } };
    }
    if (!patient?.id) {
      state.resumo_apresentado = false; state.etapa = state.cpf ? 'aguardando_cadastro_transferencia_humana' : 'aguardando_dados_transferencia_humana';
      return { state, response: { sucesso: false, status: 'paciente_pendente_transferencia', transferencia_humana: true, convenio_pendente: false, cadastro_pendente: true,
        transferir_agora: false, criar_card: false, mensagem: 'É necessário localizar ou cadastrar o paciente antes de transferir o atendimento.', campos_faltantes: ['paciente'],
        acao_recomendada: state.cpf ? 'cadastrar_ou_localizar_paciente' : 'coletar_nome_cpf_nascimento_telefone' } };
    }
    if (errors.length) { state.resumo_apresentado = false; return { state, response: { sucesso: false, status: 'estado_incompleto_transferencia', transferencia_humana: true,
      convenio_pendente: false, cadastro_pendente: true, transferir_agora: false, criar_card: false, mensagem: 'Ainda faltam dados para encaminhar o atendimento à equipe humana.', campos_faltantes: errors } }; }
    const cpf = String(patient.cpf ?? state.cpf ?? '').replace(/\D/g, ''), phone = String(patient.telefone ?? '').replace(/\D/g, '') || String(contactPhone).replace(/\D/g, '');
    const mode = state.modalidade === 'convenio' ? 'Convênio' : 'Particular', ins = state.modalidade === 'convenio' ? insurance!.nome : null;
    const birth = patient.data_nascimento ?? null;
    const summary = { tipo: 'encaminhamento_humano', paciente: String(patient.nome ?? '').trim(), paciente_id: Number(patient.id),
      cpf_mascarado: cpf.length === 11 ? `XXX.XXX.XXX-${cpf.slice(-2)}` : 'CPF cadastrado', data_nascimento: birth,
      especialidade: specialty!.nome, medico: doctor!.nome, data: null, hora: null, modalidade: mode, convenio: ins,
      valor: state.modalidade === 'particular' ? VALOR_CONSULTA_PARTICULAR_FORMATADO : null, telefone: phone, motivo: 'Agenda deste profissional é tratada pela equipe humana.' };
    const transferSummary = ['SOLICITAÇÃO DE AGENDAMENTO — TRANSFERÊNCIA HUMANA', `Paciente: ${summary.paciente}`, `CPF: ${summary.cpf_mascarado}`,
      ...(birth ? [`Nascimento: ${birth}`] : []), `Especialidade: ${summary.especialidade}`, `Profissional: ${summary.medico}`, `Atendimento: ${mode}`,
      ...(ins ? [`Convênio: ${ins}`] : []), phone ? `Telefone: ${phone}` : null, 'Data/horário: não selecionados — equipe humana deve verificar disponibilidade.'].filter(Boolean).join('\n');
    Object.assign(state, { slots: [], slot: null, resumo_apresentado: true, resumo_gerado_em: now.toISOString(), etapa: 'pronto_transferir_humano' });
    return { state, response: { sucesso: true, status: 'resumo_transferencia_pronto', transferencia_humana: true, convenio_pendente: false, cadastro_pendente: false,
      criar_card: true, transferir_agora: true, resumo: summary, resumo_transferencia: transferSummary,
      mensagem_paciente: `Perfeito! Seus dados foram localizados/cadastrados e o atendimento com ${summary.medico} será ${mode.toLowerCase()}${ins ? ` pelo convênio ${ins}` : ''}. Vou encaminhar você agora para nossa equipe, que verificará as datas disponíveis.` } };
  }
  const errors: string[] = [];
  if (!specialty?.id) errors.push('especialidade');
  if (!doctor?.id) errors.push('médico');
  if (!['particular', 'convenio'].includes(String(state.modalidade))) errors.push('modalidade');
  if (state.modalidade === 'convenio' && !insurance?.id) errors.push('convênio');
  if (!slot?.id) errors.push('slot');
  if (!patient?.id) errors.push('paciente');
  if (!String(patient?.telefone ?? '').replace(/\D/g, '')) errors.push('telefone');
  const specialtyId = Number(specialty?.id ?? 0), slotSpecialtyId = Number(obj(slot?.especialidade_agendamento)?.id ?? 0);
  const doctorId = Number(doctor?.id ?? 0), slotDoctorId = Number(obj(slot?.medico)?.id ?? 0);
  const allowed = Array.isArray(slot?.especialidades_permitidas) ? slot.especialidades_permitidas : [];
  if (slot?.id) {
    if (!slotSpecialtyId || slotSpecialtyId !== specialtyId) errors.push('especialidade do slot divergente da especialidade escolhida');
    if (!allowed.some(x => Number(obj(x)?.id) === specialtyId)) errors.push('especialidade escolhida não está entre as especialidades permitidas do slot');
    if (!slotDoctorId || slotDoctorId !== doctorId) errors.push('médico do slot divergente do médico escolhido');
  }
  if (errors.length) {
    state.resumo_apresentado = false;
    const inconsistent = errors.some(e => e.includes('slot divergente') || e.includes('permitidas do slot') || e.includes('médico do slot'));
    if (inconsistent) Object.assign(state, { slot: null, slots: [], etapa: 'pronto_consultar_agenda' });
    return { state, response: { sucesso: false, status: inconsistent ? 'estado_inconsistente_slot' : 'estado_incompleto',
      mensagem: inconsistent ? 'Os dados do horário não são compatíveis com a seleção atual. Consulte a agenda novamente.' : 'Ainda faltam dados para preparar o resumo.',
      campos_faltantes: errors, acao_recomendada: inconsistent ? 'reconsultar_agenda' : null } };
  }
  const cpf = String(patient?.cpf ?? state.cpf ?? '').replace(/\D/g, '');
  const summary = { paciente: patient?.nome, cpf_mascarado: cpf.length === 11 ? `XXX.XXX.XXX-${cpf.slice(-2)}` : 'CPF cadastrado',
    especialidade: obj(slot?.especialidade_agendamento)?.nome, medico: obj(slot?.medico)?.nome, data: slot?.data, hora: slot?.hora,
    modalidade: state.modalidade === 'convenio' ? 'Convênio' : 'Particular', convenio: state.modalidade === 'convenio' ? insurance?.nome : null,
    valor: state.modalidade === 'particular' ? VALOR_CONSULTA_PARTICULAR_FORMATADO : null, telefone: String(patient?.telefone ?? '').replace(/\D/g, '') };
  Object.assign(state, { resumo_apresentado: true, resumo_gerado_em: now.toISOString(), etapa: 'aguardando_confirmacao' });
  return { state, response: { sucesso: true, status: 'resumo_pronto', resumo: summary,
    dados_tecnicos: { slot_id: slot?.id, especialidade_id: obj(slot?.especialidade_agendamento)?.id } } };
}
