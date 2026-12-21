import { prepareMessages, searchStart, type IncomingMessage, type MediaProcessors } from './messages.js';
import { decideShadow, type ShadowDecision, type ShadowSession } from './shadow-domain.js';
import type { Channel } from './config.js';

export interface MessageSource {
  /** Fonte remota deve retornar o marcador anterior e todos os IDs dos eventos de entrada. */
  requiresMarker: boolean;
  list(channel: Channel, sessionId: string, after: string, local: IncomingMessage[]): Promise<IncomingMessage[]>;
}
export interface ShadowMarker { id: string; createdAt: string }
export interface PipelineInput {
  channel: Channel;
  sessionId: string;
  payloads: unknown[];
  state: ShadowSession;
  marker: ShadowMarker | null;
  processedIds: Set<string>;
}
export type PipelineResult =
  | { status: 'blocked'; reason: string }
  | { status: 'ignored'; reason: 'already_processed' }
  | { status: 'routed'; decision: Extract<ShadowDecision, {status: 'routed'}>; text: string; imageDescriptions: string[]; pdfDescriptions: string[]; hasAudio: boolean; messages: IncomingMessage[]; marker: ShadowMarker };

const obj = (x: unknown): Record<string, unknown> | null => x !== null && typeof x === 'object' && !Array.isArray(x) ? x as Record<string, unknown> : null;

/** Pipeline em modo sombra. Não envia respostas e não executa ferramentas de escrita. */
export async function prepareShadowPipeline(input: PipelineInput, source: MessageSource, media: MediaProcessors): Promise<PipelineResult> {
  if (!input.payloads.length || input.payloads.length > 100) return { status: 'blocked', reason: 'invalid_batch' };
  let contactId = input.state.contactId;
  const local: IncomingMessage[] = [];
  for (const raw of input.payloads) {
    const event = obj(raw), contact = obj(event?.contact), message = obj(event?.lastMessage);
    if (!event || event.sessionId !== input.sessionId || !message || typeof message.id !== 'string' || !message.id) return { status: 'blocked', reason: 'invalid_event' };
    if (typeof contact?.id !== 'string' || !contact.id.trim()) return { status: 'blocked', reason: 'missing_contact' };
    if (contactId !== null && contact.id !== contactId) return { status: 'blocked', reason: 'contact_changed' };
    contactId = contact.id;
    if (typeof message.createdAt !== 'string' || !Number.isFinite(Date.parse(message.createdAt))) return { status: 'blocked', reason: 'invalid_date' };
    const file = obj(message.file);
    // O export do n8n usa TEXT como fallback para tipo ausente no buffer. Só aplicamos
    // aqui quando há texto e nenhuma indicação de arquivo, evitando classificar mídia como texto.
    const inferredText = message.type == null && !message.file && !message.fileId && typeof message.text === 'string' && Boolean(message.text.trim());
    const inferredFile = message.type == null && typeof file?.mimeType === 'string' && typeof file?.publicUrl === 'string';
    if (typeof message.type !== 'string' && !inferredText && !inferredFile) return { status: 'blocked', reason: 'invalid_event' };
    local.push({ id: message.id, type: inferredText ? 'TEXT' : inferredFile ? 'FILE' : message.type as string, createdAt: message.createdAt, text: typeof message.text === 'string' ? message.text : '',
      ...(file ? { details: { file: { mimeType: typeof file.mimeType === 'string' ? file.mimeType : undefined, publicUrl: typeof file.publicUrl === 'string' ? file.publicUrl : undefined } } } : {}) });
  }
  const start = searchStart(input.marker ? [...local, { ...input.marker, type: 'TEXT' }] : local, local[0]!.createdAt);
  let fetched: IncomingMessage[];
  try { fetched = await source.list(input.channel, input.sessionId, start, local); }
  catch { return { status: 'blocked', reason: 'message_source_unavailable' }; }
  if (!Array.isArray(fetched) || fetched.length > 1000 || fetched.some(m => !m || typeof m.id !== 'string' || !m.id || typeof m.createdAt !== 'string' || !Number.isFinite(Date.parse(m.createdAt)) || typeof m.type !== 'string')) return { status: 'blocked', reason: 'invalid_source_response' };
  const ids = new Set(fetched.map(m => m.id));
  if (local.some(m => !ids.has(m.id))) return { status: 'blocked', reason: 'incomplete_source_response' };
  if (source.requiresMarker && input.marker && !ids.has(input.marker.id)) return { status: 'blocked', reason: 'marker_missing' };
  const unseen = fetched.filter(m => !input.processedIds.has(m.id));
  if (!unseen.length && local.every(m => input.processedIds.has(m.id))) return { status: 'ignored', reason: 'already_processed' };
  if (input.marker && unseen.some(m => Date.parse(m.createdAt) < Date.parse(input.marker!.createdAt))) return { status: 'blocked', reason: 'late_message' };
  const prepared = await prepareMessages(unseen, media);
  if (!prepared.ok) return { status: 'blocked', reason: prepared.reason };
  const decision = decideShadow({ contact: { id: contactId }, lastMessage: { type: 'TEXT', text: prepared.text } }, input.state);
  if (decision.status !== 'routed') return decision;
  const byId = new Map(unseen.map(m => [m.id, m]));
  const selected = prepared.ids.map(id => byId.get(id)!);
  const last = selected.at(-1)!;
  return { status: 'routed', decision, text: prepared.text, imageDescriptions: prepared.imageDescriptions, pdfDescriptions: prepared.pdfDescriptions, hasAudio: prepared.hasAudio, messages: selected, marker: { id: last.id, createdAt: last.createdAt } };
}

export const localMessageSource: MessageSource = { requiresMarker: false, async list(_channel, _sessionId, _after, local) { return local; } };
const unavailable = async (): Promise<string> => { throw new Error('unavailable'); };
export const disabledMedia: MediaProcessors = { transcribe: unavailable, analyzeImage: unavailable, extractPdf: unavailable };
