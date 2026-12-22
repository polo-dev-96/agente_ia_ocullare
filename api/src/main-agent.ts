import { hasUrgentOcularSignal, routeMessage, type ConsultationState, type ExamState } from './router.js';
import { avisoRecessoHumano, renderSystemPrompt, type AgentModule } from './prompts.js';
import { consultarEspecialidades, type SpecialtyApi } from './consultar-especialidades.js';
import { consultarMedicos } from './consultar-medicos.js';
import { definirModalidade } from './definir-modalidade.js';
import { consultarConvenios } from './consultar-convenios.js';
import { selecionarSlot } from './selecionar-slot.js';
import { definirStatusPaciente } from './definir-status-paciente.js';
import { consultarPacienteCpf } from './consultar-paciente-cpf.js';
import { consultarAgenda } from './consultar-agenda.js';
import { formatarResumoConsulta, prepararResumoConsulta } from './preparar-resumo-consulta.js';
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
import { validarCadastrarPacienteExame, dadosExameFornecidos, pedidoMedicoDireto, dataExameDireto, prepararPreAgendamentoExame, resumoEncaminhamentoExame } from './exames-fluxo.js';
import { examHumanRequested, examRebooking, examHandoffConfirmed } from './exames-intencao.js';
import { confirmDocumentExams, multipleExams, pendingMultiplePrompt } from './exames-multiplos.js';

export interface MainContext { channel: Channel; sessionId: string; contactId: string; messageId?: string; contactPhone?: string; name: string; message: string;
  consultation: ConsultationState; exams: ExamState; history: { role: 'user' | 'assistant'; text: string }[]; now: Date }
export type AgentTurn = { type: 'final'; text: string } | { type: 'tool'; name: string; arguments: unknown; callId: string };
export type TranscriptItem = { role: 'user' | 'assistant' | 'tool'; text: string; name?: string; callId?: string };
export interface ModelAdapter {
  step(input: { system: string; transcript: TranscriptItem[]; tools: { name: string; description: string; parameters: Record<string, unknown> }[] }): Promise<AgentTurn>;
}
export type MainResult = { status: 'simulated'; route: AgentModule; response: string; consultation: ConsultationState; exams: ExamState; historyInput?: string }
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
const examPatientTool = { name: 'validar_cadastrar_paciente_exame', description: 'Valida os dados informados pelo paciente, consulta o CPF e cadastra somente se não localizado.',
  parameters: { type: 'object', properties: { nome: { type: 'string' }, cpf: { type: 'string' }, data_nascimento: { type: 'string' }, telefone: { type: 'string' } }, required: ['nome', 'cpf', 'data_nascimento', 'telefone'], additionalProperties: false } };
const examOrderTool = { name: 'definir_pedido_medico_exame', description: 'Registra se o paciente informou possuir pedido médico; somente na etapa de pedido médico.',
  parameters: { type: 'object', properties: { possui_pedido: { type: 'string', enum: ['sim', 'nao'] } }, required: ['possui_pedido'], additionalProperties: false } };
const examDateTool = { name: 'definir_data_preferencial_exame', description: 'Registra a data informada e prepara o resumo de pré-agendamento; não registra agendamento.',
  parameters: { type: 'object', properties: { data_preferencial: { type: 'string', description: 'Data informada pelo paciente em DD/MM/AAAA ou AAAA-MM-DD.' } }, required: ['data_preferencial'], additionalProperties: false } };
const examPrescheduleTool = { name: 'registrar_pre_agendamento_exame', description: 'Registra o pré-agendamento após resumo e confirmação explícita; executa card e encaminhamento somente após HTTP 201.',
  parameters: { type: 'object', properties: {}, required: [], additionalProperties: false } };
const verifyInsuranceTool = { name: 'verificar_convenio', description: 'Consulta se o convênio consta na lista; não confirma cobertura individual nem altera o estado.',
  parameters: { type: 'object', properties: { nome_convenio: { type: 'string', description: 'Nome do convênio informado pelo paciente.' } }, required: ['nome_convenio'], additionalProperties: false } };
const doctorSpecialtiesTool = { name: 'consultar_especialidades_medico', description: 'Consulta as especialidades oficiais do médico informado sem selecionar médico ou especialidade.',
  parameters: { type: 'object', properties: { medico: { type: 'string', description: 'Nome do médico informado pelo paciente.' } }, required: ['medico'], additionalProperties: false } };
const patientRegisterTool = { name: 'cadastrar_paciente', description: 'Cadastra paciente novo após consulta do CPF, com dados informados pelo paciente.',
  parameters: { type: 'object', properties: { nome: { type: 'string' }, data_nascimento: { type: 'string' }, cpf: { type: 'string' }, telefone: { type: 'string' } }, required: ['nome', 'data_nascimento', 'cpf', 'telefone'], additionalProperties: false } };
const bookTool = { name: 'agendar_consulta', description: 'Efetiva a consulta somente após apresentação do resumo e confirmação explícita do paciente.',
  parameters: { type: 'object', properties: {}, required: [], additionalProperties: false } };
const transferKinds: Record<string, ConsultationTransfer> = { atribuirConculta: 'consulta', atribuirAtendimento: 'agenda_especial', atribuirAtendimentoExame: 'exames', atribuirUrgencia: 'urgencia', atribuirUrgencia2: 'urgencia', atribuirReagendamento: 'reagendamento', atribuirSemPreferencia: 'sem_preferencia', atribuirLentesContato: 'lentes', atribuirCirurgia: 'cirurgia', atribuirAdministrativo: 'administrativo' };
const transferDescriptions: Record<string, string> = { atribuirConculta: 'Encaminha à equipe de consultas.', atribuirAtendimento: 'Encaminha agenda especial à equipe humana somente após resumo de transferência pronto.',
  atribuirUrgencia: 'Encaminha situação urgente à equipe responsável.', atribuirUrgencia2: 'Encaminha situação urgente à equipe responsável.', atribuirReagendamento: 'Encaminha solicitação de reagendamento.',
  atribuirSemPreferencia: 'Encaminha atendimento sem preferência profissional à equipe indicada.', atribuirLentesContato: 'Encaminha atendimento de lentes de contato.', atribuirCirurgia: 'Encaminha atendimento de cirurgia.', atribuirAdministrativo: 'Encaminha atendimento administrativo.', atribuirAtendimentoExame: 'Encaminha o atendimento à equipe humana de exames quando o paciente solicitar atendimento humano; não cria pré-agendamento.' };
const transferTools = Object.keys(transferKinds).filter(name => name !== 'atribuirAtendimentoExame').map(name => ({ name, description: transferDescriptions[name]!, parameters: { type: 'object',
  properties: { resumo: { type: 'string', description: 'Resumo do atendimento para a equipe humana.' } }, required: ['resumo'], additionalProperties: false } }));
const examTransferTool = { name: 'atribuirAtendimentoExame', description: transferDescriptions.atribuirAtendimentoExame!, parameters: { type: 'object', properties: { resumo: { type: 'string', description: 'Resumo do atendimento para a equipe de exames.' } }, required: ['resumo'], additionalProperties: false } };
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
  if (context.consultation.transferencia_urgencia_concluida === true) {
    const response = 'Seu atendimento já foi encaminhado para nossa equipe de urgência, que dará continuidade por aqui.';
    return { status: 'simulated', route: 'consulta', response: hasUrgentOcularSignal(context.message) ? `${response} Se houver sinais de risco à visão ou lesão grave, procure avaliação presencial imediata.` : response,
      consultation: structuredClone(context.consultation), exams: structuredClone(context.exams) };
  }
  const supervised = supervisor ? await supervisedRoute(supervisor, context.message, context.consultation, context.exams, context.history) : undefined;
  const route = supervised?.decision ?? routeMessage(context.message, context.consultation, context.exams);
  if (supervised) context = { ...context, message: supervised.message };
  const justSwitched = route.reason === 'supervisor_troca_confirmada';
  const priorityUrgency = route.reason === 'supervisor_urgencia' || route.reason === 'urgencia_prioritaria';
  if (justSwitched) { effects = undefined; wtsEffects = undefined; }
  let consultation = route.persistLock ? route.consultation : structuredClone(context.consultation);
  let exams = supervised || priorityUrgency || route.startExams || (route.reason === 'troca_explicita_para_consulta' && route.persistLock) ? route.exams : structuredClone(context.exams);
  const done = (response: string): MainResult => ({ status: 'simulated', route: route.route, response, consultation, exams });
  const recessNotice = avisoRecessoHumano(context.now);
  const humanReply = (response: string): MainResult => done(recessNotice ? `${response}\n\n${recessNotice}` : response);
  if (supervised?.reply) return done(supervised.reply);
  if (route.route === 'exames' && examHandoffConfirmed(exams)) return humanReply('Seu atendimento já foi encaminhado para a equipe de exames, que dará continuidade por aqui.');
  const humanExamRequest = route.route === 'exames' && examHumanRequested(context.message);
  const examConfirmation = /^(sim|s|ok|okay|confirmo|correto|esta correto|tudo certo)$/.test(context.message.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim().replace(/[.!]+$/, ''));
  const registerExam = async (): Promise<MainResult> => {
    const prepared = prepararPreAgendamentoExame(exams, examConfirmation && !justSwitched);
    if (!prepared.validacao_ok) return done('Ainda faltam dados ou confirmação para registrar o pré-agendamento.');
    if (!effects?.preScheduleExam) return done('Não consigo registrar o pré-agendamento neste momento.');
    const scope = JSON.stringify([context.channel, context.sessionId, prepared.payload]);
    let response; try { response = await effects.preScheduleExam(prepared.payload, JSON.stringify([context.channel, context.sessionId])); }
    catch { return { status: 'blocked', reason: 'exam_preschedule_uncertain' }; }
    if (response.statusCode !== 201) { exams.etapa = 'erro_pre_agendamento_exame'; exams.resumo_apresentado = false; return done('Não consegui registrar o pré-agendamento neste momento.'); }
    const body = response.body && typeof response.body === 'object' && !Array.isArray(response.body) ? response.body as Record<string, unknown> : {};
    Object.assign(exams, { pre_agendamento_criado: true, pre_agendamento: { id: Number(body.id) || null, status: body.status ?? 'aguardando_analise' }, resumo_apresentado: false, etapa: 'concluido_exame', ativo: false });
    if (wtsEffects?.createExamCard) { try { const card = await wtsEffects.createExamCard(context.sessionId, context.contactId, exams, scope); if (card.statusCode < 200 || card.statusCode >= 300) console.log('Card de exame: não confirmado'); } catch { console.log('Card de exame: não confirmado'); } }
    let transferred = false;
    const patient = exams.paciente as { nome?: unknown } | undefined, preferences = exams.preferencias as { data_preferencial?: unknown } | undefined;
    const examNames = Array.isArray(exams.exames) ? exams.exames.map((x: any) => String(x?.nome ?? '')).filter(Boolean).join(', ') : '';
    const transferSummary = `Pré-agendamento de exames registrado. Paciente: ${String(patient?.nome ?? '')}. Exames: ${examNames}. Modalidade: ${String(exams.modalidade ?? '')}. Data preferencial: ${String(preferences?.data_preferencial ?? '')}. Data e horário ainda não confirmados.`;
    if (wtsEffects) { try { await wtsEffects.transfer(context.sessionId, transferSummary, 'exames', scope); transferred = true; } catch { console.log('Encaminhamento de exame: não confirmado'); } }
    return humanReply(transferred ? 'Seu pré-agendamento foi registrado e encaminhado à equipe. A data e o horário ainda não estão confirmados.' : 'Seu pré-agendamento foi registrado. A data e o horário ainda não estão confirmados.');
  };
  if (route.route === 'exames' && examRebooking(context.message)) {
    if (!wtsEffects || !context.messageId) return done('Não consigo encaminhar sua solicitação de reagendamento agora. Tente novamente em instantes.');
    try { await wtsEffects.transfer(context.sessionId, 'Paciente solicita reagendamento de atendimento já marcado.', 'reagendamento', JSON.stringify([context.channel, context.sessionId, context.messageId])); }
    catch { return done('Não consegui encaminhar sua solicitação de reagendamento agora. Tente novamente em instantes.'); }
    exams.transferencia_reagendamento_concluida = true;
    return humanReply('Entendi! Encaminhei sua solicitação de reagendamento para nossa equipe. A nova data ainda não está confirmada.');
  }
  const pendingExamItems = (exams.selecao_multiplos_pendente as { itens?: { pedido?: unknown; pedido_original?: unknown; escolhido?: { nome?: unknown }; opcoes?: unknown[]; indisponivel?: boolean; incompleto?: boolean }[] } | undefined)?.itens;
  const unresolvedExam = Array.isArray(pendingExamItems) ? pendingExamItems.find(item => !item.escolhido) : undefined;
  const pendingNeedsHelp = !!unresolvedExam && (!Array.isArray(unresolvedExam.opcoes) || !unresolvedExam.opcoes.length || unresolvedExam.indisponivel === true || unresolvedExam.incompleto === true);
  const normalizedTeamRequest = context.message.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[.!?]+/g, '').trim();
  const requestExamTeam = /^(encaminhar|encaminha|encaminhe|encaminhar pedido|encaminhar para equipe|encaminhar para a equipe|falar com a equipe)$/.test(normalizedTeamRequest) || /\b(verificar|verifica|conferir|confere|checar|checa)\b.*\b(equipe|atendente|recepcao)\b/.test(normalizedTeamRequest) && !/\bnao\s+(?:quero|preciso|desejo)\b/.test(normalizedTeamRequest) || humanExamRequest;
  if (route.route === 'exames' && (humanExamRequest || pendingNeedsHelp && requestExamTeam)) {
    if (!wtsEffects || !context.messageId) return done('Não consegui encaminhar o pedido à equipe de exames agora. Os exames continuam guardados; tente novamente em instantes.');
    const summary = resumoEncaminhamentoExame(exams, { name: context.name, phone: context.contactPhone }, [...context.history.filter(entry => entry.role === 'user').map(entry => entry.text), context.message]);
    try { await wtsEffects.transfer(context.sessionId, summary, 'exames', JSON.stringify([context.channel, context.sessionId, context.messageId])); }
    catch { return done('Não consegui encaminhar o pedido à equipe de exames agora. Os exames continuam guardados; tente novamente em instantes.'); }
    if (pendingNeedsHelp) exams.transferencia_pedido_exames_pendente = true;
    exams.transferencia_atendimento_exame_concluida = true;
    return humanReply('Claro! 😊 Encaminhei seu atendimento para nossa equipe de exames, junto com as informações que você já compartilhou. A equipe dará continuidade por aqui. 💙');
  }
  if (route.route === 'exames' && typeof exams.imagem_exames_pendente === 'string') {
    const answer = context.message.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim().replace(/[.!]+$/, '');
    if (/^(sim|s|confirmo|correto|estao corretos)$/.test(answer)) {
      const description = exams.imagem_exames_pendente;
      delete exams.imagem_exames_pendente;
      const result = await confirmDocumentExams(description, exams, clinic, context.history, context.now);
      exams = result.state;
      return done(result.response);
    } else if (/^(nao|n|incorreto|nao estao corretos)$/.test(answer)) {
      delete exams.imagem_exames_pendente;
      return done('Tudo bem. Escreva os nomes dos exames que constam no pedido, por favor.');
    } else {
      delete exams.imagem_exames_pendente;
    }
  }
  const examMessage = context.message.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim().replace(/[.!]+$/, '');
  const listAtStart = route.route === 'exames' && exams.etapa === 'inicio_exames' && /^(2|exame|exames|quero (?:fazer |agendar )?exames?|preciso (?:fazer |agendar )?exames?)$/.test(examMessage);
  const activeExamList = exams.ultima_lista && typeof exams.ultima_lista === 'object' ? exams.ultima_lista as { tipo?: unknown; consulta?: unknown; pagina?: unknown; next?: unknown; previous?: unknown } : undefined;
  const nextPage = route.route === 'exames' && exams.etapa === 'aguardando_exame' && activeExamList?.tipo === 'exames' && /^(proxima|proxima pagina|mais exames|ver mais)$/.test(examMessage);
  const previousPage = route.route === 'exames' && exams.etapa === 'aguardando_exame' && activeExamList?.tipo === 'exames' && /^(anterior|pagina anterior|voltar pagina)$/.test(examMessage);
  if (listAtStart || nextPage || previousPage) {
    if (nextPage && !activeExamList?.next) return done('Esta já é a última página de exames. Escolha pelo número ou informe o nome do exame.');
    if (previousPage && !activeExamList?.previous) return done('Esta já é a primeira página de exames. Escolha pelo número ou informe o nome do exame.');
    const page = listAtStart ? 1 : Number(activeExamList?.pagina ?? 1) + (nextPage ? 1 : -1);
    const query = listAtStart ? 'LISTAR' : String(activeExamList?.consulta ?? 'LISTAR');
    const listed = await consultarExames(exams, query, page, clinic);
    if (listed.response.sucesso !== true) return done('Não consegui consultar a lista de exames agora. Tente novamente em instantes.');
    exams = listed.state;
    const options = listed.response.opcoes as { opcao: number; nome: string }[];
    if (!options.length) return done('Não encontrei exames nessa lista. Pode me informar o nome do exame que procura?');
    const navigation = [listed.response.tem_proxima ? '“próxima” para ver mais' : '', listed.response.tem_anterior ? '“anterior” para voltar' : ''].filter(Boolean).join(' ou ');
    return done(`Aqui estão os exames disponíveis (página ${page}):\n\n${options.map(option => `${option.opcao}. ${option.nome}`).join('\n')}\n\nEscolha pelo número ou informe o nome do exame. Para escolher mais de um da mesma página, envie os números separados por vírgula.${navigation ? ` Envie ${navigation}.` : ''}`);
  }
  if (route.route === 'exames' && (exams.selecao_multiplos_pendente || ['inicio_exames', 'aguardando_exame', 'aguardando_modalidade_exame'].includes(String(exams.etapa)) || /^(falta|faltou|esqueceu|incluir|inclua|adicionar|adicione|acrescentar|acrescente|tamb[eé]m (quero|preciso|falta))\b/i.test(context.message.trim()))) {
    const multiple = await multipleExams(context.message, exams, clinic, context.history, context.now);
    if (multiple) { exams = multiple.state; return done(multiple.response); }
  }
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
  if (route.route === 'exames' && !justSwitched) {
    if (exams.etapa === 'aguardando_cpf_exame') {
      if (exams.paciente && typeof exams.paciente === 'object' && (exams.paciente as { id?: unknown }).id) exams.etapa = 'aguardando_data_exame';
      else { exams.etapa = 'aguardando_dados_paciente_exame'; return done('Para continuar, envie nome completo, CPF, data de nascimento e telefone com DDD.'); }
    }
    const declared = modalidadeDeclarada(context.message, { ...exams, etapa: exams.etapa === 'aguardando_modalidade_exame' ? 'aguardando_modalidade' : String(exams.etapa ?? '') }, context.history);
    if (declared) exams.modalidade_declarada_paciente = declared;
    if (['aguardando_dados_paciente_exame', 'aguardando_pedido_medico_exame', 'aguardando_data_exame', 'aguardando_confirmacao_exame'].includes(String(exams.etapa)) && exams.modalidade_confirmada_paciente !== exams.modalidade) {
      exams.etapa = 'aguardando_modalidade_exame'; exams.modalidade_perguntada_paciente = true; exams.resumo_apresentado = false;
      return done('O atendimento do exame será particular ou por convênio?');
    }
    if (exams.etapa === 'aguardando_pedido_medico_exame') { const result = pedidoMedicoDireto(exams, context.message); exams = result.state; return done(result.output); }
    if (exams.etapa === 'aguardando_data_exame') { const result = dataExameDireto(exams, context.message, context.now); exams = result.state; return done(result.output); }
    if (exams.etapa === 'aguardando_confirmacao_exame' && exams.resumo_apresentado === true && examConfirmation) return registerExam();
  }
  const questionMode = () => {
    consultation.modalidade_perguntada_paciente = true;
    consultation.etapa = consultation.medico_transferencia_humana === true ? 'aguardando_modalidade_transferencia' : 'aguardando_modalidade';
    consultation.resumo_apresentado = false;
    return done('O atendimento será particular ou por convênio?');
  };
  if (route.route === 'consulta' && !priorityUrgency) {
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
  if (route.route === 'consulta' && consultation.medico_transferencia_humana !== true && !justSwitched && !priorityUrgency) {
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
          return done(formatarResumoConsulta(summary.response.resumo as Record<string, unknown>));
        }
      }
    }
  }
  let specialTransferPending = !justSwitched && !priorityUrgency && route.route === 'consulta' && consultation.medico_transferencia_humana === true && consultation.etapa === 'pronto_transferir_humano' && consultation.transferencia_humana_concluida !== true;
  const bookingConfirmationPending = route.route === 'consulta' && consultation.etapa === 'aguardando_confirmacao' && consultation.resumo_apresentado === true && explicitBookingConfirmation(context.message);
  let bookingEvaluated = false;
  let urgentTransferConfirmed = false;
  const urgentTransferFallback = () => done('Entendo sua preocupação. Encaminhei seu atendimento com prioridade para nossa equipe de urgência. Caso os sintomas exijam avaliação imediata, procure atendimento presencial de urgência sem demora.');
  const system = renderSystemPrompt(prompts[route.route], route.route, { name: context.name, state: route.route === 'consulta' ? consultation : exams, now: context.now });
  const transcript: TranscriptItem[] = [ ...context.history.slice(-12).map(m => ({ role: m.role, text: m.text })), { role: 'user', text: context.message } ];
  const tools: { name: string; description: string; parameters: Record<string, unknown> }[] = route.route === 'consulta' ? [toolDescription, doctorsTool, modeTool, insuranceTool, agendaTool, slotTool, patientStatusTool, patientTool, summaryTool, verifyInsuranceTool, doctorSpecialtiesTool, ...(effects ? [patientRegisterTool, bookTool] : []), ...(wtsEffects ? transferTools : [])] : [examSearchTool, examSelectTool, examModeTool, examInsuranceTool, examSummaryTool, examPatientTool, examOrderTool, examDateTool, ...(effects?.preScheduleExam ? [examPrescheduleTool] : []), ...(wtsEffects ? [examTransferTool] : [])];
  if (knowledge) tools.push(...(route.route === 'consulta' ? ['pinecone_ocullare1', 'direcionar_especialidade_ocullare', 'consultar_comercial_ocullare'] : ['pinecone_ocullare', 'consultar_comercial_ocullare']).map(knowledgeTool));
  for (let i = 0; i < 8; i++) {
    let turn: AgentTurn;
    try { turn = await model.step({ system, transcript: structuredClone(transcript), tools }); }
    catch { return urgentTransferConfirmed ? urgentTransferFallback() : { status: 'blocked', reason: 'model_unavailable' }; }
    if (!turn || typeof turn !== 'object') return urgentTransferConfirmed ? urgentTransferFallback() : { status: 'blocked', reason: 'invalid_model_response' };
    if (turn.type === 'final') {
      if (typeof turn.text !== 'string' || !turn.text.trim()) return urgentTransferConfirmed ? urgentTransferFallback() : { status: 'blocked', reason: 'empty_model_response' };
      if (urgentTransferConfirmed) return done(turn.text.trim());
      if (specialTransferPending) return { status: 'blocked', reason: 'human_transfer_not_completed' };
      if (bookingConfirmationPending && !bookingEvaluated) return { status: 'blocked', reason: 'booking_not_evaluated' };
      return { status: 'simulated', route: route.route, response: turn.text.trim(), consultation, exams };
    }
    if (urgentTransferConfirmed) return urgentTransferFallback();
    if (turn.type !== 'tool' || !tools.some(t => t.name === turn.name)) return { status: 'blocked', reason: 'tool_not_available' };
    if (typeof turn.callId !== 'string' || !turn.callId || turn.callId.length > 256) return { status: 'blocked', reason: 'invalid_tool_call' };
    const args = turn.arguments;
    const keys = turn.name === summaryTool.name || turn.name === examSummaryTool.name || turn.name === bookTool.name || turn.name === examPrescheduleTool.name ? [] : turn.name === patientRegisterTool.name || turn.name === examPatientTool.name ? ['nome', 'data_nascimento', 'cpf', 'telefone'] : turn.name === examSearchTool.name ? ['consulta', 'pagina'] : turn.name === agendaTool.name ? ['dtinicio_disponiveis', 'dtfim_disponiveis']
      : [Object.hasOwn(knowledgeAreas, turn.name) ? 'query' : Object.hasOwn(transferKinds, turn.name) ? 'resumo' : turn.name === examOrderTool.name ? 'possui_pedido' : turn.name === examDateTool.name ? 'data_preferencial' : turn.name === modeTool.name || turn.name === examModeTool.name ? 'modalidade' : turn.name === patientStatusTool.name ? 'status' : turn.name === patientTool.name ? 'cpf' : turn.name === verifyInsuranceTool.name ? 'nome_convenio' : turn.name === doctorSpecialtiesTool.name ? 'medico' : 'selecao'];
    const values = args && typeof args === 'object' && !Array.isArray(args) ? args as Record<string, unknown> : {};
    if (!args || typeof args !== 'object' || Array.isArray(args) || Object.keys(args).length !== keys.length ||
        keys.some(key => key === 'pagina' ? typeof values[key] !== 'number' || !Number.isFinite(values[key]) : typeof values[key!] !== 'string' ||
          (!(values[key!] as string).trim() && turn.name !== patientRegisterTool.name && turn.name !== examPatientTool.name) || (values[key!] as string).length > (key === 'resumo' ? 5000 : key === 'query' ? 4000 : 200))) {
      return { status: 'blocked', reason: 'invalid_tool_input' };
    }
    const value = keys.length ? values[keys[0]!] as string : '';
    if (turn.name === examPrescheduleTool.name) return registerExam();
    if (turn.name === examOrderTool.name || turn.name === examDateTool.name) {
      const expected = turn.name === examOrderTool.name ? 'aguardando_pedido_medico_exame' : 'aguardando_data_exame';
      if (exams.etapa !== expected || value.trim().toLowerCase() !== context.message.trim().toLowerCase()) {
        transcript.push({ role: 'tool', name: turn.name, callId: turn.callId, text: JSON.stringify({ sucesso: false, status: 'entrada_ou_etapa_invalida' }) }); continue;
      }
      const result = turn.name === examOrderTool.name ? pedidoMedicoDireto(exams, value) : dataExameDireto(exams, value, context.now);
      exams = result.state; return done(result.output);
    }
    if (route.route === 'consulta' && !priorityUrgency && [agendaTool.name, summaryTool.name, bookTool.name, 'atribuirAtendimento'].includes(turn.name) && !modalidadeValidada(consultation)) return questionMode();
    if (Object.hasOwn(knowledgeAreas, turn.name) && knowledge) {
      try {
        const documents = await knowledge.search(knowledgeAreas[turn.name]!, value);
        transcript.push({ role: 'tool', name: turn.name, callId: turn.callId, text: JSON.stringify(documents) });
      } catch { return { status: 'blocked', reason: 'knowledge_unavailable' }; }
      continue;
    }
    if (Object.hasOwn(transferKinds, turn.name) && wtsEffects) {
      if (turn.name === 'atribuirAtendimentoExame') {
        return done('Se desejar falar com a equipe de exames, é só me avisar.');
      }
      if (turn.name === 'atribuirAtendimento' && consultation.transferencia_humana_concluida === true) {
        transcript.push({ role: 'tool', name: turn.name, callId: turn.callId, text: JSON.stringify({ sucesso: true, status: 'transferencia_ja_concluida' }) }); continue;
      }
      if (turn.name === 'atribuirAtendimento' && (consultation.medico_transferencia_humana !== true || consultation.etapa !== 'pronto_transferir_humano' || consultation.resumo_apresentado !== true)) {
        transcript.push({ role: 'tool', name: turn.name, callId: turn.callId, text: JSON.stringify({ sucesso: false, status: 'estado_invalido', mensagem: 'A transferência da agenda especial exige paciente e resumo prontos.' }) }); continue;
      }
      if (!context.messageId) return { status: 'blocked', reason: 'missing_effect_scope' };
      try { await wtsEffects.transfer(context.sessionId, value, transferKinds[turn.name]!, JSON.stringify([context.channel, context.sessionId, context.messageId])); }
      catch {
        if (transferKinds[turn.name] === 'urgencia') return done('Entendo sua preocupação. Não consegui confirmar o encaminhamento automático para nossa equipe de urgência neste momento. Procure avaliação médica presencial de urgência sem demora.');
        return { status: 'blocked', reason: 'human_transfer_not_confirmed' };
      }
      if (transferKinds[turn.name] === 'urgencia') {
        urgentTransferConfirmed = true;
        consultation.transferencia_urgencia_concluida = true;
        tools.length = 0;
        transcript.push({ role: 'tool', name: turn.name, callId: turn.callId, text: JSON.stringify({ response: 'Encaminhamento confirmado para a equipe de urgência da Ocullare. Acolha e informe o encaminhamento conforme o gate de urgência, incluindo a orientação de avaliação imediata quando necessária. Nenhum agendamento foi registrado.' }) });
        continue;
      }
      if (turn.name === 'atribuirAtendimento') { specialTransferPending = false; consultation.transferencia_humana_concluida = true; }
      transcript.push({ role: 'tool', name: turn.name, callId: turn.callId, text: JSON.stringify({ response: recessNotice ? `Encaminhamento confirmado. Informe o encaminhamento e o comunicado de recesso ao paciente: ${recessNotice}` : 'Pré agendamento registrado e atendimento transferido, envie a mensagem de confirmação para o paciente e avise que em breve sua colega dará sequencia.' }) }); continue;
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
      if (exams.selecao_multiplos_pendente) return done(pendingMultiplePrompt(exams));
      if (turn.name === examModeTool.name) {
        const requested = value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
        const mode = ['particular', '1'].includes(requested) ? 'particular' : ['convenio', '2'].includes(requested) ? 'convenio' : null;
        if (!mode || exams.modalidade_declarada_paciente !== mode) { exams.etapa = 'aguardando_modalidade_exame'; exams.modalidade_perguntada_paciente = true; return done('O atendimento do exame será particular ou por convênio?'); }
      }
      if ([examPatientTool.name, examSummaryTool.name].includes(turn.name) && exams.modalidade_confirmada_paciente !== exams.modalidade) {
        exams.etapa = 'aguardando_modalidade_exame'; exams.modalidade_perguntada_paciente = true;
        return done('O atendimento do exame será particular ou por convênio?');
      }
      if (turn.name === examPatientTool.name) {
        const input = { nome: values.nome as string, cpf: values.cpf as string, data_nascimento: values.data_nascimento as string, telefone: values.telefone as string };
        if (!dadosExameFornecidos(input, [...context.history.filter(item => item.role === 'user').map(item => item.text), context.message])) {
          transcript.push({ role: 'tool', name: turn.name, callId: turn.callId, text: JSON.stringify({ sucesso: false, status: 'dados_nao_informados', mensagem: 'Solicite ao paciente os dados que ainda não foram informados.' }) });
          continue;
        }
        let result;
        try { result = await validarCadastrarPacienteExame(exams, input, clinic, effects, context.now); }
        catch { return { status: 'blocked', reason: 'patient_registration_uncertain' }; }
        exams = result.state;
        if (result.response.sucesso === true) return done('Você possui pedido médico para este(s) exame(s)? Pode responder sim ou não.');
        transcript.push({ role: 'tool', name: turn.name, callId: turn.callId, text: JSON.stringify(result.response) });
        continue;
      }
      if (turn.name === examSelectTool.name && !octConfirmado(value, exams, context.message, context.history)) {
        exams.oct_lateralidade_pendente = true;
        return done('Seu pedido indica OCT monocular ou para ambos os olhos? Se preferir, informe o nome exato do exame.');
      }
      if (turn.name === examSelectTool.name && Array.isArray(exams.exames) && exams.exames.length && !/\b(substituir|trocar|remover|retirar)\b/i.test(context.message)) {
        const selection = selecionarExames(exams, value);
        const chosen = Array.isArray(selection.state.exames) ? selection.state.exames : [];
        if (selection.response.sucesso === true && exams.exames.some((item: any) => !chosen.some((next: any) => Number(next?.exame_id) === Number(item?.exame_id)))) return done('Essa escolha substituiria exames já selecionados. Para acrescentar outro exame, diga “adicionar” seguido do nome completo.');
      }
      const result = turn.name === examSearchTool.name ? await consultarExames(exams, value, values.pagina as number, clinic)
        : turn.name === examModeTool.name ? await definirModalidadeExame(exams, value, clinic)
        : turn.name === examInsuranceTool.name ? selecionarConvenioExame(exams, value)
        : turn.name === examSummaryTool.name ? prepararResumoExame(exams) : selecionarExames(exams, value);
      exams = result.state;
      if (turn.name === examModeTool.name && result.response.sucesso === true) { exams.modalidade_confirmada_paciente = exams.modalidade; delete exams.modalidade_perguntada_paciente; }
      if (turn.name === examSelectTool.name && result.response.sucesso === true && Array.isArray(exams.exames)) {
        exams.oct_variantes_confirmadas = exams.exames.map((item: any) => item?.exame_id).filter((id: unknown) => typeof id === 'number');
        delete exams.oct_lateralidade_pendente;
        exams.modalidade_perguntada_paciente = true;
        return done(`Selecionei: ${exams.exames.map((item: any) => String(item.nome ?? '')).join(', ')}. O atendimento será particular ou por convênio?`);
      }
      transcript.push({ role: 'tool', name: turn.name, callId: turn.callId, text: JSON.stringify(result.response) });
      continue;
    }
    if (turn.name === summaryTool.name && consultation.medico_transferencia_humana === true && consultation.transferencia_humana_concluida === true) {
      return humanReply('Seu atendimento já foi encaminhado à equipe, que verificará as datas disponíveis.');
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
        return humanReply('Seu atendimento foi encaminhado à nossa equipe, que verificará as datas disponíveis para a profissional escolhida.');
      }
      consultation = result.state;
      return done(formatarResumoConsulta(result.response.resumo as Record<string, unknown>));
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
