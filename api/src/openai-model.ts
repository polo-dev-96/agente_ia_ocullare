import type { AgentTurn, ModelAdapter, TranscriptItem } from './main-agent.js';
import { setTimeout as delay } from 'node:timers/promises';

/** Uma instância por turno. Apenas injetada em simulações; não é ativada pelo servidor. */
export class OpenAIResponsesModel implements ModelAdapter {
  private readonly items: unknown[] = [];
  private started = false;
  private pendingCall: string | null = null;
  private busy = false;
  constructor(private readonly apiKey: string, private readonly model: string, private readonly fetcher: typeof fetch,
    private readonly timeoutMs = 30000, private readonly maxBytes = 2097152) {
    if (!apiKey || apiKey !== apiKey.trim() || /[\r\n]/.test(apiKey) || !model || !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120000 ||
        !Number.isInteger(maxBytes) || maxBytes < 1 || maxBytes > 10000000) throw new Error('invalid_model_config');
  }
  async step(input: { system: string; transcript: TranscriptItem[]; tools: { name: string; description: string; parameters: Record<string, unknown> }[]; forceTool?: string }): Promise<AgentTurn> {
    if (this.busy) throw new Error('model_concurrent_use');
    this.busy = true;
    try {
      if (!this.started) {
        if (input.transcript.some(item => item.role === 'tool')) throw new Error('invalid_initial_transcript');
        for (const item of input.transcript) this.items.push({ role: item.role, content: item.text });
        this.started = true;
      } else {
        const last = input.transcript.at(-1);
        if (!this.pendingCall || last?.role !== 'tool' || last.callId !== this.pendingCall) throw new Error('invalid_tool_output');
        this.items.push({ type: 'function_call_output', call_id: this.pendingCall, output: last.text });
        this.pendingCall = null;
      }
      const body = JSON.stringify({ model: this.model, ...(this.model === 'gpt-6-luna' ? { reasoning: { effort: 'none' } } : {}), instructions: input.system, input: this.items, store: false, parallel_tool_calls: false,
        ...(input.forceTool ? { tool_choice: { type: 'function', name: input.forceTool } } : {}), tools: input.tools.map(tool => ({ type: 'function', name: tool.name, description: tool.description, parameters: tool.parameters, strict: true })) });
      const response = await this.request(body);
      if (!response.ok || !response.body) throw new Error('model_request_failed');
      const reader = response.body.getReader(); const chunks: Uint8Array[] = []; let size = 0;
      try {
        for (;;) { const { done, value } = await reader.read(); if (done) break; size += value.byteLength;
          if (size > this.maxBytes) throw new Error('model_response_too_large'); chunks.push(value); }
      } finally { await reader.cancel().catch(() => undefined); }
      let parsed: { status?: unknown; output?: unknown };
      try { parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new Error('invalid_model_response'); }
      if (parsed.status !== 'completed' || !Array.isArray(parsed.output)) throw new Error('incomplete_model_response');
      const output = parsed.output as Record<string, unknown>[];
      if (output.some(x => !x || typeof x !== 'object')) throw new Error('invalid_model_response');
      const calls = output.filter(x => x.type === 'function_call');
      if (calls.length > 1) throw new Error('multiple_tool_calls');
      this.items.push(...output);
      if (calls.length === 1) {
        const call = calls[0]!;
        if (typeof call.name !== 'string' || typeof call.call_id !== 'string' || !call.call_id || typeof call.arguments !== 'string' || call.arguments.length > 10000) throw new Error('invalid_tool_call');
        let args: unknown;
        try { args = JSON.parse(call.arguments); } catch { throw new Error('invalid_tool_arguments'); }
        this.pendingCall = call.call_id;
        return { type: 'tool', name: call.name, arguments: args, callId: call.call_id };
      }
      const texts: string[] = [];
      for (const item of output) if (item.type === 'message' && Array.isArray(item.content)) {
        for (const part of item.content as Record<string, unknown>[]) {
          if (part.type === 'refusal') throw new Error('model_refusal');
          if (part.type === 'output_text' && typeof part.text === 'string') texts.push(part.text);
        }
      }
      if (!texts.join('').trim()) throw new Error('empty_model_response');
      return { type: 'final', text: texts.join('').trim() };
    } finally { this.busy = false; }
  }

  /** Repete apenas a inferência, antes de devolver qualquer chamada de ferramenta. */
  private async request(body: string): Promise<Response> {
    for (let attempt = 0; ; attempt++) {
      try {
        const response = await this.fetcher('https://api.openai.com/v1/responses', {
          method: 'POST', redirect: 'error', signal: AbortSignal.timeout(this.timeoutMs),
          headers: { authorization: `Bearer ${this.apiKey}`, 'content-type': 'application/json' }, body
        });
        if (attempt > 0 || !(response.status === 408 || response.status === 429 || response.status >= 500)) return response;
        await response.body?.cancel().catch(() => undefined);
        console.log(`OpenAI: HTTP ${response.status}; repetindo inferência uma vez`);
      } catch (err) {
        if (attempt > 0 || !(err instanceof TypeError || err instanceof Error && ['TimeoutError', 'AbortError'].includes(err.name))) throw err;
        console.log('OpenAI: falha temporária de transporte; repetindo inferência uma vez');
      }
      await delay(500);
    }
  }
}
