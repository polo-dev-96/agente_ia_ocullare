import { prepareShadowPipeline, type PipelineInput, type MessageSource } from './shadow-pipeline.js';
import { simulateMainFlow, type MainResult, type ModelAdapter } from './main-agent.js';
import type { MediaProcessors } from './messages.js';
import type { SpecialtyApi } from './consultar-especialidades.js';
import type { AgentModule } from './prompts.js';
import type { ClinicEffects } from './clinic-effects.js';
import type { WtsConsultationEffects } from './wts-consultation-effects.js';
import type { KnowledgeRetriever } from './pinecone.js';
import type { Supervisor } from './supervisor.js';
import { examHandoffConfirmed } from './exames-intencao.js';

/** Recebimento -> preparação -> roteamento -> agente, somente em simulação. */
export async function simulateIncomingTurn(input: PipelineInput & { now: Date; history: { role: 'user' | 'assistant'; text: string }[] },
  deps: { source: MessageSource; media: MediaProcessors; prompts: Record<AgentModule, string>; model: ModelAdapter; clinic: SpecialtyApi; effects?: ClinicEffects; wtsEffects?: WtsConsultationEffects; knowledge?: KnowledgeRetriever; supervisor?: Supervisor }): Promise<MainResult> {
  const prepared = await prepareShadowPipeline(input, deps.source, deps.media);
  if (prepared.status === 'blocked') {
    const events = input.payloads as any[];
    const mediaEvent = (raw: any) => { const m = raw?.lastMessage, mime = typeof m?.file?.mimeType === 'string' ? m.file.mimeType.toLowerCase() : ''; return /^(image|imagem|audio|voice|ptt|document|documento)$/i.test(String(m?.type ?? '')) || /^(image\/|audio\/|application\/pdf)/.test(mime); };
    const valid = events.length > 0 && events.length <= 100 && events.every(raw => { const m = raw?.lastMessage, contact = raw?.contact; return raw?.sessionId === input.sessionId && typeof contact?.id === 'string' && !!contact.id.trim() && (!input.state.contactId || input.state.contactId === contact.id) && contact.id === events[0]?.contact?.id && typeof m?.id === 'string' && !!m.id && !input.processedIds.has(m.id) && typeof m.createdAt === 'string' && Number.isFinite(Date.parse(m.createdAt)) && (!input.marker || Date.parse(m.createdAt) >= Date.parse(input.marker.createdAt)); });
    if (['media_unavailable', 'unsupported_media', 'invalid_event'].includes(prepared.reason) && valid && events.some(mediaEvent)) {
      const hasText = events.some(raw => typeof raw.lastMessage?.text === 'string' && raw.lastMessage.text.trim());
      return { status: 'simulated', route: input.state.exams.ativo === true ? 'exames' : 'consulta', response: hasText ? 'Não consegui processar um arquivo da sua mensagem. Por favor, reenvie também as informações em texto para continuarmos.' : 'Não consegui ler ou ouvir o arquivo agora. Por favor, escreva a informação ou envie novamente mais tarde.', consultation: structuredClone(input.state.consultation), exams: structuredClone(input.state.exams) };
    }
    return { status: 'blocked', reason: prepared.reason };
  }
  if (prepared.status === 'ignored') return { status: 'blocked', reason: 'already_processed' };
  if (prepared.imageDescriptions.length || prepared.pdfDescriptions.length) {
    const description = [...prepared.imageDescriptions, ...prepared.pdfDescriptions].join('\n').trim();
    const documentName = prepared.pdfDescriptions.length && !prepared.imageDescriptions.length ? 'no PDF' : prepared.pdfDescriptions.length ? 'nos arquivos' : 'na imagem';
    const consultation = structuredClone(input.state.consultation), exams = structuredClone(input.state.exams);
    if (consultation.transferencia_urgencia_concluida === true) return { status: 'simulated', route: 'consulta', response: 'Seu atendimento já foi encaminhado para nossa equipe de urgência, que dará continuidade por aqui.', consultation, exams };
    const route = input.state.exams.ativo === true && input.state.exams.iniciado_explicitamente === true ? 'exames' : prepared.decision.route;
    if (route === 'exames' && examHandoffConfirmed(exams)) return { status: 'simulated', route, response: 'Seu atendimento já foi encaminhado para a equipe de exames, que dará continuidade por aqui.', consultation, exams };
    if (!description || /\bileg[ií]vel\b/i.test(description) || description.length > 2000) {
      return { status: 'simulated', route, response: 'Não consegui identificar o conteúdo do arquivo com segurança. Pode enviar outro arquivo mais legível ou escrever a informação?', consultation, exams, historyInput: prepared.text };
    }
    if (route === 'exames') {
      exams.imagem_exames_pendente = description;
      return { status: 'simulated', route, response: `Encontrei estas informações ${documentName}:\n\n${description}\n\nOs exames identificados estão corretos? Responda sim ou não.`, consultation, exams, historyInput: prepared.text };
    }
    return { status: 'simulated', route, response: `Pelo arquivo, identifiquei:\n\n${description}\n\nEssas informações estão corretas? Conte como posso ajudar com sua consulta.`, consultation, exams, historyInput: prepared.text };
  }
  const audioText = prepared.text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim().replace(/[.!?]+$/, '');
  const sensitiveStep = input.state.consultation.etapa === 'aguardando_confirmacao' || input.state.exams.etapa === 'aguardando_confirmacao_exame' || typeof input.state.exams.imagem_exames_pendente === 'string' || !!input.state.consultation.supervisor_troca_pendente;
  if (prepared.hasAudio && sensitiveStep && /^(sim|s|ok|okay|confirmo|confirmar|correto|esta correto|tudo certo|pode agendar|sim pode agendar|sim confirmo|confirmo o agendamento|quero confirmar)$/.test(audioText)) {
    return { status: 'simulated', route: input.state.exams.ativo === true ? 'exames' : 'consulta', response: 'Para confirmar com segurança, por favor escreva sua resposta aqui na conversa.', consultation: structuredClone(input.state.consultation), exams: structuredClone(input.state.exams), historyInput: prepared.text };
  }
  const first = input.payloads[0] as { contact: { id: string; name?: unknown; phonenumber?: unknown } };
  const result = await simulateMainFlow({ channel: input.channel, sessionId: input.sessionId, contactId: first.contact.id, messageId: prepared.marker.id,
    name: typeof first.contact.name === 'string' ? first.contact.name : '', contactPhone: typeof first.contact.phonenumber === 'string' ? first.contact.phonenumber : '', message: prepared.text,
    consultation: input.state.consultation, exams: input.state.exams, history: input.history, now: input.now }, deps.prompts, deps.model, deps.clinic, deps.effects, deps.wtsEffects, deps.knowledge, deps.supervisor);
  return result.status === 'simulated' && prepared.hasAudio ? { ...result, historyInput: prepared.text } : result;
}
