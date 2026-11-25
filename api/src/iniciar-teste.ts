// Inicializa o worker com o banco local do Compose, sem expor a senha no terminal.
if (!process.env.TEST_AGENT_DATABASE_URL) {
  const password = process.env.POSTGRES_PASSWORD;
  if (!password) throw new Error('POSTGRES_PASSWORD não configurada no .env');
  process.env.TEST_AGENT_DATABASE_URL = `postgresql://ocullare:${encodeURIComponent(password)}@127.0.0.1:55447/ocullare`;
}
await import('./test-agent-worker.js');
