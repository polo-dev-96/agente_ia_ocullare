// Inicializa o worker com o banco local do Compose, sem expor a senha no terminal.
if (!process.env.TEST_AGENT_DATABASE_URL) {
  const password = process.env.POSTGRES_PASSWORD;
  if (!password) throw new Error('POSTGRES_PASSWORD não configurada no .env');
  const port = Number(process.env.TEST_AGENT_DATABASE_PORT || 55447);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('TEST_AGENT_DATABASE_PORT inválida');
  process.env.TEST_AGENT_DATABASE_URL = `postgresql://ocullare:${encodeURIComponent(password)}@127.0.0.1:${port}/ocullare`;
}
await import('./test-agent-worker.js');
