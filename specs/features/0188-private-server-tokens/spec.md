# 0188 — Private server token self-service

- **Status:** in-progress
- **Owner:** Stella
- **Created:** 2026-11-28
- **Approval:** MUS-305, Paperclip plan revision 3

## Problem

O backend privado oferece a API de tokens. O cliente Steam instalado esconde o painel em modo privado, e o dashboard web servido pelo host carece desse fluxo.

## Desired outcome

O jogador entra com a própria conta em uma página HTTPS do Screeps e emite, lista e revoga tokens da conta. Os perfis de leitura e escrita são aplicados no servidor.

## Acceptance criteria

1. A página autentica pela sessão do Screeps, lista chaves mascaradas e exibe a nova chave uma vez.
2. `read` consulta Memory e segmentos. `write` também grava ambos. A validação após um tick relê o valor gravado em Memory.
3. O backend rejeita escrita com `read`, gerenciamento com token persistente, publicação de código pelos perfis emitidos e revogação por outra conta. Uma chave revogada recebe HTTP 401.
4. A página e sua API exigem TLS direto ou um proxy confiável que termine TLS. O fluxo opera na instância privada após o Gate 2 e os resultados são registrados na MUS-305.

## Constitution check

O mod funciona no processo HTTP, fora do loop e do bundle do bot. As credenciais e a autorização reutilizam `screepsmod-auth`. O smoke test testa a seleção dos escopos e a proteção de sessão.
