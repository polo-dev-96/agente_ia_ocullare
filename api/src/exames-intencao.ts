import type { ExamState } from './router.js';

const normalize = (message: string) => message.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();

export function examRebooking(message: string): boolean {
  const n = normalize(message);
  if (/\b(nao|nunca)\s+(quero|preciso|vou|desejo)\s+(reagendar|remarcar)\b|\b(ja reagendei|ja remarquei|foi reagendado|foi remarcado)\b/.test(n)) return false;
  return /\b(reagendar|reagendamento|reagende|reagendaram|remarcar|remarcacao|remarca|remarco|remarque)\b/.test(n)
    || /\b(mudar|alterar|trocar|adiar|antecipar)\b/.test(n) && /\b(data|dia|horario|hora|turno)\b/.test(n) && /\b(marcado|marcada|agendado|agendada|confirmado|confirmada|ja)\b/.test(n);
}

export function examHumanRequested(message: string): boolean {
  const n = normalize(message);
  if (/\b(?:se|caso)\s+(?:(?:eu|a gente)\s+)?(?:precisar|precise|quiser|queira|necessitar)\b|\bnao\s+(?:quero|desejo|preciso)\b[^,.!?\n]{0,30}\b(?:atendente|humano|humana|pessoa|equipe|recepcao)\b|\bsem\s+(?:atendente|humano|humana)\b|\bnao\s+(?:me\s+)?(?:transfira|transfere|transferir)\b/.test(n)) return false;
  const recipient = /\b(atendente|humano|humana|recepcionista|equipe|pessoa|alguem|recepcao)\b/.test(n);
  return /^(?:atendente|atendimento humano|humano|recepcao|atendente por favor)[.!?]*$/.test(n)
    || /\bme\s+(?:transfere|transfira|transferir)\b|^(?:transfere|transfira|transferir)\b/.test(n)
    || /\b(?:quero|preciso|prefiro|solicito|gostaria)\s+(?:(?:de|do|da|um|uma|o|a)\s+)*(?:atendente|atendimento humano|recepcao|pessoa)\b/.test(n)
    || recipient && /\b(falar|conversar|encaminhar|passar|passe|passa|resolver)\b/.test(n);
}

export function examHandoffConfirmed(state: ExamState): boolean {
  return state.transferencia_atendimento_exame_concluida === true || state.transferencia_pedido_exames_pendente === true || state.transferencia_reagendamento_concluida === true;
}

export function examHandoffAcknowledged(message: string): boolean {
  return /^(ok|okay|certo|sim|obrigad[oa]|eu aguardo|aguardo|vou aguardar|ta bom|tudo bem|beleza|entendi|perfeito|combinado)[.!]*$/.test(normalize(message));
}
