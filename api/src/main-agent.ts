import { routeMessage, type ConsultationState, type ExamState } from './router.js';
import { renderSystemPrompt, type AgentModule } from './prompts.js';
import { consultarEspecialidades, type SpecialtyApi } from './consultar-especialidades.js';
import { consultarMedicos } from './consultar-medicos.js';
import { definirModalidade } from './definir-modalidade.js';
import { consultarConvenios } from './consultar-convenios.js';
import { selecionarSlot } from './selecionar-slot.js';
import { definirStatusPaciente } from './definir-status-paciente.js';
import { consultarPacienteCpf } from './consultar-paciente-cpf.js';
import { consultarAgenda } from './consultar-agenda.js';
import { prepararResumoConsulta } from './preparar-resumo-consulta.js';
import { consultarExames, selecionarExames, definirModalidadeExame, selecionarConvenioExame, prepararResumoExame } from './exames.js';
import { verificarConvenio } from './verificar-convenio.js';
import { consultarEspecialidadesMedico } from './especialidades-medico.js';
import { prepararCadastroPaciente, processarCadastroPaciente } from './cadastrar-paciente.js';
import { prepararAgendamento, processarAgendamento } from './agendar-consulta.js';
import type { ClinicEffects } from './clinic-effects.js';
import type { ConsultationTransfer, WtsConsultationEffects } from './wts-consultation-effects.js';
import type { Channel } from './config.js';
import type { KnowledgeArea, KnowledgeRetriever } from './pinecone.js';
import { pineconeDescriptions } from './pinecone-descriptions.js';
import { interpretarEscolhaHorario } from './escolha-horario.js';
import { supervisedRoute, type Supervisor } from './supervisor.js';
import { modalidadeDeclarada, modalidadeValidada, octConfirmado } from './confirmacoes-atendimento.js';

export interface MainContext { channel: Channel; sessionId: string; contactId: string; messageId?: string; contactPhone?: string; name: string; message: string;
  consultation: ConsultationState; exams: ExamState; history: { role: 'user' | 'assistant'; text: string }[]; now: Date }
export type AgentTurn = { type: 'final'; text: string } | { type: 'tool'; name: string; arguments: unknown; callId: string };
export type TranscriptItem = { role: 'user' | 'assistant' | 'tool'; text: string; name?: string; callId?: string };
export interface ModelAdapter {
  step(input: { system: string; transcript: TranscriptItem[]; tools: { name: string; description: string; parameters: Record<string, unknown> }[] }): Promise<AgentTurn>;
}
export type MainResult = { status: 'simulated'; route: AgentModule; response: string; consultation: ConsultationState; exams: ExamState }
  | { status: 'blocked'; reason: string };

const toolDescription = { name: 'consultar_especialidades',
  description: 'Lista especialidades ou seleciona uma especialidade e lista os médicos, conforme o workflow Ul4UtnNk28Zoa1Wy.',
  parameters: { type: 'object', properties: { selecao: { type: 'string', description: 'LISTAR, número ou nome exato da especialidade.' } }, required: ['selecao'], additionalProperties: false } };
const doctorsTool = { name: 'consultar_medicos', description: 'Lista ou seleciona um médico da especialidade atual, aplicando a regra de agenda especial.',
  parameters: { type: 'object', properties: { selecao: { type: 'string', description: 'LISTAR, número ou nome exato do médico.' } }, required: ['selecao'], additionalProperties: false } };
const modeTool = { name: 'definir_modalidade', description: 'Define particular ou convênio, respeitando as condições de transferência.',
  parameters: { type: 'object', properties: { modalidade: { type: 'string', description: 'particular ou convenio.' } }, required: ['modalidade'], additionalProperties: false } };
const insuranceTool = { name: 'consultar_convenios', description: 'Lista ou seleciona um convênio para a modalidade atual.',
  parameters: { type: 'object', properties: { selecao: { type: 'string', description: 'LISTAR, número ou nome exato do convênio.' } }, required: ['selecao'], additionalProperties: false } };
const slotTool = { name: 'selecionar_slot', description: 'Seleciona um horário da lista de agenda já consultada.',
  parameters: { type: 'object', properties: { selecao: { type: 'string', description: 'Número da opção de horário.' } }, required: ['selecao'], additionalProperties: false } };
const patientStatusTool = { name: 'definir_status_paciente', description: 'Registra se o paciente informa já ter cadastro.',
  parameters: { type: 'object', properties: { status: { type: 'string', description: 'sim ou nao.' } }, required: ['status'], additionalProperties: false } };
const patientTool = { name: 'consultar_paciente_cpf', description: 'Localiza o paciente usando o CPF informado na conversa atual.',
  parameters: { type: 'object', properties: { cpf: { type: 'string', description: 'CPF informado pelo paciente.' } }, required: ['cpf'], additionalProperties: false } };
const agendaTool = { name: 'consultar_agenda_disponivel', description: 'Consulta horários disponíveis, respeitando agenda especial e horário atual.',
  parameters: { type: 'object', properties: { dtinicio_disponiveis: { type: 'string', description: 'Data inicial AAAA-MM-DD.' }, dtfim_disponiveis: { type: 'string', description: 'Data final AAAA-MM-DD.' } }, required: ['dtinicio_disponiveis', 'dtfim_disponiveis'], additionalProperties: false } };
const summaryTool = { name: 'preparar_resumo', description: 'Prepara o resumo da consulta para confirmação do paciente.',
  parameters: { type: 'object', properties: {}, required: [], additionalProperties: false } };
const examSearchTool = { name: 'consultar_exames_ex', description: 'Consulta a lista paginada de exames.',
  parameters: { type: 'object', properties: { consulta: { type: 'string', description: 'LISTAR ou nome do exame.' }, pagina: { type: 'number', description: 'Número da página, começando em 1.' } }, required: ['consulta', 'pagina'], additionalProperties: false } };
const examSelectTool = { name: 'selecionar_exames_ex', description: 'Seleciona exames da lista consultada.',
  parameters: { type: 'object', properties: { selecao: { type: 'string', description: 'Números ou nomes separados por vírgula.' } }, required: ['selecao'], additionalProperties: false } };
const examModeTool = { name: 'definir_modalidade_exame', description: 'Define particular ou convênio para os exames selecionados.',
  parameters: { type: 'object', properties: { modalidade: { type: 'string', description: 'particular ou convenio.' } }, required: ['modalidade'], additionalProperties: false } };
const examInsuranceTool = { name: 'selecionar_convenio_exame', description: 'Seleciona o convênio da lista de exames.',
  parameters: { type: 'object', properties: { selecao: { type: 'string', description: 'Número ou nome exato do convênio.' } }, required: ['selecao'], additionalProperties: false } };
const examSummaryTool = { name: 'preparar_resumo_exame_minimo', description: 'Prepara o resumo mínimo do exame para confirmação.',
  parameters: { type: 'object', properties: {}, required: [], additionalProperties: false } };
const verifyInsuranceTool = { name: 'verificar_convenio', description: 'Consulta se o convênio consta na lista; não confirma cobertura individual nem altera o estado.',
  parameters: { type: 'object', properties: { nome_convenio: { type: 'string', description: 'Nome do convênio informado pelo paciente.' } }, required: ['nome_convenio'], additionalProperties: false } };
const doctorSpecialtiesTool = { name: 'consultar_especialidades_medico', description: 'Consulta as especialidades oficiais do médico informado sem selecionar médico ou especialidade.',
  parameters: { type: 'object', properties: { medico: { type: 'string', description: 'Nome do médico informado pelo paciente.' } }, required: ['medico'], additionalProperties: false } };
const patientRegisterTool = { name: 'cadastrar_paciente', description: 'Cadastra paciente novo após consulta do CPF, com dados informados pelo paciente.',
  parameters: { type: 'object', properties: { nome: { type: 'string' }, data_nascimento: { type: 'string' }, cpf: { type: 'string' }, telefone: { type: 'string' } }, required: ['nome', 'data_nascimento', 'cpf', 'telefone'], additionalProperties: false } };
const bookTool = { name: 'agendar_consulta', description: 'Efetiva a consulta somente após apresentação do resumo e confirmação explícita do paciente.',
  parameters: { type: 'object', properties: {}, required: [], additionalProperties: false } };
const transferKinds: Record<string, ConsultationTransfer> = { atribuirConculta: 'consulta', atribuirAtendimento: 'agenda_especial', atribuirUrgencia: 'urgencia', atribuirUrgencia2: 'urgencia', atribuirReagendamento: 'reagendamento', atribuirSemPreferencia: 'sem_preferencia', atribuirLentesContato: 'lentes', atribuirCirurgia: 'cirurgia', atribuirAdministrativo: 'administrativo' };
const transferDescriptions: Record<string, string> = { atribuirConculta: 'Encaminha à equipe de consultas.', atribuirAtendimento: 'Encaminha agenda especial à equipe humana somente após resumo de transferência pronto.',
  atribuirUrgencia: 'Encaminha situação urgente à equipe responsável.', atribuirUrgencia2: 'Encaminha situação urgente à equipe responsável.', atribuirReagendamento: 'Encaminha solicitação de reagendamento.',
  atribuirSemPreferencia: 'Encaminha atendimento sem preferência profissional à equipe indicada.', atribuirLentesContato: 'Encaminha atendimento de lentes de contato.', atribuirCirurgia: 'Encaminha atendimento de cirurgia.', atribuirAdministrativo: 'Encaminha atendimento administrativo.' };
const transferTools = Object.keys(transferKinds).map(name => ({ name, description: transferDescriptions[name]!, parameters: { type: 'object',
  properties: { resumo: { type: 'string', description: 'Resumo do atendimento para a equipe humana.' } }, required: ['resumo'], additionalProperties: false } }));
const knowledgeAreas: Record<string, KnowledgeArea> = { pinecone_ocullare1: 'geral', pinecone_ocullare: 'geral', direcionar_especialidade_ocullare: 'direcionamento', consultar_comercial_ocullare: 'comercial' };
const knowledgeTool = (name: string) => ({ name, description: pineconeDescriptions[name]!, parameters: { type: 'object', properties: { query: { type: 'string', description: 'Consulta para pesquisar na base de conhecimento.' } }, required: ['query'], additionalProperties: false } });

function explicitBookingConfirmation(message: string): boolean {
  const normalized = message.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[!?.,]+/g, ' ').replace(/\s+/g, ' ').trim();
  return /^(sim|confirmo|confirmar|pode agendar|sim pode agendar|confirmo o agendamento|quero confirmar|sim confirmo)$/.test(normalized);
}

function informedSpecialty(message: string, options: unknown): string | null {
  if (!Array.isArray(options) || /[?]|\b(n[aã]o|exceto|sem)\b/i.test(message)) return null;
  const normalize = (text: string) => text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const words = ` ${normalize(message)} `;
  const matches = options.filter((option: any) => typeof option?.nome === 'string' && normalize(option.nome) && words.includes(` ${normalize(option.nome)} `));
  return matches.length === 1 ? matches[0].nome as string : null;
}

/** Execução de homologação com dependências injetadas; não envia mensagens nem persiste estado. */
export async function simulateMainFlow(context: MainContext, prompts: Record<AgentModule, string>, model: ModelAdapter, clinic: SpecialtyApi, effects?: ClinicEffects, wtsEffects?: WtsConsultationEffects, knowledge?: KnowledgeRetriever, supervisor?: Supervisor): Promise<MainResult> {
  if (!context.sessionId.trim() || !context.contactId.trim() || !context.message.trim() || !['fixo', 'movel'].includes(context.channel)) return { status: 'blocked', reason: 'invalid_context' };
  const supervised = supervisor ? await supervisedRoute(supervisor, context.message, context.consultation, context.exams, context.history) : undefined;
  const route = supervised?.decision ?? routeMessage(context.message, context.consultation, context.exams);
  if (supervised) context = { ...context, message: supervised.message };
  const justSwitched = route.reason === 'supervisor_troca_confirmada';
  if (justSwitched) { effects = undefined; wtsEffects = undefined; }
  let consultation = route.persistLock ? route.consultation : structuredClone(context.consultation);
  let exams = supervised || route.startExams || (route.reason === 'troca_explicita_para_consulta' && route.persistLock) ? route.exams : structuredClone(context.exams);
  const done = (response: string): MainResult => ({ status: 'simulated', route: route.route, response, consultation, exams });
  if (supervised?.reply) return done(supervised.reply);
  if (route.route === 'exames' && Array.isArray(exams.exames)) {
    const confirmed = Array.isArray(exams.oct_variantes_confirmadas) ? exams.oct_variantes_confirmadas : [];
    const unsupported = exams.exames.filter((item: any) => /(?:oct|tomografia de coerencia optica)/i.test(String(item?.nome ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, ''))
      && /\b(?:monocular|binocular|bilateral)\b/i.test(String(item?.nome ?? '')) && !confirmed.includes(item?.exame_id));
    if (unsupported.length) {
      exams.exames = exams.exames.filter(item => !unsupported.includes(item));
      exams.etapa = 'aguardando_exame'; exams.modalidade = null; exams.convenio = null; exams.resumo_apresentado = false;
      exams.oct_lateralidade_pendente = true;
      return done('Para confirmar o exame, seu pedido indica OCT monocular ou para ambos os olhos? Se preferir, informe o nome exato.');
    }
  }
  const questionMode = () => {
    consultation.modalidade_perguntada_paciente = true;
    consultation.etapa = consultation.medico_transferencia_humana === true ? 'aguardando_modalidade_transferencia' : 'aguardando_modalidade';
    consultation.resumo_apresentado = false;
    return done('O atendimento será particular ou por convênio?');
  };
  if (route.route === 'consulta' && route.reason !== 'supervisor_urgencia') {
    const declared = modalidadeDeclarada(context.message, consultation, context.history);
    if (declared) consultation.modalidade_declarada_paciente = declared;
    if (declared && consultation.modalidade_confirmada_paciente !== declared) {
      delete consultation.modalidade_confirmada_paciente;
      consultation.resumo_apresentado = false;
    }
    const advanced = ['pronto_consultar_agenda', 'aguardando_slot', 'aguardando_status_paciente', 'aguardando_cpf', 'pronto_resumo', 'aguardando_confirmacao', 'pronto_transferir_humano'].includes(String(consultation.etapa));
    if (advanced && !modalidadeValidada(consultation)) {
      if (!declared) return questionMode();
      const defined = await definirModalidade(consultation, declared, clinic);
      consultation = defined.state;
      if (defined.response.sucesso !== true) return questionMode();
      consultation.modalidade_confirmada_paciente = declared;
      delete consultation.modalidade_perguntada_paciente;
    }
  }
  if (justSwitched && route.route === 'consulta' && consultation.etapa === 'aguardando_slot' && modalidadeValidada(consultation)) {
    return done('Seguimos com sua consulta. Qual dia e horário você prefere entre os apresentados?');
  }
  if (route.route === 'consulta' && consultation.medico_transferencia_humana !== true && !justSwitched && route.reason !== 'supervisor_urgencia') {
    const isCpfOnly = /^(?:meu cpf (?:e\s*)?)?\d{3}\.?\d{3}\.?\d{3}-?\d{2}[.!]?$/i.test(context.message.trim());
    if (isCpfOnly && consultation.etapa === 'aguardando_slot') return done('Antes de consultar seu cadastro, preciso que confirme o dia e o horário desejados entre os apresentados.');
    if (isCpfOnly && consultation.etapa === 'aguardando_status_paciente') return done('Antes de consultar seu cadastro, você já é paciente da Ocullare?');
    if (consultation.etapa === 'aguardando_slot') {
      const choice = interpretarEscolhaHorario(consultation, context.message);
      if (choice.kind === 'ambiguous') {
        consultation.hora_pendente_escolha = choice.hour;
        return done(`Encontrei esse horário em mais de uma data. Qual dia você prefere para ${choice.hour}?`);
      }
      if (choice.kind === 'missing') return done('Não encontrei esse horário na última lista. Pode confirmar o dia e o horário que prefere?');
      if (choice.kind === 'chosen') {
        const selected = selecionarSlot(consultation, choice.option);
        console.log(`Ferramenta selecionar_slot: ${String(selected.response.status)}`);
        consultation = selected.state; delete consultation.hora_pendente_escolha;
        if (selected.response.sucesso !== true) return done('Não foi possível selecionar esse horário. Vou precisar consultar a agenda novamente.');
        const slot = consultation.slot as { data?: unknown; hora?: unknown };
        const date = String(slot.data ?? '').replace(/^(\d{4})-(\d{2})-(\d{2})$/, '$3/$2/$1');
        if (consultation.etapa === 'aguardando_status_paciente') return done(`Você escolheu ${date} às ${String(slot.hora ?? '')}. Você já é paciente da Ocullare?`);
        if (consultation.etapa === 'aguardando_cpf') return done(`Você escolheu ${date} às ${String(slot.hora ?? '')}. Por favor, informe seu CPF para localizar seu cadastro.`);
        return done(`Você escolheu ${date} às ${String(slot.hora ?? '')}. Podemos continuar com os dados do atendimento?`);
      }
    }
    if (consultation.etapa === 'aguardando_status_paciente') {
      const status = context.message.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim().replace(/[.!?]+$/, '').trim();
      if (['sim','s','1','ja sou paciente','nao','n','2','nao sou paciente'].includes(status)) {
        const result = definirStatusPaciente(consultation, status);
        console.log(`Ferramenta definir_status_paciente: ${String(result.response.status)}`);
        consultation = result.state;
        if (result.response.sucesso !== true) return done('Antes de continuar, precisamos selecionar um horário da agenda.');
        return status === 'nao' || status === 'n' || status === '2' || status === 'nao sou paciente'
          ? done('Para seguir com seu cadastro, informe seu nome completo, CPF, data de nascimento e telefone com DDD.')
          : done('Por favor, informe seu CPF para que eu possa localizar seu cadastro.');
      }
    }
    if (consultation.etapa === 'aguardando_cpf') {
      const match = context.message.trim().match(/^(?:meu cpf (?:e\s*)?)?(\d{3}\.?\d{3}\.?\d{3}-?\d{2})[.!]?$/i);
      if (match) {
        const found = await consultarPacienteCpf(consultation, match[1]!, clinic);
        console.log(`Ferramenta consultar_paciente_cpf: ${String(found.response.status)}`);
        consultation = found.state;
        if (found.response.status === 'dados_invalidos') return done('Não consegui validar os dados para consultar o cadastro. Confira o CPF e envie novamente, por favor.');
        if (found.response.status === 'erro_api' || found.response.status === 'retorno_invalido') return done('Não consegui consultar seu cadastro agora. Podemos tentar novamente em instantes.');
        if (found.response.status === 'paciente_nao_encontrado') return done('Não encontrei cadastro para o CPF informado. Para continuar, informe seu nome completo, data de nascimento e telefone com DDD.');
        if (found.response.status === 'paciente_encontrado') {
          const summary = prepararResumoConsulta(consultation, context.now, context.contactPhone);
          if (summary.response.sucesso !== true) return done('Localizei seu cadastro. Ainda preciso confirmar alguns dados antes de preparar o resumo.');
          if (!wtsEffects || !context.messageId) return { status: 'blocked', reason: 'summary_card_not_connected' };
          try {
            const card = await wtsEffects.createSummaryCard(context.sessionId, context.contactId, summary.response, JSON.stringify([context.channel, context.sessionId, context.messageId]));
            if (card.statusCode < 200 || card.statusCode >= 300) return { status: 'blocked', reason: 'summary_card_not_confirmed' };
          } catch { return { status: 'blocked', reason: 'summary_card_not_confirmed' }; }
          consultation = summary.state;
          const r = summary.response.resumo as Record<string, unknown>;
          const day = String(r.data ?? '').replace(/^(\d{4})-(\d{2})-(\d{2})$/, '$3/$2/$1');
          return done(`Localizei seu cadastro. Confira os dados da consulta:\n\nPaciente: ${String(r.paciente ?? '')}\nEspecialidade: ${String(r.especialidade ?? '')}\nProfissional: ${String(r.medico ?? '')}\nData: ${day} às ${String(r.hora ?? '')}\nModalidade: ${String(r.modalidade ?? '')}${r.convenio ? `\nConvênio: ${String(r.convenio)}` : ''}${r.valor ? `\nValor: ${String(r.valor)}` : ''}\n\nVocê confirma o agendamento?`);
        }
      }
    }
  }
  let specialTransferPending = !justSwitched && route.reason !== 'supervisor_urgencia' && route.route === 'consulta' && consultation.medico_transferencia_humana === true && consultation.etapa === 'pronto_transferir_humano' && consultation.transferencia_humana_concluida !== true;
  const bookingConfirmationPending = route.route === 'consulta' && consultation.etapa === 'aguardando_confirmacao' && consultation.resumo_apresentado === true && explicitBookingConfirmation(context.message);
  let bookingEvaluated = false;
  const system = renderSystemPrompt(prompts[route.route], route.route, { name: context.name, state: route.route === 'consulta' ? consultation : exams, now: context.now });
  const transcript: TranscriptItem[] = [ ...context.history.slice(-12).map(m => ({ role: m.role, text: m.text })), { role: 'user', text: context.message } ];
  const tools: { name: string; description: string; parameters: Record<string, unknown> }[] = route.route === 'consulta' ? [toolDescription, doctorsTool, modeTool, insuranceTool, agendaTool, slotTool, patientStatusTool, patientTool, summaryTool, verifyInsuranceTool, doctorSpecialtiesTool, ...(effects ? [patientRegisterTool, bookTool] : []), ...(wtsEffects ? transferTools : [])] : [examSearchTool, examSelectTool, examModeTool, examInsuranceTool, examSummaryTool];
  if (knowledge) tools.push(...(route.route === 'consulta' ? ['pinecone_ocullare1', 'direcionar_especialidade_ocullare', 'consultar_comercial_ocullare'] : ['pinecone_ocullare', 'consultar_comercial_ocullare']).map(knowledgeTool));
  for (let i = 0; i < 8; i++) {
    let turn: AgentTurn;
    try { turn = await model.step({ system, transcript: structuredClone(transcript), tools }); }
    catch { return { status: 'blocked', reason: 'model_unavailable' }; }
    if (!turn || typeof turn !== 'object') return { status: 'blocked', reason: 'invalid_model_response' };
    if (turn.type === 'final') {
      if (typeof turn.text !== 'string' || !turn.text.trim()) return { status: 'blocked', reason: 'empty_model_response' };
      if (specialTransferPending) return { status: 'blocked', reason: 'human_transfer_not_completed' };
      if (bookingConfirmationPending && !bookingEvaluated) return { status: 'blocked', reason: 'booking_not_evaluated' };
      return { status: 'simulated', route: route.route, response: turn.text.trim(), consultation, exams };
    }
    if (turn.type !== 'tool' || !tools.some(t => t.name === turn.name)) return { status: 'blocked', reason: 'tool_not_available' };
    if (typeof turn.callId !== 'string' || !turn.callId || turn.callId.length > 256) return { status: 'blocked', reason: 'invalid_tool_call' };
    const args = turn.arguments;
    const keys = turn.name === summaryTool.name || turn.name === examSummaryTool.name || turn.name === bookTool.name ? [] : turn.name === patientRegisterTool.name ? ['nome', 'data_nascimento', 'cpf', 'telefone'] : turn.name === examSearchTool.name ? ['consulta', 'pagina'] : turn.name === agendaTool.name ? ['dtinicio_disponiveis', 'dtfim_disponiveis']
      : [Object.hasOwn(knowledgeAreas, turn.name) ? 'query' : Object.hasOwn(transferKinds, turn.name) ? 'resumo' : turn.name === modeTool.name || turn.name === examModeTool.name ? 'modalidade' : turn.name === patientStatusTool.name ? 'status' : turn.name === patientTool.name ? 'cpf' : turn.name === verifyInsuranceTool.name ? 'nome_convenio' : turn.name === doctorSpecialtiesTool.name ? 'medico' : 'selecao'];
    const values = args && typeof args === 'object' && !Array.isArray(args) ? args as Record<string, unknown> : {};
    if (!args || typeof args !== 'object' || Array.isArray(args) || Object.keys(args).length !== keys.length ||
        keys.some(key => key === 'pagina' ? typeof values[key] !== 'number' || !Number.isFinite(values[key]) : typeof values[key!] !== 'string' ||
          (!(values[key!] as string).trim() && turn.name !== patientRegisterTool.name) || (values[key!] as string).length > (key === 'resumo' ? 5000 : key === 'query' ? 4000 : 200))) {
      return { status: 'blocked', reason: 'invalid_tool_input' };
    }
    const value = keys.length ? values[keys[0]!] as string : '';
    if (route.route === 'consulta' && route.reason !== 'supervisor_urgencia' && [agendaTool.name, summaryTool.name, bookTool.name, 'atribuirAtendimento'].includes(turn.name) && !modalidadeValidada(consultation)) return questionMode();
    if (Object.hasOwn(knowledgeAreas, turn.name) && knowledge) {
      try {
        const documents = await knowledge.search(knowledgeAreas[turn.name]!, value);
        transcript.push({ role: 'tool', name: turn.name, callId: turn.callId, text: JSON.stringify(documents) });
      } catch { return { status: 'blocked', reason: 'knowledge_unavailable' }; }
      continue;
    }
    if (Object.hasOwn(transferKinds, turn.name) && wtsEffects) {
      if (turn.name === 'atribuirAtendimento' && consultation.transferencia_humana_concluida === true) {
        transcript.push({ role: 'tool', name: turn.name, callId: turn.callId, text: JSON.stringify({ sucesso: true, status: 'transferencia_ja_concluida' }) }); continue;
      }
      if (turn.name === 'atribuirAtendimento' && (consultation.medico_transferencia_humana !== true || consultation.etapa !== 'pronto_transferir_humano' || consultation.resumo_apresentado !== true)) {
        transcript.push({ role: 'tool', name: turn.name, callId: turn.callId, text: JSON.stringify({ sucesso: false, status: 'estado_invalido', mensagem: 'A transferência da agenda especial exige paciente e resumo prontos.' }) }); continue;
      }
      if (!context.messageId) return { status: 'blocked', reason: 'missing_effect_scope' };
      try { await wtsEffects.transfer(context.sessionId, value, transferKinds[turn.name]!, JSON.stringify([context.channel, context.sessionId, context.messageId])); }
      catch { return { status: 'blocked', reason: 'human_transfer_not_confirmed' }; }
      if (turn.name === 'atribuirAtendimento') { specialTransferPending = false; consultation.transferencia_humana_concluida = true; }
      transcript.push({ role: 'tool', name: turn.name, callId: turn.callId, text: JSON.stringify({ response: 'Pré agendamento registrado e atendimento transferido, envie a mensagem de confirmação para o paciente e avise que em breve sua colega dará sequencia.' }) }); continue;
    }
    if (turn.name === patientRegisterTool.name && effects) {
      const prepared = prepararCadastroPaciente(consultation, { nome: values.nome as string, data_nascimento: values.data_nascimento as string, cpf: values.cpf as string, telefone: values.telefone as string });
      let apiResult = { statusCode: 0, body: null as unknown };
      if (prepared.validacao_ok) { try { apiResult = await effects.registerPatient(prepared); } catch { return { status: 'blocked', reason: 'patient_registration_uncertain' }; } }
      const result = processarCadastroPaciente(prepared, apiResult); consultation = result.state;
      transcript.push({ role: 'tool', name: turn.name, callId: turn.callId, text: JSON.stringify(result.response) }); continue;
    }
    if (turn.name === bookTool.name && effects) {
      const prepared = prepararAgendamento(consultation, context.sessionId, explicitBookingConfirmation(context.message));
      let apiResult = { statusCode: 0, body: null as unknown };
      if (prepared.validacao_ok) { try { apiResult = await effects.bookConsultation(prepared); } catch { return { status: 'blocked', reason: 'booking_uncertain' }; } }
      const result = processarAgendamento(prepared, apiResult); consultation = result.state;
      bookingEvaluated = true;
      transcript.push({ role: 'tool', name: turn.name, callId: turn.callId, text: JSON.stringify(result.response) }); continue;
    }
    if (turn.name === verifyInsuranceTool.name || turn.name === doctorSpecialtiesTool.name) {
      const response = turn.name === verifyInsuranceTool.name ? await verificarConvenio(value, clinic) : await consultarEspecialidadesMedico(value, clinic);
      if (turn.name === doctorSpecialtiesTool.name && response.sucesso === true && !consultation.modalidade_declarada_paciente) {
        const specialty = informedSpecialty(context.message, response.especialidades);
        const doctor = response.medico as { medico_id?: unknown; nome?: unknown } | undefined;
        if (specialty && typeof doctor?.nome === 'string' && Number(doctor.medico_id) > 0) {
          const selected = await consultarEspecialidades(consultation, specialty, clinic);
          const doctors = Array.isArray(selected.response.medicos) ? selected.response.medicos as { medico_id?: unknown }[] : [];
          if (selected.response.sucesso === true && doctors.some(item => Number(item.medico_id) === Number(doctor.medico_id))) {
            const selectedDoctor = await consultarMedicos(selected.state, doctor.nome, clinic);
            if (selectedDoctor.response.sucesso === true && ['medico_selecionado', 'medico_selecionado_transferencia'].includes(String(selectedDoctor.response.status))) {
              consultation = selectedDoctor.state;
              consultation.modalidade = null; consultation.convenio = null;
              return questionMode();
            }
          }
        }
      }
      transcript.push({ role: 'tool', name: turn.name, callId: turn.callId, text: JSON.stringify(response) });
      continue;
    }
    if (route.route === 'exames') {
      if (turn.name === examSelectTool.name && !octConfirmado(value, exams, context.message, context.history)) {
        exams.oct_lateralidade_pendente = true;
        return done('Seu pedido indica OCT monocular ou para ambos os olhos? Se preferir, informe o nome exato do exame.');
      }
      const result = turn.name === examSearchTool.name ? await consultarExames(exams, value, values.pagina as number, clinic)
        : turn.name === examModeTool.name ? await definirModalidadeExame(exams, value, clinic)
        : turn.name === examInsuranceTool.name ? selecionarConvenioExame(exams, value)
        : turn.name === examSummaryTool.name ? prepararResumoExame(exams) : selecionarExames(exams, value);
      exams = result.state;
      if (turn.name === examSelectTool.name && result.response.sucesso === true && Array.isArray(exams.exames)) {
        exams.oct_variantes_confirmadas = exams.exames.map((item: any) => item?.exame_id).filter((id: unknown) => typeof id === 'number');
        delete exams.oct_lateralidade_pendente;
      }
      transcript.push({ role: 'tool', name: turn.name, callId: turn.callId, text: JSON.stringify(result.response) });
      continue;
    }
    if (turn.name === summaryTool.name && consultation.medico_transferencia_humana === true && consultation.transferencia_humana_concluida === true) {
      return done('Seu atendimento já foi encaminhado à equipe, que verificará as datas disponíveis.');
    }
    if (turn.name === modeTool.name) {
      const requested = ['1', 'particular'].includes(value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim()) ? 'particular'
        : ['2', 'convenio'].includes(value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim()) ? 'convenio' : null;
      if (!requested || consultation.modalidade_declarada_paciente !== requested) return questionMode();
    }
    const result = turn.name === toolDescription.name ? await consultarEspecialidades(consultation, value, clinic)
      : turn.name === doctorsTool.name ? await consultarMedicos(consultation, value, clinic)
      : turn.name === modeTool.name ? await definirModalidade(consultation, value, clinic)
      : turn.name === insuranceTool.name ? await consultarConvenios(consultation, value, clinic)
      : turn.name === agendaTool.name ? await consultarAgenda(consultation, value, values.dtfim_disponiveis as string, clinic, context.now)
      : turn.name === slotTool.name ? selecionarSlot(consultation, value)
      : turn.name === patientStatusTool.name ? definirStatusPaciente(consultation, value)
      : turn.name === patientTool.name ? await consultarPacienteCpf(consultation, value, clinic) : prepararResumoConsulta(consultation, context.now, context.contactPhone);
    if (turn.name === summaryTool.name && result.response.sucesso === true) {
      if (!wtsEffects) return { status: 'blocked', reason: 'summary_card_not_connected' };
      if (!context.messageId) return { status: 'blocked', reason: 'missing_effect_scope' };
      try { const card = await wtsEffects.createSummaryCard(context.sessionId, context.contactId, result.response, JSON.stringify([context.channel, context.sessionId, context.messageId]));
        if (card.statusCode < 200 || card.statusCode >= 300) return { status: 'blocked', reason: 'summary_card_not_confirmed' };
      } catch { return { status: 'blocked', reason: 'summary_card_not_confirmed' }; }
      if (result.response.status === 'resumo_transferencia_pronto') {
        const transferSummary = result.response.resumo_transferencia;
        const patientMessage = result.response.mensagem_paciente;
        if (result.response.transferir_agora !== true || result.response.cadastro_pendente !== false || typeof transferSummary !== 'string' || !transferSummary.trim()) return { status: 'blocked', reason: 'invalid_special_transfer_summary' };
        if (typeof patientMessage !== 'string' || !patientMessage.trim()) return { status: 'blocked', reason: 'invalid_special_transfer_message' };
        try { await wtsEffects.transfer(context.sessionId, transferSummary, 'agenda_especial', JSON.stringify([context.channel, context.sessionId, context.messageId])); }
        catch { return { status: 'blocked', reason: 'human_transfer_not_confirmed' }; }
        consultation = result.state;
        consultation.transferencia_humana_concluida = true;
        console.log('Ferramenta atribuirAtendimento: transferencia_confirmada');
        return done('Seu atendimento foi encaminhado à nossa equipe, que verificará as datas disponíveis para a profissional escolhida.');
      }
    }
    consultation = result.state;
    if (turn.name === modeTool.name && result.response.sucesso === true) {
      consultation.modalidade_confirmada_paciente = consultation.modalidade;
      delete consultation.modalidade_perguntada_paciente;
    }
    if (turn.name === doctorsTool.name && ['medico_selecionado', 'medico_selecionado_transferencia'].includes(String(result.response.status)) && !modalidadeValidada(consultation) && !consultation.modalidade_declarada_paciente) {
      consultation.modalidade = null; consultation.convenio = null;
      return questionMode();
    }
    transcript.push({ role: 'tool', name: turn.name, callId: turn.callId, text: JSON.stringify(result.response) });
  }
  return { status: 'blocked', reason: 'tool_iteration_limit' };
}
