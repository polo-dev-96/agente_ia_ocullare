# Implantação da API Ocullare

A stack `ocullare-ia` roda na VPS 10.20.30.51 com PostgreSQL próprio, uma API HTTP na porta 3015 da rede interna e um worker compartilhado pelos canais habilitados. O PostgreSQL não publica porta no host. O Caddy na VPS 10.20.30.10 encaminha apenas as novas rotas para a API.

## 1. Preparar os arquivos na VPS

Copie a pasta `api` revisada para um diretório próprio, por exemplo `/opt/ocullare-ia/api`. A partir desse diretório:

```bash
umask 077
cp .env.production.example .env.production
chmod 600 .env.production
nano .env.production
```

Gere localmente na VPS senhas e segredos aleatórios independentes com `openssl rand -hex 32`. Preencha `POSTGRES_PASSWORD`, o segredo de entrada do Fixo e as credenciais das integrações. A credencial `WTS_API_TOKEN` é compartilhada pelos canais; botkey e número são específicos de cada canal. Use o valor completo da autenticação da API da clínica. Ative apenas `ENABLED_CHANNELS=fixo` na primeira implantação.

O worker resolve `ocullare.ippolo.com.br` diretamente para o Caddy interno em `OCULLARE_CADDY_IP=10.20.30.10`, por meio de `extra_hosts`. A URL da clínica continua HTTPS, com validação do certificado e encaminhamento à porta 8000. Essa configuração evita depender do caminho externo do domínio.

Nos webhooks que só aceitam URL, preencha `WEBHOOK_FIXO_PATH_SECRET` (e futuramente `WEBHOOK_MOVEL_PATH_SECRET`). Caso a plataforma permita cabeçalho personalizado, `WEBHOOK_FIXO_TOKEN` e `WEBHOOK_MOVEL_TOKEN` autenticam `x-webhook-token`. Guarde os segredos de URL em local protegido, com cuidado para evitar registro em logs de acesso. Não utilize o token de saída do WTS na URL.

Mantenha inicialmente `CAPTURE_WEBHOOKS=false` e `AGENT_WORKER_ENABLED=false`. Verifique que a porta privada 3015 está livre e que a VPS do Caddy pode acessá-la.

A rede Docker da stack usa a sub-rede configurável `AGENT_DOCKER_SUBNET`. O valor proposto é `172.30.240.0/24`, fora das bridges existentes `172.17.0.0/16`, `172.18.0.0/16` e `172.19.0.0/16` e da faixa VPN `172.19.19.0/24`. Confira as demais rotas e redes da VPS antes de adotá-lo. O endereço publicado para o Caddy continua sendo `10.20.30.51:3015`.

```bash
ip -4 route show table all
docker network ls -q | xargs -r docker network inspect --format '{{.Name}} {{range .IPAM.Config}}{{.Subnet}} {{end}}'
```

```bash
ss -lntp | grep ':3015'
docker compose --env-file .env.production -f compose.production.yaml config --quiet
docker compose --env-file .env.production -f compose.production.yaml build api
docker compose --env-file .env.production -f compose.production.yaml up -d
docker compose --env-file .env.production -f compose.production.yaml ps -a
curl -fsS http://10.20.30.51:3015/health/ready
```

A saúde inicial deve indicar `status=ok`, `captureEnabled=false` e `processingEnabled=false`. O serviço de migração deve encerrar com código 0. O volume `ocullare-ia_postgres_data` guarda os dados da nova aplicação.

Confira a rede criada com `docker network inspect ocullare-ia_default --format '{{range .IPAM.Config}}{{.Subnet}} {{end}}'`. Se a stack já tiver sido criada com a rede anterior, agende a interrupção somente dessa stack, execute `docker compose --env-file .env.production -f compose.production.yaml --profile atendimento down` sem apagar volumes e suba novamente os serviços com a sub-rede revisada.

## 2. Acrescentar a rota no Caddy

No bloco existente de `ocullare.ippolo.com.br`, acrescente o matcher abaixo antes do `handle` geral. As rotas atuais `/webhook/wts`, `/dashboard` e a aplicação da clínica permanecem com seus destinos atuais.

```caddy
@ocullare_ia path /webhooks/wts/fixo /webhooks/wts/fixo/* /webhooks/wts/movel /webhooks/wts/movel/*
handle @ocullare_ia {
    reverse_proxy 10.20.30.51:3015
}
```

Na VPS do Caddy, teste primeiro `curl -fsS http://10.20.30.51:3015/health/ready`. Valide o Caddyfile e recarregue pelo procedimento já utilizado nessa VPS. Exemplo para instalação gerenciada por systemd:

```bash
sudo caddy validate --config /etc/caddy/Caddyfile
sudo systemctl reload caddy
```

## 3. Iniciar o processamento

Depois de verificar as credenciais, habilite `AGENT_WORKER_ENABLED=true` mantendo a captura desativada:

```bash
docker compose --env-file .env.production -f compose.production.yaml --profile atendimento up -d
docker compose --env-file .env.production -f compose.production.yaml logs --tail=80 worker
curl -fsS http://10.20.30.51:3015/health/ready
```

A prontidão deve indicar `processingEnabled=true` quando o worker publicar seu heartbeat. Com o worker habilitado, os efeitos de cadastro, agendamento, cards, transferências e envios são reais. O isolamento da stack não cria uma base de homologação na API clínica.

Após a conferência, habilite `CAPTURE_WEBHOOKS=true` e execute novamente o comando `up -d` com o perfil. O worker retoma os eventos e envios pendentes ao reiniciar, respeitando os registros de idempotência. Resultados de escrita ou entrega incertos permanecem registrados para conciliação.

## 4. Configurar o WTS e validar

- Fixo por cabeçalho: `https://ocullare.ippolo.com.br/webhooks/wts/fixo`
- Móvel por cabeçalho: `https://ocullare.ippolo.com.br/webhooks/wts/movel`
- Fixo por URL: `https://ocullare.ippolo.com.br/webhooks/wts/fixo/<WEBHOOK_FIXO_PATH_SECRET>`
- Móvel por URL: `https://ocullare.ippolo.com.br/webhooks/wts/movel/<WEBHOOK_MOVEL_PATH_SECRET>`

Configure inicialmente o fluxo alternativo do Fixo. Teste a chegada do webhook (HTTP 202), resposta, transferência e manutenção de contexto. O caminho do Móvel fica indisponível até habilitá-lo e preencher botkey, número e autenticação correspondente.

Para acompanhar:

```bash
docker compose --env-file .env.production -f compose.production.yaml logs -f --tail=80 api worker
```

Os nomes históricos `test_delivery_sessions`, `test_delivery_results` e `test_chatbot_continuations` são reutilizados pelo processamento real na base PostgreSQL exclusiva de produção; não misture essa base com a base local de testes. A prontidão verifica banco e heartbeat do worker, enquanto os testes ponta a ponta confirmam as integrações.

## 5. Corte e retorno

Valide com a clínica os casos pendentes antes de redirecionar os fluxos em produção. Configure a política de retenção e backup do banco, bem como o acesso restrito à porta 3015 na rede interna do Caddy. Planeje a continuidade dos atendimentos iniciados no n8n.

Se for necessário retornar ao n8n, restaure as URLs e as configurações anteriores no WTS, desabilite a captura na configuração da nova API e pare o worker de forma controlada, preservando o banco e os registros de efeitos. Não repita automaticamente gravações ou envios com resultado incerto.

```bash
docker compose --env-file .env.production -f compose.production.yaml stop worker
docker compose --env-file .env.production -f compose.production.yaml up -d api
```
