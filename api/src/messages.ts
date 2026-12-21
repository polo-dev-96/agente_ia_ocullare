export interface IncomingMessage {
  id: string;
  createdAt: string;
  type: string;
  text?: string;
  direction?: string;
  origin?: string;
  details?: { file?: { mimeType?: string; publicUrl?: string } };
}
export type MessageFailure = 'invalid_message' | 'invalid_date' | 'unsupported_media' | 'media_unavailable' | 'empty_content';
export type Prepared = { ok: true; text: string; image: string | null; imageDescriptions: string[]; pdfDescriptions: string[]; hasAudio: boolean; lastProcessedId: string; ids: string[] }
  | { ok: false; reason: MessageFailure; patientMessage: string };

export interface MediaProcessors {
  transcribe(file: { mimeType: string; publicUrl: string }): Promise<string>;
  analyzeImage(file: { mimeType: string; publicUrl: string }, prompt: string): Promise<string>;
  extractPdf(file: { mimeType: string; publicUrl: string }): Promise<string>;
}
const failure = (reason: MessageFailure): Prepared => ({ ok: false, reason,
  patientMessage: 'Não consegui ler esse conteúdo. Pode enviá-lo novamente ou escrever a informação em texto?' });

/** Deduplica por ID, ordena pela data e devolve somente mensagens posteriores ao marcador presente. */
export function orderPending(messages: IncomingMessage[], lastRepliedId?: string): IncomingMessage[] {
  const byId = new Map<string, IncomingMessage>();
  for (const message of messages) if (message.id) byId.set(message.id, message);
  const sorted = [...byId.values()].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
  const index = lastRepliedId ? sorted.findIndex(m => m.id === lastRepliedId) : -1;
  return index < 0 ? sorted : sorted.slice(index + 1);
}

export function searchStart(messages: IncomingMessage[], fallback: string): string {
  const dates = messages.map(m => Date.parse(m.createdAt)).filter(Number.isFinite);
  if (!dates.length) {
    if (!Number.isFinite(Date.parse(fallback))) throw new Error('invalid_date');
    return fallback; // O nó retorna dateMessage sem ajuste quando não há itens.
  }
  return new Date(Math.min(...dates) - 1000).toISOString();
}

/** As implementações de mídia devem garantir download seguro e limites antes de acessar URLs. */
export async function prepareMessages(messages: IncomingMessage[], media: MediaProcessors, lastRepliedId?: string): Promise<Prepared> {
  if (messages.some(m => !m || typeof m.id !== 'string' || !m.id || typeof m.type !== 'string')) return failure('invalid_message');
  if (messages.some(m => typeof m.createdAt !== 'string' || !Number.isFinite(Date.parse(m.createdAt)))) return failure('invalid_date');
  const pending = orderPending(messages, lastRepliedId);
  let text = '';
  let image: string | null = null;
  const imageDescriptions: string[] = [];
  const pdfDescriptions: string[] = [];
  let hasAudio = false;
  for (const message of pending) {
    let content: string;
    if (message.type === 'TEXT') {
      content = typeof message.text === 'string' ? message.text : '';
    } else {
      const file = message.details?.file;
      if (!file || typeof file.mimeType !== 'string' || typeof file.publicUrl !== 'string') return failure('unsupported_media');
      const input = { mimeType: file.mimeType.split(';')[0]!.trim().toLowerCase(), publicUrl: file.publicUrl };
      try {
        if (input.mimeType.startsWith('audio/')) { content = await media.transcribe(input); hasAudio = true; }
        else if (input.mimeType.startsWith('image/')) { content = await media.analyzeImage(input, 'O que tem nessa imagem?'); imageDescriptions.push(content); }
        else if (input.mimeType === 'application/pdf') { const description = await media.extractPdf(input); pdfDescriptions.push(description); content = `Conteudo de um PDF fornecido: ${description}`; }
        else return failure('unsupported_media');
      } catch { return failure('media_unavailable'); }
      if (typeof content !== 'string' || !content.trim()) return failure('media_unavailable');
      if (typeof message.text === 'string' && message.text.trim()) text += message.text.trim() + '\n';
    }
    const matches = content.match(/https?:\/\/[^\s]+/g);
    if (matches && !image) {
      image = matches[0] ?? null;
      text += content.replace(/https?:\/\/[^\s]+/g, '').trim() + '\n';
    } else text += content + '\n';
  }
  if (!text.trim()) return failure('empty_content');
  return { ok: true, text: text.trim(), image, imageDescriptions, pdfDescriptions, hasAudio, lastProcessedId: pending.at(-1)?.id ?? '', ids: pending.map(m => m.id) };
}
