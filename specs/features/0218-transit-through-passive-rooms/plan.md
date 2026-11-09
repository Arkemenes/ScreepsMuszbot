# 0218 — Plan

## Approach

`rooms/towerDrain` calcula a rota direta sem penalidade por propriedade,
preservando bans e obstáculos. Persiste somente a fila `drain.rooms`, a sala
atual e os ticks de `drainedRooms`. Um cache no heap evita recalcular a fila
enquanto a política dos oponentes e as liberações não mudarem.

`roles/towerDrainer` aplica probe/drenagem à primeira sala da fila, depois ao
alvo. Probe exige permanência sem dano no centro por `probeTransitTicks`.
Drenagem libera somente a sala observada por `transitDrainedTicks`.
O timeout global, teto de drainers, recuo, safe mode, hostis armados e detecção
de reabastecimento da 0216 continuam limitando a máquina de estados.

`utils/routing` recebe `trustPassiveOwners` e `drainedRooms`; inclui a política
nas chaves de cache e invalida o movimento nativo quando ela muda. Os demais
callers preservam o comportamento atual. Looters usam a opção na ida, retorno,
estimativa de TTL e no relay. A fila de trânsito não fecha o gate dos looters;
o gate anterior da sala alvo permanece independente.

## Constitution / risks

- Todas as leituras de estruturas usam `roomCache`; nenhum novo scan de creeps.
- Rotas, assinaturas e planos derivados ficam no heap; Memory só nomes/ticks.
- Wayfinder dispensado: feature delimitada, decisões resolvidas e execução local.
- Sem novo subsistema em `main`; guard existente dos roles cobre a execução.
- Sem visão, intel de torres é conservador. Expiração/dano revogam a liberação;
  relay inválido cai para viagens normais até conseguir planejar novamente.
- Checks: `node --check` nos JS tocados e smoke completo. Build e aceite live
  ficam para o lead conforme restrição explícita do briefing.
