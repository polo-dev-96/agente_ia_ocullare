# Teste do webhook fixo com ngrok

**Atualização:** a instância alternativa usa agora um segredo temporário no caminho para permitir o teste de envio. Consulte o README e use a URL protegida fornecida na sessão; a rota sem o segredo retorna 401. As orientações abaixo descrevem a configuração inicial e precisam ser adaptadas ao `compose.ngrok-test.yaml`.

O ngrok fornece uma URL HTTPS pública que encaminha chamadas para a API local. Ele não implementa o atendimento nem autentica automaticamente quem chama a URL. Esta etapa deve usar dados fictícios e ambiente separado do canal da clínica.

## Preparar a API

1. No arquivo `api/.env`, defina `ENABLED_CHANNELS=fixo` e substitua `POSTGRES_PASSWORD=change_me` por uma senha de desenvolvimento forte, usando letras e números. Para uso local sem Docker, configure também `DATABASE_URL` com a mesma senha. O Compose monta a URL do banco a partir de `POSTGRES_PASSWORD`.
2. Mantenha `CAPTURE_WEBHOOKS=false` no primeiro teste. Isso impede que o endpoint registre eventos enquanto se confirma o encaminhamento.
3. No PowerShell, na pasta `C:\agente_ia_ocullare\api`, execute:

   ```powershell
   docker compose up --build
   ```

4. Em outro terminal, confira `http://127.0.0.1:3000/health/live` e `http://127.0.0.1:3000/health/ready`. `ready` confirma banco/tabela, não que o atendimento esteja pronto.

Caso o Docker Desktop ou a conta ngrok não estejam ativos, inicie-os antes. Não envie senhas ou tokens no chat, na URL ou nos comandos compartilhados.

## Abrir o túnel

Em outro PowerShell:

```powershell
ngrok http 127.0.0.1:3000
```

O ngrok mostrará uma URL HTTPS pública. A rota do fixo será:

```text
https://<endereco-gerado-pelo-ngrok>/webhooks/wts/fixo
```

O endereço pode mudar ao reiniciar o túnel, conforme a configuração da conta. Mantenha o terminal aberto durante o teste. Use o endereço explícito `127.0.0.1`: nesta máquina `localhost` também foi resolvido para IPv6, que apontou a outro serviço. A porta publicada pelo Compose continua restrita ao computador; o túnel faz o encaminhamento.

## Verificar sem dados reais

Com `CAPTURE_WEBHOOKS=false`, faça um POST fictício sem credencial para a rota pública. A resposta esperada é HTTP 401; ela demonstra que uma chamada sem token não pode registrar evento. Exemplo: substitua apenas o endereço do ngrok:

```powershell
$ngrokTesteUrl = 'https://<endereco-gerado-pelo-ngrok>/webhooks/wts/fixo'
$eventoFicticio = '{"sessionId":"sessao-ficticia","contact":{"id":"contato-ficticio"},"lastMessage":{"id":"mensagem-ficticia","createdAt":"2026-01-01T00:00:00Z","type":"TEXT","text":"Olá"}}'
Invoke-WebRequest -Method POST -Uri $ngrokTesteUrl -ContentType 'application/json' -Body $eventoFicticio -SkipHttpErrorCheck | Select-Object StatusCode
```

O comando `-SkipHttpErrorCheck` requer PowerShell 7. No Windows PowerShell 5.1, use um cliente HTTP equivalente e confira o status 401. A verificação local com token correto pode ser executada sem túnel usando `node --env-file=.env dist/verificar-fixo.js` após `npm run build`; ela usa memória e não acessa o wts.chat nem o banco.

Uma resposta 503 `capture_disabled` após autenticação válida é esperada enquanto a captura estiver desligada. Não colocar o token no endereço público. Ainda é necessário verificar se o wts.chat permite enviar o cabeçalho `x-webhook-token` no webhook. Se não permitir, definir proteção de entrada compatível, por exemplo validação de assinatura ou restrição de origem comprovada no provedor/proxy, antes de aceitar eventos reais. Acrescentar o cabeçalho automaticamente a todas as requisições pelo ngrok, sem outra autenticação, não autentica o remetente.

O inspetor local do ngrok pode armazenar corpos e cabeçalhos das requisições; use apenas dados fictícios e confira a configuração de inspeção/retenção antes de qualquer tráfego com dados pessoais.

## Limitações atuais

- `202 accepted` indica registro durável, não que a API respondeu o paciente.
- A captura vem desativada por padrão. O worker é somente de simulação e não envia respostas.
- A plataforma documenta `Authorization: Bearer <token>` para chamadas à API; o adaptador foi testado com transporte fictício e não está ativo para chamadas reais. Isso não estabelece como o webhook recebido é autenticado.
- Não substituir o webhook atual do fixo em produção pelo endereço de desenvolvimento: o atendimento completo e o envio ainda não foram implementados. Para testar a integração da plataforma, usar número/ambiente isolado ou mecanismo de encaminhamento de cópias autorizado, se disponível.
- Ao passar para produção, usar o domínio de produção já existente, uma implantação separada e o plano de homologação e retorno ao n8n.
