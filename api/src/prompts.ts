import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

export type AgentModule = 'consulta' | 'exames';
export interface PromptContext { name: string; state: Record<string, unknown>; now: Date }

/** Apenas substituições conhecidas dos exports: não avalia expressões JavaScript. */
export function renderSystemPrompt(template: string, module: AgentModule, context: PromptContext): string {
  const name = context.name.trim();
  const first = name.split(' ')[0] ?? '';
  const format = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Manaus', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
  const parts = Object.fromEntries(format.formatToParts(context.now).map(p => [p.type, p.value]));
  const hour = Number(parts.hour);
  const greeting = hour >= 4 && hour < 12 ? 'Bom dia' : hour < 18 && hour >= 12 ? 'Boa tarde' : 'Boa noite';
  const time = `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}-04:00`;
  const text = template.startsWith('=') ? template.slice(1) : template;
  return text.replace(/\{\{[\s\S]*?\}\}/g, expression => {
    if (expression === '{{nome_do_medico}}') return expression; // Exemplo literal no próprio prompt.
    if (expression === '{{ $now }}') return time;
    if (expression.includes('$now.toFormat("HH")')) return greeting;
    if (expression === '{{ $json.estado_operacional }}' && module === 'consulta') return JSON.stringify(context.state);
    if (expression === '{{ $json.estado_exames_operacional }}' && module === 'exames') return JSON.stringify(context.state);
    if (expression.includes('$node["campos básicos"].json["nome_completo"]')) {
      if (expression.includes(' ? ", " + ')) return first ? `, ${first}` : '';
      return expression.includes('.split(') ? first : name;
    }
    throw new Error('unknown_prompt_expression');
  });
}
export async function loadSystemPrompt(module: AgentModule): Promise<string> {
  const filename = module === 'consulta' ? 'consultas.txt' : 'exames.txt';
  return readFile(fileURLToPath(new URL(`../prompts/${filename}`, import.meta.url)), 'utf8');
}
