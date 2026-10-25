# 0202 — Reduções de CPU da auditoria por subsistema

- **Status:** in progress (A/B1/B2/C implementados localmente; deploy e medição live pendentes)
- **Owner:** usuário + agente
- **Created:** 2026-10-25
- **Linear:** ARK-289 (relacionadas: ARK-286, ARK-235)

## Problem

Live 2026-10-25: script avg 17,5, saldo do bucket infere 19,59/tick contra limite 20,
bucket 1746 e caindo. Uma auditoria read-only por subsistema (hauler, miner/link,
movimento/looter, builder/upgrader/helper, estruturas/defesa, overhead do loop)
achou trabalho repetido por tick que não muda decisão nenhuma.

## Desired outcome

Três blocos, entregues e medidos um de cada vez:

- **A — sem mudança de jogabilidade** (mesmas decisões, intents e saída de `Memory.stats`):
  - `roomCache.structuresByType`: uma passada por sala por tick em vez de um filtro por tipo.
  - `plan.planIndex`: o índice sobrevive entre ticks (invalidação por identidade/tamanho).
  - `combat.takeCover`: `isDangerous` (barato sem `defenseActive`) antes do scan de corpo.
  - `main.js`: cronômetro de volta nos loops de creep e estrutura (`cpuMeter.batch`, mesmas
    chaves do meter); `utils/structureIndex` mantém no heap só as estruturas com lógica
    (rebuild a cada `structures.indexTicks` 25, já se um id some, todo tick com `defenseActive`);
    `cpuTier.allows` em cache por tick; spans internos de intel removidos.
  - hauler: listas de torre/spawn-ext/link/lab de uma passada só, energia antes do lookup de
    source-defense, labs só quando podem precisar de energia, `idleSkip` por `energyAvailable`,
    tunables lidos uma vez por tick, spans triviais removidos; `reservations` monta os ledgers
    pelo census dos papéis que reivindicam.
  - stats: spans por seção; `energyReport.report` memoizado por tick; `boostBreakeven.summary`
    monta um contexto por sala para todos os compostos.
  - `labReport` amostra a cada `labReport.sampleTicks` (5), contadores pesados pelos ticks;
    `boostExecutor` só trabalha quando devido (plano escalonado por sala, backoff ×2);
    `rampart.runRoom` com sala quieta reverifica as gates a cada 5 ticks.
- **B — risco baixo:** torre em paz repara 1 por sala; builder exige carga mínima; miner
  bloqueado dorme; link envia a partir de um mínimo; upgrader seco com recheck; veredito de
  spawn estável; looter pega o monte adjacente sem busca de caminho.
- **C — troca de jogabilidade:** abaixo de RCL 8, upgrader usa unidade `[WORK, WORK, CARRY,
  MOVE]` (24 WORK no corpo cheio), com headcount e cobertura de helpers escalados para manter
  o trabalho total; RCL 8 mantém a unidade atual. Intel de salas remotas sem hostis conhecidos
  roda a cada 3 ticks; sala própria ou remoto com hostis conhecidos continua em todo tick.

## Acceptance

- Smoke verde a cada bloco, com asserts `ARK-289:` provando o mecanismo e os limites de cada
  mudança (`test/*CpuCases.js`, `test/{towerPeace,builderPile,upgraderDry,looterPile,cpuBlockC}Cases.js`).
- Live: medir `node tools/screeps-api.js cpu` uma janela depois de cada deploy.
