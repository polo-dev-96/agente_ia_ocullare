import { OpenAISupervisor } from './supervisor.js';

if (!process.env.OPENAI_API_KEY) throw new Error('OPENAI_API_KEY não configurada');
const supervisor = new OpenAISupervisor(process.env.OPENAI_API_KEY);
for (const message of ['Quero marcar OCT', 'Quero agendar com Dra Afra', 'Preciso de ajuda']) {
  const result = await supervisor.classify({ message, current: null, history: [] });
  console.log(JSON.stringify({ cenario: message, ...result }));
}
