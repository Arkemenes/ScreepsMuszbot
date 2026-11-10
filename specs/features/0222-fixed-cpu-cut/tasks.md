# 0222 — Tasks

- [x] Avaliar retenção de `terminalOps.operations`, `craft.recovered`, `craft.recoveredAdoptions` — GC preexistente confirmado; caps adicionais descartados por dependências/idempotência (notes)
- [x] Limites de retenção: `swing.observations`, `experiments.closed` — preservar quotes de combustível e os últimos 5 experimentos visíveis
- [x] Avaliar cadência de `stats.activityRoi` e `stats.energyFlow` — descartada por alterar valores/acumulados (notes)
- [x] Lógica de base do `observer` — geometria no heap, prioridades vivas
- [x] Avaliar `intel` por sala própria — descartado cache sem invalidação exata; deslocar `roomCache` não prova economia (notes)
- [x] Cache em `builder.opportunistic` e `spawn.pre` — índice espacial por tick e custo imutável de body de renewal
- [x] `reusePath` em `hauler.runLootJob` — quatro ramos, configuração própria
- [x] `notes.md` com ganho estimado ou motivo de descarte por item
- [x] Assertions da spec no smoke para itens aplicados; assertions específicas dos caches
- [x] `node --check` em todos os JS tocados e smoke offline verde
- [ ] Lead: medir Memory <205 KB e redução >=1,0 CPU/tick fora do loot após integração/deploy; alvo não demonstrado nesta unidade
