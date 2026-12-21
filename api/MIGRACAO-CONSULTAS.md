# Ferramentas de consultas — fluxo principal

Os IDs são os ligados ao agente dos workflows principais do fixo e do móvel. Os dois canais compartilham as implementações; a sessão, o contato e o remetente vêm do canal recebido.

| Ferramenta | Workflow de referência | Implementação |
| --- | --- | --- |
| `consultar_especialidades` | Ul4UtnNk28Zoa1Wy | Lista/seleciona especialidade e lista médicos. |
| `consultar_medicos` | bLUG8rpxJQmOAKTN | Lista/seleciona profissional e aplica agenda especial. |
| `definir_modalidade` | X4NABiPb5hpIEBrG | Define particular ou convênio. |
| `consultar_convenios` | 0FeOiXa65kqNlp0P | Lista/seleciona convênio. |
| `consultar_agenda_disponivel` | D4QsfsMSUgPaVWx0 | Consulta e filtra horários. |
| `selecionar_slot` | XPAQOvPqi0UwvuHr | Seleciona horário compatível. |
| `definir_status_paciente` | OuytUJCbjRc0OUmO | Registra se o paciente já possui cadastro. |
| `consultar_paciente_cpf` | FtvvtqOqk8l4afte | Valida e consulta CPF. |
| `cadastrar_paciente` | Yrk3Cvf9x61CWrGv | Valida dados e faz POST na API da clínica. |
| `preparar_resumo` | sMqu8bBz7aQx17QJ | Prepara resumo normal ou especial e cria card no WTS. |
| `agendar_consulta` | 1sCexzfEOdInqdbD | Valida estado e confirmação e faz POST de agendamento. |
| `consultar_especialidades_medico` | 4jMwgqaGFHarVzH2 | Busca informativa por nome de médico, com tratamento de ambiguidade. |
| `verificar_convenio` | 8sjT4bqrMMOFE39L | Busca informativa; não confirma cobertura individual. |

Os encaminhamentos conectados ao agente foram implementados com registro de nota e transferência para as equipes extraídas dos exports: consulta, agenda especial, urgência, reagendamento, sem preferência, lentes, cirurgia e administrativo. A transferência de agenda especial exige o resumo e o card anteriores.

Os POSTs de cadastro e agendamento, o card e as transferências foram testados com transporte simulado. O registro `clinic_effects` persiste a intenção antes da chamada e impede reenviar automaticamente uma tentativa com resultado incerto. A API de agendamento recebe a chave de idempotência observada no workflow. O agendamento exige confirmação explícita recebida na mensagem atual. Estas são proteções adicionais: uma confirmação com formulação não reconhecida pode precisar ser repetida.

Os efeitos reais de consulta exigem a migração `007_clinic_effects.sql` e `TEST_CONSULTATION_EFFECTS_ENABLED=true`. A configuração padrão mantém a opção desativada; a instância alternativa iniciada nesta sessão usa a opção habilitada. Não existe API de homologação da clínica. A opção pode criar pacientes e consultas na base real, criar cards e transferir atendimentos reais no WTS. Não usar dados fictícios para testar essas escritas na base real.

O workflow original fixava o valor particular em R$ 400,00. O valor vigente informado pela clínica é R$ 450,00, aplicado ao resumo, ao card e ao agendamento particular. Os exports dos fluxos de transferência têm um espaço literal entre a expressão do ID da sessão e `/transfer`; a implementação usa o caminho sem esse espaço e requer validação no ambiente WTS. O n8n pode seguir após certos erros HTTP do card; a API bloqueia a confirmação quando o card ou a transferência não forem confirmados. Regras e contratos foram testados em cenários selecionados, não em todas as combinações possíveis.
