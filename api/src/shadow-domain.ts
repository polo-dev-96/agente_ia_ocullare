import { routeMessage, type ConsultationState, type ExamState } from './router.js';
import { prepareMessages, type IncomingMessage, type MediaProcessors } from './messages.js';

export interface ShadowSession {
  contactId: string | null;
  consultation: ConsultationState;
  exams: ExamState;
}
export type ShadowDecision =
  | { status: 'blocked'; reason: 'invalid_event' | 'missing_contact' | 'contact_changed' | 'unsupported_media' | 'empty_text' | 'invalid_date' | 'batch_too_large' }
  | { status: 'routed'; route: 'consulta' | 'exames'; reason: string; nextSession: ShadowSession };

const object = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;

/** Simulação local de uma mensagem; nenhuma ação externa ou dado clínico é produzido. */
export function decideShadow(payload: unknown, state: ShadowSession): ShadowDecision {
  const event = object(payload);
  const contact = object(event?.contact);
  const message = object(event?.lastMessage);
  if (!event || !message) return { status: 'blocked', reason: 'invalid_event' };
  if (typeof contact?.id !== 'string' || !contact.id.trim()) return { status: 'blocked', reason: 'missing_contact' };
  if (state.contactId !== null && state.contactId !== contact.id) return { status: 'blocked', reason: 'contact_changed' };
  if (message.type !== 'TEXT') return { status: 'blocked', reason: 'unsupported_media' };
  if (typeof message.text !== 'string' || !message.text.trim()) return { status: 'blocked', reason: 'empty_text' };
  const decision = routeMessage(message.text, state.consultation, state.exams);
  // O nó n8n somente grava a trava quando persistir_trava_modulo é verdadeiro.
  const consultation = decision.persistLock ? decision.consultation : state.consultation;
  const switchedFromExams = decision.reason === 'troca_explicita_para_consulta' && decision.persistLock;
  const exams = decision.startExams || switchedFromExams ? decision.exams : state.exams;
  return {
    status: 'routed', route: decision.route, reason: decision.reason,
    nextSession: { contactId: contact.id, consultation, exams }
  };
}

/** Agrupa mensagens da mesma sessão; mídia continua bloqueada no worker de simulação. */
export async function decideShadowBatch(payloads: unknown[], state: ShadowSession): Promise<ShadowDecision> {
  if (!payloads.length) return { status: 'blocked', reason: 'invalid_event' };
  const messages: IncomingMessage[] = [];
  let contactId = state.contactId;
  for (const payload of payloads) {
    const event = object(payload);
    const contact = object(event?.contact);
    const message = object(event?.lastMessage);
    if (!event || !message || typeof message.id !== 'string' || !message.id) return { status: 'blocked', reason: 'invalid_event' };
    if (typeof contact?.id !== 'string' || !contact.id.trim()) return { status: 'blocked', reason: 'missing_contact' };
    if (contactId !== null && contactId !== contact.id) return { status: 'blocked', reason: 'contact_changed' };
    contactId = contact.id;
    if (message.type !== 'TEXT') return { status: 'blocked', reason: 'unsupported_media' };
    if (typeof message.createdAt !== 'string' || !Number.isFinite(Date.parse(message.createdAt))) return { status: 'blocked', reason: 'invalid_date' };
    messages.push({ id: message.id, type: 'TEXT', createdAt: message.createdAt, text: typeof message.text === 'string' ? message.text : '' });
  }
  const unavailable = async (): Promise<string> => { throw new Error('unavailable'); };
  const mockOnly: MediaProcessors = { transcribe: unavailable, analyzeImage: unavailable, extractPdf: unavailable };
  const prepared = await prepareMessages(messages, mockOnly);
  if (!prepared.ok) return { status: 'blocked', reason: prepared.reason === 'invalid_date' ? 'invalid_date' : 'empty_text' };
  return decideShadow({ contact: { id: contactId }, lastMessage: { type: 'TEXT', text: prepared.text } }, state);
}
