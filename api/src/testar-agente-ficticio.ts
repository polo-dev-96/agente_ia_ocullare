import { OpenAIResponsesModel } from './openai-model.js';
import { simulateMainFlow } from './main-agent.js';
import { loadSystemPrompt } from './prompts.js';

// Cenário isolado: nenhum webhook, dado de paciente ou serviço da clínica é usado.
const key = process.env.OPENAI_API_KEY;
if (!key) throw new Error('OPENAI_API_KEY não configurada');
const modelName = process.env.OPENAI_MODEL || 'gpt-4.1-mini';
const prompts = { consulta: await loadSystemPrompt('consulta'), exames: await loadSystemPrompt('exames') };
let specialtyCalls = 0;
const clinic = { async specialties() { specialtyCalls++; return { statusCode: 200, body: [{ id: 1, nome: 'Especialidade Fictícia' }] }; },
  async doctors() { return { statusCode: 200, body: [] }; } };
const model = new OpenAIResponsesModel(key, modelName, fetch);
const result = await simulateMainFlow({ channel: 'fixo', sessionId: 'sessao-ficticia', contactId: 'contato-ficticio', name: 'Pessoa Fictícia',
  message: 'Quero agendar uma consulta. Quais especialidades estão disponíveis?', consultation: { etapa: 'inicio' }, exams: {}, history: [], now: new Date() }, prompts, model, clinic);
if (result.status === 'blocked') { console.error(`Teste bloqueado: ${result.reason}`); process.exitCode = 1; }
else if (!specialtyCalls) { console.error('Teste inconclusivo: o agente não consultou a ferramenta de especialidades.'); process.exitCode = 1; }
else { console.log(`Teste concluído. Rota: ${result.route}; ferramenta de especialidades chamada.`); console.log(`Resposta para o cenário fictício: ${result.response}`); }
