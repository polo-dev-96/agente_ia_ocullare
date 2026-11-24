export type KnowledgeArea = 'geral' | 'direcionamento' | 'comercial';
export interface KnowledgeDocument { pageContent: string; metadata: Record<string, unknown> }
export interface KnowledgeRetriever { search(area: KnowledgeArea, query: string): Promise<KnowledgeDocument[]> }

/** Consulta somente leitura ao índice existente do n8n. */
export class PineconeKnowledge implements KnowledgeRetriever {
  private indexPromise?: Promise<{ host: string; dimension: number }>;
  constructor(private readonly pineconeKey: string, private readonly openaiKey: string,
    private readonly indexName: string, private readonly fetcher: typeof fetch = fetch) {
    if (!pineconeKey.trim() || !openaiKey.trim() || !/^[a-z0-9][a-z0-9-]*$/.test(indexName)) throw new Error('invalid_knowledge_configuration');
  }
  private async request(url: string, init: RequestInit): Promise<any> {
    const response = await this.fetcher(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(30000) });
    if (!response.ok || !response.body) throw new Error('knowledge_request_failed');
    const reader = response.body.getReader(); const chunks: Uint8Array[] = []; let size = 0;
    try {
      for (;;) { const { done, value } = await reader.read(); if (done) break; size += value.byteLength;
        if (size > 2 * 1024 * 1024) throw new Error('knowledge_response_too_large'); chunks.push(value); }
    } finally { await reader.cancel().catch(() => undefined); }
    try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new Error('invalid_knowledge_response'); }
  }
  private index(): Promise<{ host: string; dimension: number }> {
    if (!this.indexPromise) {
      this.indexPromise = (async () => {
        const data = await this.request(`https://api.pinecone.io/indexes/${this.indexName}`, { headers: { 'Api-Key': this.pineconeKey, 'X-Pinecone-Api-Version': '2025-10' } });
        if (data?.name !== this.indexName || typeof data.host !== 'string' || !/^[a-z0-9][a-z0-9.-]*\.pinecone\.io$/.test(data.host) || data.dimension !== 3072 || data.status?.ready !== true) throw new Error('invalid_pinecone_index');
        return { host: data.host as string, dimension: data.dimension as number };
      })().catch(error => { this.indexPromise = undefined; throw error; });
    }
    return this.indexPromise;
  }
  async validate(): Promise<void> { await this.index(); }
  async search(area: KnowledgeArea, query: string): Promise<KnowledgeDocument[]> {
    if (!['geral', 'direcionamento', 'comercial'].includes(area) || !query.trim() || query.length > 4000) throw new Error('invalid_knowledge_query');
    const index = await this.index();
    const embedding = await this.request('https://api.openai.com/v1/embeddings', { method: 'POST', headers: { authorization: `Bearer ${this.openaiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'text-embedding-3-large', input: query, encoding_format: 'float' }) });
    const vector = embedding?.data?.[0]?.embedding;
    if (!Array.isArray(vector) || vector.length !== index.dimension || vector.some((v: unknown) => typeof v !== 'number' || !Number.isFinite(v))) throw new Error('invalid_embedding');
    const data = await this.request(`https://${index.host}/query`, { method: 'POST', headers: { 'Api-Key': this.pineconeKey, 'X-Pinecone-Api-Version': '2025-10', 'content-type': 'application/json' },
      body: JSON.stringify({ namespace: area === 'geral' ? '' : area, vector, topK: 10, includeMetadata: true, includeValues: false }) });
    if (!Array.isArray(data?.matches)) throw new Error('invalid_knowledge_matches');
    return data.matches.map((match: any) => {
      if (!match?.metadata || typeof match.metadata !== 'object' || typeof match.metadata.text !== 'string') throw new Error('knowledge_document_missing_text');
      const { text, ...metadata } = match.metadata;
      return { pageContent: text as string, metadata };
    });
  }
}
