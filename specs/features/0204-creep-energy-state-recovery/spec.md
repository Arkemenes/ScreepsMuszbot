# 0204 — Recuperação do estado de coleta de energia

- **Status:** done (local)
- **Owner:** lead
- **Created:** 2026-10-26
- **Linear:** issue não criada: workspace atingiu o limite gratuito de issues.

## Problem

`runGetEnergy()` em `src/prototypes/creep.js` continua a executar a coleta no mesmo tick em que chama `moveTo()`. Stores e drops fora de alcance recebem `withdraw()`/`pickup()` fora de alcance e o creep abandona o estado. Para fontes adjacentes, a função chama `harvest()` duas vezes no mesmo tick; a segunda tentativa pode retornar `ERR_BUSY` e descartar a tarefa. Saídas desse estado também podem deixar a reserva `memory.loadTarget` ativa.

## Desired outcome

Um creep mantém a coleta e a reserva enquanto caminha até um alvo acessível, emite no máximo uma intent de coleta por tick e libera a reserva quando a tarefa termina ou o alvo deixa de existir. Builders e upgraders podem completar o ciclo de retirar energia e voltar ao trabalho.

## In scope

- Retornar após uma movimentação válida, mantendo `GetEnergy`.
- Emitir uma única intent de `harvest` para fontes.
- Liberar a reserva de energia em toda saída do estado.
- Cobrir retirada de storage fora de alcance, coleta na fonte e alvo desaparecido no smoke.

## Out of scope

- Alterar seleção de papéis, demanda de população ou política de reservas.
- Publicar o bundle no jogo.

## Acceptance criteria

1. Smoke confirma `GetEnergy moves toward a distant store without issuing an out-of-range withdraw`.
2. Smoke confirma `GetEnergy keeps its state and reservation while traveling to a store`.
3. Smoke confirma `GetEnergy issues a single harvest intent for an adjacent source`.
4. Smoke confirma que o alvo desaparecido limpa a pilha e `memory.loadTarget`.
5. `node --check`, smoke e `npx grunt` passam.

## Constitution check

- **CPU:** não adiciona buscas por sala nem loops; apenas encerra o tick de coleta após emitir movimento.
- **Memory:** mantém somente o ID já usado na pilha/reserva.
- **Fail soft:** movimento inválido descarta o estado e libera a reserva; alvo ausente também.
- **Testável:** cenários determinísticos usam o smoke offline.
