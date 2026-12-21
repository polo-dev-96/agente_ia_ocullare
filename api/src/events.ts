import type { Channel } from './config.js';

export interface EventInput {
  channel: Channel;
  sessionId: string;
  messageId: string;
  payload: unknown;
}
export interface EventStore {
  accept(event: EventInput): Promise<'accepted' | 'duplicate'>;
  ready(): Promise<boolean>;
  workerReady?(): Promise<boolean>;
  close(): Promise<void>;
}

export function parseEvent(channel: Channel, body: unknown): EventInput | null {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const obj = body as Record<string, unknown>;
  const message = obj.lastMessage;
  const sessionId = obj.sessionId;
  if (typeof sessionId !== 'string' || !sessionId.trim() || sessionId.length > 256) return null;
  if (!message || typeof message !== 'object' || Array.isArray(message)) return null;
  const messageId = (message as Record<string, unknown>).id;
  if (typeof messageId !== 'string' || !messageId.trim() || messageId.length > 256) return null;
  return { channel, sessionId, messageId, payload: body };
}
