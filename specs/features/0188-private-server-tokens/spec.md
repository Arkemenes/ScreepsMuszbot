# 0188 — Private server token self-service

- **Status:** in-progress
- **Owner:** Stella
- **Updated:** 2026-11-29
- **Approval:** MUS-305, Paperclip plan revision 8

## Problem

O Operator já valida o vínculo Discord↔Screeps pelo ID da conta. O comando legado emite credenciais de acesso total, sem listagem nem revogação. O storage LokiJS do servidor exige `removeWhere` para revogar.

## Desired outcome

Pelo Operator, um jogador vinculado cria, lista e revoga os próprios tokens. Toda a interface do bot e a documentação ao jogador usam inglês. O servidor aplica os perfis `read` e `write`.

## Acceptance criteria

1. `/user token create <read|write> [name]` entrega o valor uma vez em resposta efêmera. `/user token list` lista valores mascarados e IDs. `/user token revoke <id>` revoga por ID.
2. `read` consulta Memory e segmentos. `write` também grava nos dois endpoints e o valor salvo aparece em leitura posterior. Um token `read` recebe recusa de escrita e um token revogado recebe HTTP 401.
3. Membros acessam somente os próprios tokens. A emissão de acesso total e o vínculo de contas exigem administração no Operator.
4. Comandos, opções, descrições, respostas, erros, ajuda e documentação de jogadores estão em inglês. Logs de teste e auditoria usam identificadores sem chaves em claro.
5. O ensaio arm64 com duas contas comprova o comportamento real e a reversão. O fluxo opera na instância após o aceite de deploy.

## Constitution check

O Operator e o `token-helper` atuam no CLI do servidor, fora do loop e do bundle do jogo. Persistência e escopos reutilizam `screepsmod-auth`. Os testes offline cobrem perfis, máscara e revogação por proprietário.
