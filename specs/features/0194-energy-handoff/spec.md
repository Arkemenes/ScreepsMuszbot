# 0194 — Entrega de energia de creep para creep no caminho

- **Status:** done (local)
- **Owner:** usuário + agente
- **Created:** 2026-10-23

## Problem

Pedido do usuário (2026-10-23): um creep levando energia para depositar passa
ao lado de outro que está indo buscar energia; ambos andam até a mesma pilha.
Trocar a carga ali economiza trajeto e, indiretamente, CPU (intents de movimento
e lógica de rota). Pedido explícito: não gastar mais CPU.

## Desired outcome

Hauler / remoteHauler / looter com energia indo para storage ou container, ao
passar colado (distância 1) a um builder / upgrader / helper vazio, entrega a
energia; o worker volta a trabalhar sem andar até a pilha.

## In scope

- `utils/handoff.js` `offer(creep, target)`: só energia, só destino storage /
  container, carga ≥ `handoff.minAmount` (50), worker vazio e fora de spawn,
  um atendimento por worker por tick; libera a reserva de pilha do worker
  (`reservations.release`). Conta na span `handoff` (calls/tick = trocas).
- Chamado só quando o `transfer` ao depósito deu `ERR_NOT_IN_RANGE` (sem
  intent gasto). Se a troca esvazia o entregador, ele não anda no tick.
- Lista de workers vazios montada uma vez por sala por tick, do census, só se
  algum entregador perguntar.
- `handoff.enabled` desliga.

## Out of scope

- Minerais/compostos e cargas de job (terminal, labs, stockPolicy).
- Entregas a spawn/extensão/torre/lab.
- Desvio de rota para encontrar o outro creep.

## Acceptance criteria

1. `"0194: a carrier on its way to storage hands its energy to the empty worker next to it, once"`
2. `"0194: the room's empty workers are listed once per room per tick"`
3. `"0194: no handoff from a delivery to spawn/extension/tower, a tiny load, or with handoff.enabled false - and no lookup then"`
4. In-game: span `handoff` com calls > 0 e sem alta no CPU de hauler.

## Constitution check

- **CPU:** zero quando nenhum entregador está fora de alcance do depósito;
  senão 3 leituras de census por sala/tick + `isNearTo` por worker vazio.
- **Memory:** nada novo (só apaga `loadTarget` do worker atendido).
- **Fail soft:** troca recusada → o entregador segue para o depósito.
