import { PineconeKnowledge } from './pinecone.js';

const pineconeKey = process.env.PINECONE_API_KEY;
const openaiKey = process.env.OPENAI_API_KEY;
if (!pineconeKey || !openaiKey) throw new Error('Credenciais do Pinecone e da OpenAI são necessárias');
const knowledge = new PineconeKnowledge(pineconeKey, openaiKey, process.env.PINECONE_INDEX_NAME || 'baseocullare');
try {
  await knowledge.validate();
  console.log('Índice pronto e dimensões compatíveis.');
  for (const [area, query] of [['geral', 'Informações gerais da clínica'], ['direcionamento', 'Qual especialidade pode avaliar uma queixa ocular?'], ['comercial', 'Quais são as formas de pagamento?']] as const) {
    const documents = await knowledge.search(area, query);
    console.log(`${area}: ${documents.length} documentos encontrados.`);
  }
} catch (error) {
  console.error(`Verificação falhou: ${error instanceof Error ? error.message : 'erro desconhecido'}`);
  process.exitCode = 1;
}
