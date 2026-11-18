# 0228 — Hauler prioriza essentialConsumer antes de roomLootJob — Plan

## Approach

Espelhar no ramo de `lootJob` de `src/roles/hauler.js` (`run()`) a mesma proteção que `mineralJob` já usa:
1. No bloco `if (creep.memory.lootJob)` (linha 1965): antes de executar `runLootJob(creep)`, se `creep.store.getUsedCapacity() === 0` e `hasEssentialConsumer(creep.room)`, chamar `pickLoad(creep)`. Se houver `src`, chamar `clearLootJob(creep)` e `loadEnergy(creep, src)` e retornar. Se o creep já estiver carregando algo (`getUsedCapacity() > 0`), ou se não houver `src`, prosseguir com `runLootJob(creep)`.
2. No bloco `if (creep.store.getUsedCapacity() === 0)` antes de `roomLootJob` (linha 2070): só tentar `roomLootJob(creep.room)` quando `!(src && hasEssentialConsumer(creep.room))`.

## Modules

### Changed

| Path | Change |
|------|--------|
| `src/roles/hauler.js` | Priorizar `hasEssentialConsumer` + `src` antes de iniciar ou manter `lootJob` vazio |
| `test/smoke.js` | Adicionar assertions de regressão para os 3 critérios de aceitação |

## Data shapes

Sem novos formatos de dados ou chaves em `Memory`.

## How it satisfies the constitution

- **CPU:** Reaproveita `hasEssentialConsumer(creep.room)` (cacheado em `derived(room)`) e `pickLoad(creep)` (já chamado no fluxo).
- **Memory:** Apenas limpa `creep.memory.lootJob` via `clearLootJob(creep)` quando abortado antes do pickup.
- **Fail-soft:** Quando `!src`, mantém o comportamento de `roomLootJob` (inclusive permitindo coletar energia do próprio tombstone se não houver outra fonte).
- **Offline test:** Stubs de `Room`, `Creep`, `StructureSpawn`, `StructureStorage` e `Tombstone` em `test/smoke.js`.

## Risks & mitigations

| Risk | Mitigation |
|------|------------|
| Atrasar coleta de loot quando há múltiplos haulers | Só bloqueia `lootJob` quando `src` existe (ou seja, `essentialUncovered` ainda precisa de carga) e `hasEssentialConsumer` é verdadeiro; quando o 1º hauler já cobriu a demanda essencial do `storage` ou não há `src`, haulers adicionais seguem livres para `roomLootJob`. |

## Rollback

Reverter a condição em `src/roles/hauler.js` (`if (creep.memory.lootJob)` e `if (creep.store.getUsedCapacity() === 0)`).
