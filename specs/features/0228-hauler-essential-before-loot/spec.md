# 0228 — Hauler prioriza essentialConsumer antes de roomLootJob

- **Status:** done
- **Owner:** Arkemenes / Lead
- **Created:** 2026-11-18
- **Linear:** ARK-372

## Problem

Em `src/roles/hauler.js` (`run()`), quando um hauler está vazio (`store.getUsedCapacity() === 0`), `roomLootJob(creep.room)` é avaliado e atribuído antes de `loadEnergy(creep, src)`, sem verificar se existem consumidores essenciais (`hasEssentialConsumer(creep.room)` — spawns, extensions ou towers críticas precisando de energia).

Quando o único hauler de uma sala morre deixando um tombstone com carga mista e os spawns/extensions com pouca energia (como observado em `W7N49`: `350 / 12900` energia disponível nos spawns/extensions, `200.077` no storage e um hauler de fallback `[CARRY, CARRY, MOVE]` com capacidade `100`), `roomLootJob` intercepta o hauler de emergência para recolher o tombstone em múltiplas viagens antes que ele carregue energia do storage/link para os spawns/extensions. Isso impede a sala de spawnar um hauler de porte normal e trava a distribuição de recursos.

## Desired outcome

Quando uma sala possui consumidores essenciais precisando de energia (`hasEssentialConsumer(room)`) e há uma fonte de energia disponível via `pickLoad(creep)`, o hauler carrega energia para os consumidores essenciais antes de iniciar ou continuar um `roomLootJob` ainda não carregado (`creep.store.getUsedCapacity() === 0`). Se o hauler já estiver carregando loot (`getUsedCapacity() > 0`), ele conclui a entrega normalmente; se não houver fonte de energia disponível (`!src`), `roomLootJob` continua elegível.

## In scope

- Em `src/roles/hauler.js` (`run()`):
  - Não atribuir novo `roomLootJob` quando `src && hasEssentialConsumer(creep.room)` for verdadeiro.
  - Se `creep.memory.lootJob` estiver ativo mas o hauler ainda estiver vazio (`creep.store.getUsedCapacity() === 0`), e houver consumidor essencial com energia disponível (`hasEssentialConsumer(creep.room)` e `pickLoad(creep)` não nulo), cancelar o `lootJob` (`clearLootJob(creep)`) e carregar energia (`loadEnergy(creep, src)`).
- Testes unitários/regressão em `test/smoke.js` cobrindo os dois cenários.

## Out of scope

- Alterações em `battlefieldLootJob()` ou na prioridade de `bigDrop` (`src.tier === "bigDrop"`).
- Mudanças na política de quantidade de haulers em `src/rooms/needs.js` ou `FALLBACK_BODIES` em `src/rooms/spawning.js`.

## Acceptance criteria

1. `test/smoke.js` asserta que, com um tombstone presente na sala e um consumidor essencial descoberto (ex.: spawn precisando de energia) mais storage/link com energia, `hauler.run(creep)` com hauler vazio escolhe carregar energia (`loadEnergy` do storage/link) em vez de atribuir `creep.memory.lootJob` (`"0228: empty hauler prioritizes essentialConsumer over roomLootJob"`).
2. `test/smoke.js` asserta que, se o hauler já tinha `creep.memory.lootJob` atribuído mas ainda está vazio (`getUsedCapacity() === 0`) e surge um consumidor essencial com fonte de energia disponível, `hauler.run(creep)` limpa `creep.memory.lootJob` e carrega energia (`"0228: empty hauler drops unloaded lootJob when essentialConsumer needs energy"`).
3. `test/smoke.js` asserta que, quando `creep.store.getUsedCapacity() > 0` em um `lootJob` em andamento, o hauler continua o `runLootJob` normalmente mesmo com `hasEssentialConsumer` verdadeiro (`"0228: loaded lootJob finishes delivery even with essentialConsumer"`).

## Constitution check

- **CPU:** `hasEssentialConsumer` e `pickLoad` já são cacheados por tick em `derived(room)` / `pickLoad`; nenhum `find()` extra é introduzido.
- **Memory:** Nenhuma chave nova em `Memory`.
- **Fail-soft:** Null-safe para `src` e `creep.memory.lootJob`.
- **Testável offline:** Verificado diretamente em `test/smoke.js`.
