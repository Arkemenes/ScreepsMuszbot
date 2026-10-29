# 0212 — Raids de power bank — Tasks

Ordenadas por dependência lógica e tranches de entrega. Cada tarefa é pequena,
verificável de forma independente por workers, e termina com um comando de
verificação (`node --check`, smoke test ou check manual).
Critérios de aceitação referenciados como `(AC#)` conforme definidos em `spec.md`.

---

## Tranche 0 — Reconciliação e Fundamentos

- [ ] 0.1 Reconciliar os pontos em aberto do scout (`inputs/scout-code-map.md`) com `spec.md` e `plan.md`
  - Reconciliar alcance e cadência de observação de highways: raio Chebyshev de 10 salas (`OBSERVER_RANGE = 10`), intervalo padrão `power.raid.observeInterval = 20` ticks.
  - Reconciliar composição de squad: duos unboosted com proporção inegociável de 1,25 partes de `HEAL` por parte de `ATTACK` (20 ATTACK + 25 MOVE + 5 TOUGH com 25 HEAL + 25 MOVE) como baseline; boosts apenas sob restrição de vagas livres ou decisão de configuração.
  - Reconciliar protocolo de abort: recuo imediato para a sala própria mais próxima e reciclagem via `spawn.recycleCreep()` para restituição de energia.
  - Reconciliar persistência: pseudo-chave `_powerRaids` no `planStore.js` sob demanda, espelho em `Memory.powerRaids` $< 1$ KB.
  - Reconciliar portais: payback $\le 90$ dias via `powerEconomics.evaluate` (0210) e atividade `powerRaid:<bank room>` via `src/utils/activity.js` (0213 C).
  - verify: conferência cruzada com `spec.md` e `plan.md`

---

## Tranche 1 — Intel e Varredura de Highways

- [ ] 1.1 Configuração modular de raids em `src/utils/config.js` `(AC23)`
  - Adicionar defaults sob `power.raid.*`: `enabled` (`false`), `phase` (1), `minPower` (3000), `maxDistance` (4), `maxActive` (1), `observeInterval` (20), `minFreeTiles` (2), `safetyMarginTicks` (100), `budgetEnergyCap` (60000).
  - verify: `node --check src/utils/config.js`
- [ ] 1.2 Módulo de intel dedicado `src/utils/powerBankIntel.js` `(AC1, AC2, AC3)`
  - Implementar extração de dados ao avistar banco em highway: `hits`, `power`, `ticksToDecay`, `pos`, e contagem de tiles adjacentes transitáveis (`freeTiles`).
  - Implementar filtro de highway ($x \pmod{10} = 0$ ou $y \pmod{10} = 0$).
  - Implementar purga de bancos destruídos, decaídos ou desaparecidos.
  - verify: `node --check src/utils/powerBankIntel.js` · smoke `"0212 intel: observer records power bank hits, power, decay, pos, and free adjacent tiles without creating new room.find per tick"`, `"0212 intel: power banks are detected only in highway rooms and filtered out of enemyStructures in intel.js"`, `"0212 intel: stale or decayed power banks are pruned from intel and candidate list"`
- [ ] 1.3 Gancho de observação em `src/structures/observer.js` e `src/rooms/intel.js` `(AC1, AC4)`
  - Em `observer.js`: agendar observação de highway a cada `observeInterval` quando não houver requisições de layout ou console pendentes.
  - Em `intel.js`: acionar `powerBankIntel.observeRoom(room)` ao ter visão de highway, mantendo o filtro de `STRUCTURE_POWER_BANK` fora de `FIND_HOSTILE_STRUCTURES`.
  - verify: `node --check src/structures/observer.js src/rooms/intel.js` · smoke `"0212 intel: highway scan shares the global observer budget without starving layout or visual requests"`
- [ ] 1.4 Suíte de testes de intel em `test/powerBankRaidCases.js`
  - Criar arquivo de teste exercitando parsing de banco, purga de stale e cálculo de vagas livres adjacentes.
  - verify: `node --check test/powerBankRaidCases.js`

---

## Tranche 2 — Planejador, Economia e Ameaças

- [ ] 2.1 Scoring de candidatos em `src/utils/powerBankPlanner.js` `(AC5, AC6)`
  - Implementar fórmula de pontuação de bancos considerando `power`, distância em salas até base com power spawn/terminal, vagas adjacentes e folga de decay.
  - Rejeitar bancos com power $< \text{minPower}$ ou tempo restante insuficiente para viagem + abate.
  - verify: `node --check src/utils/powerBankPlanner.js` · smoke `"0212 scoring: candidate score balances power amount, decay headroom, travel distance, and room spawn capacity"`, `"0212 scoring: banks with power below power.raid.minPower or time-to-decay insufficient for travel plus kill time are rejected"`
- [ ] 2.2 Portal econômico e payback em `src/utils/powerBankPlanner.js` `(AC7)`
  - Estimar custo total do raid (spawns de combate + haulers + boosts + frete + CPU) a fair price.
  - Calcular custo unitário por power e submeter a `powerEconomics.evaluate({ powerPrice: unitCost })`.
  - Rejeitar com `refused:payback-too-long` se payback $> 90$ dias ou veredito `hold`.
  - verify: smoke `"0212 economics: raid net unit cost must satisfy powerEconomics.evaluate payback within power.maxPaybackDays"`
- [ ] 2.3 Dimensionamento de squad e modelo de combate em `src/utils/powerBankPlanner.js` `(AC10, AC11, AC12)`
  - Implementar dimensionamento de duplas com proporção de 1,25 `HEAL` por `ATTACK` unboosted.
  - Calcular DPS total e tempo de abate garantindo término dentro de 1 geração de creeps ($< 1.500$ ticks).
  - Limitar atacantes às vagas livres transitáveis (`freeTiles`); exigir boost se vagas forem restritas ($\le 2$).
  - verify: smoke `"0212 squad: duo composition pairs 1.25 HEAL parts per ATTACK part to out-heal 50% reflected damage unboosted"`, `"0212 squad: squad kill-time model ensures total DPS finishes the 2M hits bank before creep lifetime and bank decay expire"`, `"0212 squad: attackers position only on walkable adjacent tiles while healers maintain range 1 heal distance"`
- [ ] 2.4 Modelo de ameaça, rival e regra de chegada tardia em `src/utils/powerBankPlanner.js` `(AC15, AC16, AC17, AC18)`
  - Integrar com `src/utils/hostiles.js` para detectar presença de competidores agressivos (incluindo `Warrobot10`) no alvo ou em corredores adjacentes.
  - Implementar regra de chegada tardia (*arrive-late rule*): estimar DPS do rival e abortar se nossa chegada for posterior ou sem margem mínima de 100 ticks.
  - Checar inibição por defesa de base: suspender raids se `defenseActive == true` ou se houver invasores em salas proprietárias (§9 da Constituição).
  - verify: smoke `"0212 threats: rival squad with military or carry parts in target or corridor triggers immediate rejection or arrive-late abort"`, `"0212 threats: arrive-late rule refuses banks where rival estimated kill time precedes our arrival plus safety margin"`, `"0212 threats: loss of heal margin or lethal hostile threat triggers squad retreat and creep recycling at nearest base"`, `"0212 threats: raid is inhibited if home room is under attack or defenseActive is true, preserving spawn-safe margin"`

---

## Tranche 3 — Atribuição de Atividade, Logística de Haulers e Ciclo Operacional

- [ ] 3.1 Suporte a `powerRaid:<bank room>` em `src/utils/activity.js` `(AC8, AC9)`
  - Estender `idFor`, `idForCreep` e `parseId` para suportar o kind `powerRaid`.
  - Atribuir automaticamente `activityId` a creeps com roles de raid e haulers vinculados.
  - Integrar crédito de entrega em storage/terminal via `market.snapshot()` e consolidação de ROI.
  - verify: `node --check src/utils/activity.js` · smoke `"0212 economics: activity kind powerRaid:<bank room> registers spawn, renew, boost, and cpu costs via activity.idForCreep"`, `"0212 economics: delivery of power to home storage or terminal credits activity value once using market snapshot valuation"`
- [ ] 3.2 Logística de haulers e temporização em `src/utils/powerBankPlanner.js` `(AC13, AC14)`
  - Calcular total de partes `CARRY` necessárias para a carga do banco ($\lceil \text{power} / 50 \rceil$).
  - Computar `hitsTrigger` para disparo de spawn e partida de haulers alinhados à quebra do banco.
  - verify: smoke `"0212 hauler: hauler capacity is sized to bank power and timed to arrive within window before bank destruction"`, `"0212 hauler: dropped power is scooped immediately and delivered to nearest owned room with power spawn or storage"`
- [ ] 3.3 Máquina de estados operacional em `src/rooms/powerRaid.js` `(AC17, AC19)`
  - Implementar ciclo determinístico: `scout` $\to$ `commit` $\to$ `assemble` $\to$ `travel` $\to$ `attack` $\to$ `haul` $\to$ `deposit` $\to$ `close`.
  - Implementar transição de segurança para `abort`: recuo de creeps vivos para a base e invocação de `spawn.recycleCreep()`.
  - verify: `node --check src/rooms/powerRaid.js` · smoke `"0212 lifecycle: operation transitions deterministically through scout, commit, assemble, travel, attack, haul, deposit, close"`
- [ ] 3.4 Despacho em `src/main.js` sob guard e gate de CPU `(AC21)`
  - Adicionar chamada `guard("powerRaid", powerRaid.run)` antes de `guard("terminalOps")` / `guard("powerPurchase")`.
  - Pular processamento de raids quando `Game.cpu.bucket < 1000`.
  - verify: `node --check src/main.js` · smoke `"0212 cpu: power raid operations respect cpuTier gates, run under guard, and consume zero CPU when disabled or bucket low"`

---

## Tranche 4 — Persistência, Rollout Gradual e Métricas

- [ ] 4.1 Persistência via `planStore` em `src/utils/powerRaidStore.js` `(AC20)`
  - Implementar serialização do estado de operações sob a pseudo-chave `_powerRaids` no `planStore.js`.
  - Manter registro leve no `Memory.powerRaids` ($< 1$ KB) e sincronizar restauração pós-reset.
  - verify: `node --check src/utils/powerRaidStore.js` · smoke `"0212 persistence: operation records persist across resets via planStore pseudo-key _powerRaids with minimal Memory footprint"`
- [ ] 4.2 Lógica de fases de rollout em `src/rooms/powerRaid.js` `(AC22)`
  - Fase 1: somente coleta de intel de highway e pontuação no heap/Memory, sem spawning.
  - Fase 2: simulação completa da decisão (dry-run) logada no console e estatísticas.
  - Fase 3: raids reais ativos com limite máximo de 1 operação simultânea (`power.raid.maxActive = 1`).
  - verify: smoke `"0212 rollout: phase 1 enables detection only, phase 2 runs dry-run decision simulation, phase 3 allows single active raid"`, `"0212 config: power.raid.enabled defaults to false, and all operational thresholds are tunable via Memory.settings"`
- [ ] 4.3 Métricas em `src/utils/stats.js`
  - Publicar sumário em `Memory.stats.powerRaids` (fase ativa, bancos conhecidos, operações em curso, power depositado acumulado, energia gasta).
  - verify: `node --check src/utils/stats.js`

---

## Tranche 5 — Integração e Verificação Final (Lead)

- [ ] 5.1 Registrar `test/powerBankRaidCases.js` em `test/smoke.js`
  - Executar suíte completa offline e garantir 0 FAIL.
  - verify: `node test/smoke.js "$(pwd)"` verde
- [ ] 5.2 Build de produção
  - verify: `npx grunt` compila `dist/main.js` sem erros
- [ ] 5.3 Atualização documental e observabilidade (Lead)
  - Atualizar `specs/ROADMAP.md` (linha 0212 status $\to$ done) e `specs/ARCHITECTURE.md`.
  - Adicionar gauges de power raid ao `exporter.py` e tabela na linha de ROI do Grafana (`grafana.json`).
  - verify: conferência de documentação e JSON do dashboard válido
