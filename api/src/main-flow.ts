import { prepareShadowPipeline, type PipelineInput, type MessageSource } from './shadow-pipeline.js';
import { simulateMainFlow, type MainResult, type ModelAdapter } from './main-agent.js';
import type { MediaProcessors } from './messages.js';
import type { SpecialtyApi } from './consultar-especialidades.js';
import type { AgentModule } from './prompts.js';
import type { ClinicEffects } from './clinic-effects.js';
import type { WtsConsultationEffects } from './wts-consultation-effects.js';
import type { KnowledgeRetriever } from './pinecone.js';
import type { Supervisor } from './supervisor.js';

/** Recebimento -> preparação -> roteamento -> agente, somente em simulação. */
export async function simulateIncomingTurn(input: PipelineInput & { now: Date; history: { role: 'user' | 'assistant'; text: string }[] },
  deps: { source: MessageSource; media: MediaProcessors; prompts: Record<AgentModule, string>; model: ModelAdapter; clinic: SpecialtyApi; effects?: ClinicEffects; wtsEffects?: WtsConsultationEffects; knowledge?: KnowledgeRetriever; supervisor?: Supervisor }): Promise<MainResult> {
  const prepared = await prepareShadowPipeline(input, deps.source, deps.media);
  if (prepared.status === 'blocked') return { status: 'blocked', reason: prepared.reason };
  if (prepared.status === 'ignored') return { status: 'blocked', reason: 'already_processed' };
  const first = input.payloads[0] as { contact: { id: string; name?: unknown; phonenumber?: unknown } };
  return simulateMainFlow({ channel: input.channel, sessionId: input.sessionId, contactId: first.contact.id, messageId: prepared.marker.id,
    name: typeof first.contact.name === 'string' ? first.contact.name : '', contactPhone: typeof first.contact.phonenumber === 'string' ? first.contact.phonenumber : '', message: prepared.text,
    consultation: input.state.consultation, exams: input.state.exams, history: input.history, now: input.now }, deps.prompts, deps.model, deps.clinic, deps.effects, deps.wtsEffects, deps.knowledge, deps.supervisor);
}
