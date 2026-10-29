# 0212 — Coleta de recursos de highway (power banks e deposits) — Tasks

Ordenadas por dependência lógica e tranches de entrega. Cada tarefa é pequena,
verificável de forma independente por workers, e termina com um comando de
verificação (`node --check`, smoke test ou conferência estrutural).
Critérios de aceitação referenciados como `(AC#)` conforme definidos em `spec.md`.

---

## Tranche 0 — Reconciliação e Fundamentos

- [x] 0.1 Reconciliar premissas de highway, constantes de depósitos e revisões do lead
  - Reconciliar premissas de spawn de depósitos: verificar comportamento de spawn em salas de highway ($x \pmod{10} = 0 \lor y \pmod{10} = 0$) e interseções no código/documentação do Screeps.
  - Reconciliar constantes oficiais de depósitos: `DEPOSIT_EXHAUST_MULTIPLIER = 0.001`, `DEPOSIT_EXHAUST_POW = 1.2`, `DEPOSIT_DECAY_TIME = 50000`, e rendimento de 1 recurso por tick por parte `WORK`.
  - Reconciliar dimensionamento de power bank com margem de cura real: `healMargin = 1.25` sobre o equilíbrio (razão 1,56 `HEAL` por `ATTACK`), duo padrão com 16 ATTACK + 16 MOVE e 25 HEAL + 25 MOVE, força de 4 duos ($1.920$ DPS, $\sim 1.042$ ticks para matar, $\sim 38.400$ energia de combate).
  - Reconciliar precificação de energia em créditos a valor de mercado (~35 cr/energia), portal de payback $\le 90$ dias (0210) e cálculo de ROI em créditos (0213 C).
  - Reconciliar entrega de commodities no Storage/Terminal sem duplicação da lógica fabril do `craftPlanner.js` e `resourcePolicy.js`.
  - Reconciliar persistência em `_highwayOps` no `planStore.js` e atividade `highway:<kind>:<room>` em `src/utils/activity.js`.
  - **Achados da reconciliação (0.1):**
    - *Spawns e corredores:* Power banks e depósitos surgem unicamente em highways ($x \pmod{10} = 0 \lor y \pmod{10} = 0$), validados por `routing.isHighwayRoom(roomName)` (`src/utils/routing.js:186-190`). Fora de highway, qualquer estrutura ou depósito é ignorado pelo intel de highway.
    - *Observer e cadência:* `OBSERVER_RANGE = 10` salas lineares. O império compartilha rigorosamente a cota global de 1 sala observada por tick (`src/structures/observer.js:18-26,195-220`). Varredura de highway roda sob cadência `highway.observeInterval` (default 20 ticks) com prioridade inferior a requisições de layout (`serveLayoutRequests`) e console visual (`serveObserveRequests`), nunca as deixando famintas.
    - *Filtro em `src/rooms/intel.js`:* `intel.js:102-105` filtra explicitamente `s.structureType != STRUCTURE_POWER_BANK` do scan de `FIND_HOSTILE_STRUCTURES`. Esse filtro é preservado intacto. `intel.js` não buscava `FIND_DEPOSITS`. Gancho de observação `highwayIntel.observeRoom(room)` registra bancos e depósitos sem poluir estruturas inimigas.
    - *Tiles adjacentes livres:* Calculados via `Room.Terrain` / `room.getTerrain()`, checando os 8 vizinhos com coordenadas $1 \le nx, ny \le 48$. Um tile é livre se `(terrain.get(nx, ny) & TERRAIN_MASK_WALL) === 0`.
    - *Constantes no runtime:* Oficial: `FIND_DEPOSITS = 122`, `DEPOSIT_EXHAUST_MULTIPLIER = 0.001`, `DEPOSIT_EXHAUST_POW = 1.2`, `DEPOSIT_DECAY_TIME = 50000`, `HARVEST_DEPOSIT_POWER = 1`, `POWER_BANK_HITS = 2000000`, `POWER_BANK_DECAY = 5000`, `POWER_BANK_HIT_BACK = 0.5`. Em `test/smoke.js`, `FIND_DEPOSITS` e constantes de depósito não estão no mapa global inicial; `highwayIntel.js` e a suíte offline usam fallbacks seguros (`global.FIND_DEPOSITS || 122`, etc.).
  - verify: conferência cruzada entre `inputs/scout-code-map.md`, `spec.md` e `plan.md` [OK]

---

## Tranche 1 — Intel e Varredura de Highways

- [x] 1.1 Configuração modular de highway em `src/utils/config.js` `(AC27)`
  - Adicionar configurações sob `highway.powerBanks.*` e `highway.deposits.*` com flags mestres desligadas por padrão (`false`).
  - Incluir `phase` (1), `maxDistance` (4), `observeInterval` (20), `safetyMarginTicks` (100).
  - Definir defaults de power bank: `minPower` (3000), `healMargin` (1.25), `maxActive` (1), `budgetEnergyCap` (60000).
  - Definir defaults de depósitos: `maxCooldown` (100), `minProfitMargin` (1.20), `maxActive` (1), `budgetEnergyCap` (25000).
  - Preservar aliases de leitura para a chave legada `power.raid.*`.
  - verify: `node --check src/utils/config.js` [OK]
- [x] 1.2 Módulo de intel dedicado `src/utils/highwayIntel.js` `(AC1, AC2, AC3)`
  - Implementar abstração de fonte de recursos (`powerBank` e `deposit`).
  - Extrair dados ao avistar alvos: `id`, `kind`, `resource`, `hits` ou `cooldown`, `ticksToDecay`, coordenadas exatas e tiles adjacentes transitáveis (`freeTiles`).
  - Implementar filtro de highway ($x \pmod{10} = 0 \lor y \pmod{10} = 0$) e ignorar alvos fora de corredores.
  - Implementar purga de fontes decaídas, bancos destruídos e depósitos com cooldown excedente a `maxCooldown`.
  - verify: `node --check src/utils/highwayIntel.js` · smoke `"0212 intel: observer records resource sources with kind, resource, decay, pos, and free adjacent tiles without creating new room.find per tick"`, `"0212 intel: resource sources are detected only in highway rooms and filtered out of enemyStructures in intel.js"`, `"0212 intel: stale or decayed sources are pruned from intel and candidate list"` [OK]
- [x] 1.3 Gancho de observação em `src/structures/observer.js` e `src/rooms/intel.js` `(AC1, AC4)`
  - Em `observer.js`: agendar observação de highway a cada `observeInterval` quando não houver requisições de layout ou console pendentes.
  - Em `intel.js`: acionar `highwayIntel.observeRoom(room)` ao ter visão de highway, varrendo `FIND_DEPOSITS` e estruturas neutras sem poluir `FIND_HOSTILE_STRUCTURES`.
  - verify: `node --check src/structures/observer.js src/rooms/intel.js` · smoke `"0212 intel: highway scan shares the global observer budget without starving layout or visual requests"` [OK]
- [x] 1.4 Suíte de testes de intel em `test/highwayResourceCases.js`
  - Criar bateria de testes offline para detecção de power banks e depósitos, contagem de tiles livres e purga de expirados.
  - verify: `node --check test/highwayResourceCases.js` [OK]

---

## Tranche 2 — Planejador, Modelos Físicos e Economia

- [x] 2.1 Scoring de candidatos em `src/utils/highwayPlanner.js` `(AC11, AC12)`
  - Implementar fórmula de pontuação combinada para alvos de highway considerando volume do recurso, distância até base própria com storage/terminal, vagas adjacentes e folga de decay.
  - Rejeitar bancos com power $< \text{minPower}$ ou depósitos sem folga para viagem do creep.
  - verify: `node --check src/utils/highwayPlanner.js` · smoke `"0212 scoring: candidate score balances resource yield, decay headroom, travel distance, and room spawn capacity"`, `"0212 scoring: candidates with yield below threshold or insufficient time-to-decay are rejected"` [OK]
- [x] 2.2 Portal econômico e precificação em créditos em `src/utils/highwayPlanner.js` `(AC13)`
  - Estimar o custo total da operação cotando a energia gasta em creeps ao preço de mercado (`market.fairPrice.energy` ~35 cr).
  - Para power banks: calcular custo unitário por power e submeter a `powerEconomics.evaluate({ powerPrice: unitCost })` exigindo payback $\le 90$ dias.
  - Para depósitos: cotar a receita esperada contra `market.snapshot()` e exigir margem líquida superior a `minProfitMargin`.
  - verify: smoke `"0212 economics: highway operation net unit cost prices energy at market fairPrice and satisfies payback gate"` [OK]
- [x] 2.3 Dimensionamento de combate para power banks em `src/utils/highwayPlanner.js` `(AC8, AC9, AC10)`
  - Implementar dimensionamento de duos com margem de cura real `healMargin = 1.25` (16 ATTACK + 16 MOVE com 25 HEAL + 25 MOVE).
  - Calcular DPS total (4 duos = $1.920$ DPS) e tempo de abate ($\sim 1.042$ ticks), garantindo finalização dentro de 1 geração de creeps ($< 1.500$ ticks).
  - Limitar atacantes às vagas transitáveis (`freeTiles`) ou requerer boosts T1/T2 se vagas forem restritas ($\le 2$).
  - verify: smoke `"0212 powerBank: duo composition enforces configurable heal margin above equilibrium to absorb reflected damage"`, `"0212 powerBank: squad kill-time model ensures total DPS finishes 2M hits bank before creep lifetime and decay expire"`, `"0212 powerBank: attackers position only on walkable adjacent tiles while healers maintain range 1 heal distance"` [OK]
- [x] 2.4 Dimensionamento de harvesters e modelo de exaustão de depósitos em `src/utils/highwayPlanner.js` `(AC5, AC6, AC7)`
  - Implementar cálculo da curva de cooldown: $\text{CD} = \lceil 0,001 \times \text{totalHarvested}^{1,2} \rceil$.
  - Dimensionar harvester civil (25 WORK, 5 CARRY, 15 MOVE) sem partes de combate/cura.
  - Aplicar corte por exaustão: rejeitar ou abortar mineração se $\text{CD} \ge \text{maxCooldown}$ (100 ticks).
  - verify: smoke `"0212 deposit: harvest cooldown follows exponential exhaustion curve ceil(0.001 * totalHarvested^1.2)"`, `"0212 deposit: deposits exceeding maxCooldown or decay headroom are rejected before commitment"`, `"0212 deposit: harvester body sizes WORK parts against cooldown return and operates without combat healer"` [OK]
- [x] 2.5 Modelo de ameaça, rival e regra de chegada tardia em `src/utils/highwayPlanner.js` `(AC19, AC20, AC21, AC22)`
  - Integrar com `src/utils/hostiles.js` para detectar presença de concorrentes agressivos (`Warrobot10`) no alvo ou em corredores adjacentes.
  - Implementar regra de chegada tardia (*arrive-late rule*): estimar tempo de término do rival e abortar se nossa chegada for posterior ou sem margem mínima de 100 ticks.
  - Suspender operações se a base-mãe estiver sob ataque (`defenseActive == true`) ou o bucket estiver em nível crítico (< 1000).
  - verify: smoke `"0212 threats: rival presence with military or carry parts in target or corridor triggers immediate rejection or arrive-late abort"`, `"0212 threats: arrive-late rule refuses sources where rival estimated completion precedes our arrival plus safety margin"`, `"0212 threats: loss of heal margin or lethal hostile threat triggers squad retreat and creep recycling at nearest base"`, `"0212 threats: highway operations are inhibited if home room is under attack or defenseActive is true"` [OK]

---

## Tranche 3 — Atribuição de Atividade, Logística de Haulers e Ciclo Operacional

- [ ] 3.1 Suporte a `highway:<kind>:<room>` em `src/utils/activity.js` `(AC14, AC15)`
  - Estender `idFor`, `idForCreep` e `parseId` para suportar o prefixo `highway` com sub-tipos (`powerBank`, `deposit`).
  - Atribuir automaticamente `activityId` a creeps envolvidos em operações de highway.
  - Integrar crédito contábil de entrega em Storage/Terminal via `market.snapshot()`.
  - verify: `node --check src/utils/activity.js` · smoke `"0212 economics: activity kind highway:<kind>:<room> registers spawn, renew, boost, and cpu costs via activity.idForCreep"`, `"0212 economics: delivery of resource to home storage or terminal credits activity value once using market snapshot valuation"`
- [ ] 3.2 Logística de haulers e shuttles em `src/utils/highwayPlanner.js` `(AC17, AC18)`
  - Power banks: calcular partes CARRY totais e computar `hitsTrigger` para chegada sincronizada antes da destruição da estrutura.
  - Depósitos: dimensionar shuttles de transporte vaivém para recolher o buffer do harvester e manter a extração contínua.
  - verify: smoke `"0212 hauler: hauler capacity is sized to resource payload and timed to arrive within window before collection"`, `"0212 hauler: dropped or harvested resources are scooped immediately and delivered to nearest owned room"`
- [ ] 3.3 Handoff com fábricas e terminal de destino `(AC16)`
  - Garantir que recursos descarregados em Storage/Terminal fiquem imediatamente acessíveis ao `craftPlanner.js` e `resourcePolicy.js` sem disparar lógicas manuais concorrentes.
  - verify: smoke `"0212 factory: harvested deposit commodities are delivered to storage or terminal without altering factory craft planner"`
- [ ] 3.4 Máquina de estados operacional em `src/rooms/highwayOps.js` `(AC21, AC23)`
  - Implementar ciclo determinístico: `scout` $\to$ `commit` $\to$ `assemble` $\to$ `travel` $\to$ `operate` (`attack` | `harvest`) $\to$ `haul` $\to$ `deposit` $\to$ `close`.
  - Implementar transição de segurança para `abort`: recuo dos creeps vivos para a base mais próxima e invocação de `spawn.recycleCreep()`.
  - verify: `node --check src/rooms/highwayOps.js` · smoke `"0212 lifecycle: operation transitions deterministically through scout, commit, assemble, travel, operate, haul, deposit, close"`
- [ ] 3.5 Despacho em `src/main.js` sob guard e gate de CPU `(AC25)`
  - Adicionar chamada `guard("highwayOps", highwayOps.run)` antes de `guard("terminalOps")` / `guard("powerPurchase")`.
  - Pular processamento de operações de highway quando `Game.cpu.bucket < 1000`.
  - verify: `node --check src/main.js` · smoke `"0212 cpu: highway operations respect cpuTier gates, run under guard, and consume zero CPU when disabled or bucket low"`

---

## Tranche 4 — Persistência, Rollout Gradual e Métricas

- [ ] 4.1 Persistência via `planStore` em `src/utils/highwayStore.js` `(AC24)`
  - Implementar serialização do estado de operações ativas e histórico sob o segmento `_highwayOps` no `planStore.js`.
  - Manter registro sumário em `Memory.highwayOps` ($< 1$ KB) e sincronizar recuperação após resets de heap.
  - verify: `node --check src/utils/highwayStore.js` · smoke `"0212 persistence: operation records persist across resets via planStore pseudo-key _highwayOps with minimal Memory footprint"`
- [ ] 4.2 Lógica de fases de rollout com liberação faseada em `src/rooms/highwayOps.js` `(AC26)`
  - [x] Fase 1: apenas detecção e registro de alvos no intel/Memory, sem spawning. [OK]
  - [x] Fase 2: simulação completa da decisão (dry-run) nos logs e stats, calculando custos em créditos com energia a ~35 cr. [OK]
  - [ ] Fase 3: operações reais ativas empire-wide (máximo 1 por tipo simultaneamente), iniciando por depósitos e exigindo aprovação expressa do usuário com base nos dados da Fase 2.
  - verify: smoke `"0212 rollout: phase 1 enables detection only, phase 2 runs dry-run simulation with credit costs, phase 3 enables real operations per kind with deposit first"`, `"0212 config: highway flags default to false, and all operational thresholds are tunable via Memory.settings"` [OK]
- [ ] 4.3 Métricas em `src/utils/stats.js` e compatibilidade com Prometheus
  - [x] Publicar sumário em `Memory.stats.highway` (fase dryRun, flags, lista topK de candidatos com custos e payback, counters evaluated/go/noGo/unknown). [OK]
  - [ ] Publicar sumário em `Memory.stats.highwayOps` (fase ativa, fontes conhecidas por tipo, operações em andamento, power e commodities depositados acumulados, energia e créditos investidos).
  - verify: `node --check src/utils/stats.js`

---

## Tranche 5 — Integração e Verificação Final (Lead)

- [ ] 5.1 Registrar `test/highwayResourceCases.js` em `test/smoke.js`
  - Executar suíte completa offline e garantir 0 FAIL.
  - verify: `node test/smoke.js "$(pwd)"` verde
- [ ] 5.2 Build de produção
  - verify: `npx grunt` compila `dist/main.js` sem erros
- [ ] 5.3 Atualização documental e observabilidade (Lead)
  - Atualizar linha 0212 em `specs/ROADMAP.md` e a seção de arquitetura em `specs/ARCHITECTURE.md`.
  - Adicionar gauges de highway ops ao `exporter.py` e painel de ROI de highway no `grafana.json`.
  - verify: conferência de documentação e validação de sintaxe JSON do dashboard
