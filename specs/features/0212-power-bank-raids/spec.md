# 0212 — Raids de power bank (cautela com vizinho agressivo)

- **Status:** spec
- **Owner:** Arkemenes (via agente)
- **Created:** 2026-10-28

> **Nota de contexto e evidência:** O levantamento inicial do código está em
> [`inputs/scout-code-map.md`](inputs/scout-code-map.md). As âncoras principais
> (`src/structures/observer.js`, `src/rooms/intel.js`, `src/utils/activity.js`,
> `src/utils/powerEconomics.js`, `src/utils/hostiles.js`, `src/rooms/raiding.js`)
> foram verificadas na especificação. Lacunas e parâmetros não instrumentados
> foram convertidos em defaults conservadores na seção **Open questions** e
> mapeados para reconciliação na tarefa 0.1 de `tasks.md`.

---

## Problem

Hoje a única fonte automatizada de power é a compra no mercado via terminal
([0210](../0210-power-market-buy/spec.md)), liberada sob o critério de payback em
até 90 dias (`power.maxPaybackDays`). No entanto, o suprimento no mercado pode
tornar-se escasso, com spreads elevados ou liquidez insuficiente, travando o
avanço do Global Power Level (GPL) e a evolução do PowerCreep (`Smooth Operator`,
ROADMAP 0214 / 0150).

Power banks surgem naturalmente nas highways do mapa (salas onde coordenada $x$
ou $y$ é múltiplo de 10) contendo entre 500 e 10.000 unidades de power. Contudo,
o bot atualmente **não possui qualquer capacidade de colher power banks**:
1. `src/structures/powerSpawn.js:1-8` documenta power bank raids expressamente
   como "fora de escopo";
2. `src/rooms/intel.js:102-105` filtra explicitamente `STRUCTURE_POWER_BANK` do
   scan de estruturas hostis, descartando visão e dados do banco;
3. Não há varredura de highways pelo Observer (`src/structures/observer.js`), nem
   registro de `power`, `hits`, `ticksToDecay` ou posições livres no intel;
4. Não há modelo de combate de squad adaptado à mecânica de reflexão de dano do
   power bank (50% do dano volta ao atacante, exigindo healers dedicados e
   proporções exatas de cura);
5. Não há coordenação de haulers temporizados para coletar o drop antes do decay
   no chão;
6. **Ameaça de competidor agressivo:** Um jogador vizinho agressivo (o bot já
   mantém `Warrobot10` como hostil padrão em `src/utils/hostiles.js:3`) realiza
   raids de power bank com alta frequência. Enviar squads sem verificação de
   presença rival, sem regra de chegada tardia (*arrive-late rule*) ou sem
   critério de abort arrisca perda total de creeps, desperdício de energia/boosts
   e abastecimento do inimigo com tombstones.
7. Falta integração com o registro de atividades do ROI da Tranche C da
   [0213](../0213-grafana-flows-roi/spec.md), impossibilitando avaliar se o raid
   foi mais barato ou mais caro que a compra direta no mercado.

---

## Desired outcome

O bot passa a identificar, planejar e executar raids de power bank nas highways
próximas de forma autônoma, estritamente lucrativa e com postura ultraconservadora
contra rivais:

1. **Detecção e Intel:** O Observer empire-wide agenda verificações periódicas em
   salas de highway dentro do alcance linear (`OBSERVER_RANGE = 10`), populando
   um registro leve de intel de power banks (`power`, `hits`, `ticksToDecay`,
   `pos`, `freeTiles` adjacentes transitáveis).
2. **Avaliação Econômica e Payback (0210 / 0213 Parity):** Todo candidato a raid
   passa pelo mesmo portal econômico da compra no mercado (`powerEconomics.evaluate`):
   o custo projetado da operação (energia de spawn de atacantes, curadores e
   haulers + boosts + frete + CPU) dividido pelo power esperado gera um custo
   unitário por power; o raid só é autorizado se o payback for $\le 90$ dias e
   o custo unitário for competitivo com o mercado. Cada raid aberto recebe uma
   atividade dedicada `powerRaid:<bank room>` via `src/utils/activity.js:idForCreep`,
   acumulando custos e receitas reais para apuração de ROI.
3. **Composição e Modelo de Dano:** Squads de combate operam em duplas (1 atacante
   + 1 curador) ou quartetos, respeitando a proporção de out-heal inegociável
   (1,25 partes de `HEAL` por parte de `ATTACK` sem boost, neutralizando os 50%
   de reflexão). O número de pares é dimensionado pelo espaço físico livre ao
   redor do banco e pela cadência necessária para destruir os 2.000.000 de hits
   antes do decay da estrutura e da expiração da vida útil dos creeps (1.500 ticks).
4. **Logística Sincronizada:** Haulers com partes `CARRY` proporcionais à carga
   são despachados com antecedência calculada para chegar ao banco poucos ticks
   antes da destruição, recolhendo o power imediatamente e entregando-o ao
   Storage/Terminal da base proprietária mais próxima, alimentando em seguida o
   Power Spawn.
5. **Modelo de Ameaça e Regras de Abort:** Verificação estrita de hostis na sala
   do banco e corredores adjacentes. Se qualquer rival com partes ofensivas ou de
   transporte for detectado no banco, aplica-se a regra de chegada tardia: o bot
   só engaja se puder terminar a destruição e recolher antes do tempo estimado do
   rival com margem de segurança; caso contrário, desiste imediatamente sem spawnar.
   Se um rival surgir durante o ataque ou a margem de cura for comprometida, a
   operação é abortada, os creeps recuam para a base e são reciclados no spawn
   para recuperar a energia residual.
6. **Rollout Gradual:** Rollout em 3 fases: Fase 1 (somente detecção e intel no
   heap/Memory sem spawn), Fase 2 (simulação de decisão dry-run em logs e stats),
   e Fase 3 (raids reais limitados a no máximo 1 operação ativa empire-wide com
   teto orçamentário rígido).

---

## In scope

- Módulo de intel dedicado `src/utils/powerBankIntel.js` para scan de highways,
  extração de atributos do banco (`power`, `hits`, `ticksToDecay`, `pos`,
  `freeTiles`) e purga de bancos destruídos/expirados.
- Integração da varredura de highways em `src/structures/observer.js` respeitando
  o orçamento compartilhado de 1 sala observada por tick empire-wide.
- Módulo planejador e econômico `src/utils/powerBankPlanner.js` com dimensionamento
  de squads (duos/quads), modelo de kill-time vs decay, temporização de haulers,
  scoring de candidatos e validação de payback contra `powerEconomics.evaluate`.
- Módulo de ciclo operacional `src/rooms/powerRaid.js` governando os estados:
  `scout` $\to$ `commit` $\to$ `assemble` $\to$ `travel` $\to$ `attack` $\to$
  `haul` $\to$ `deposit` $\to$ `close` (ou `abort` com recuo e reciclagem).
- Extensão de `src/utils/activity.js:idForCreep` e `parseId` para suportar o tipo
  de atividade `powerRaid:<bank room>`, integrando custos de spawn/boost/CPU e
  créditos de entrega na Tranche C da 0213.
- Modelo de ameaça em `src/utils/hostiles.js` e `src/utils/powerBankPlanner.js`:
  detecção de concorrentes agressivos (incluindo `Warrobot10` e hostis genéricos),
  cálculo de DPS do rival, regra de chegada tardia (*arrive-late rule*), checagem
  de margem de out-heal e gatilhos de abort.
- Reutilização e adaptação de roles e squads: `roles/looter.js` (ou `powerHauler`)
  para coleta e entrega, `roles/defenderStriker.js` / `roles/defenderMedic.js`
  ou roles dedicados de raid (`powerAttacker`, `powerHealer`) via `src/utils/squad.js`.
- Configuração modular em `Memory.settings.power.raid.*` via `src/utils/config.js`
  com flag master `power.raid.enabled` desligada por padrão (`false`).
- Persistência compacta de operações em `planStore` sob pseudo-chave `_powerRaids`
  (modelo da 0211/0213 C) respeitando o limite de 10 segmentos ativos, com espelho
  mínimo em `Memory.powerRaids`.
- Métricas em `Memory.stats.powerRaids` e compatibilidade para exporter do Prometheus.
- Testes unitários e de integração em `test/powerBankRaidCases.js` registrados em
  `test/smoke.js`.

---

## Out of scope

- Mineração de depósitos de commodities (*deposit mining* de silício, biomassa, etc.).
- Venda de power no mercado (o recurso obtido destina-se exclusivamente a GPL e
  operadores próprios via `powerEconomics` e `powerSpawn`).
- Ataques ofensivos contra bases, spawns ou controllers de jogadores (operações
  PvE estritamente limitadas a bancos neutros em highways).
- Combate direto/proativo contra squads de outros jogadores em highways (se o
  rival contestar, o bot prioriza abort e preservação de patrimônio em vez de guerra).
- Utilização de nukers ou power creeps em power banks.
- Modificação manual de painéis do Grafana ou deploy de containers neste worker
  (tarefa delegada ao lead).

---

## Game Mechanics & Constants

Toda a lógica matemática da funcionalidade baseia-se nas regras e constantes do
Screeps:

| Parâmetro | Valor / Fórmula | Descrição |
|-----------|-----------------|-----------|
| `POWER_BANK_HITS` | $2.000.000$ hits | Vida estática de qualquer power bank. |
| `POWER_BANK_DECAY` | $5.000$ ticks | Tempo máximo de existência do banco a partir do spawn. |
| `POWER_BANK_CAPACITY_MAX` | $500$ a $10.000$ power | Quantidade de power contida no banco. |
| `POWER_BANK_HIT_BACK` | $0,50$ ($50\%$) | Percentual de dano corpo-a-corpo refletido ao atacante. |
| `ATTACK_POWER` | $30$ dano / tick / parte | Dano unboosted de `ATTACK`. Boosts UH ($2\times$), UH2O ($3\times$), XUH2O ($4\times$). |
| `HEAL_POWER` | $12$ HP / tick / parte | Cura adjacente unboosted de `HEAL`. Boosts LO ($2\times$), LHO2 ($3\times$), XLHO2 ($4\times$). |
| `RANGED_HEAL_POWER` | $4$ HP / tick / parte | Cura à distância (alcance 2–3) unboosted. |
| `CARRY_CAPACITY` | $50$ unidades / parte | Capacidade de carga de cada parte `CARRY`. |
| `CREEP_LIFE_TIME` | $1.500$ ticks | Vida máxima de creeps não-claimers. |
| Razão de Cura / Ataque | $\frac{15}{12} = 1,25$ HEAL / ATTACK | Proporção necessária para neutralizar reflexão de $50\%$ sem boost. |
| Duo unboosted padrão | 20 ATTACK, 25 MOVE, 5 TOUGH + 25 HEAL, 25 MOVE | 600 DPS, 300 dano refletido / 300 cura / tick. Custo: 10.400 energia. |
| Trio de duos (3 pares) | 3 Atacantes + 3 Curadores | $1.800$ DPS total $\to \frac{2.000.000}{1.800} \approx 1.112$ ticks para matar. Cabe em 1 vida de creep. |

---

## Acceptance criteria

As strings entre aspas e código em inglês representam as assertions exatas a
serem validadas no smoke test (`test/powerBankRaidCases.js`).

### Detecção e Intel de Highways

1. `"0212 intel: observer records power bank hits, power, decay, pos, and free adjacent tiles without creating new room.find per tick"`
   — Ao ter visão de uma sala de highway com power bank, `powerBankIntel` extrai
   `hits`, `power`, `ticksToDecay`, coordenadas exatas e computa o número de
   tiles adjacentes caminháveis (`freeTiles`). Utiliza `roomCache` sem disparar
   múltiplos `room.find`.
2. `"0212 intel: power banks are detected only in highway rooms and filtered out of enemyStructures in intel.js"`
   — Bancos só são processados em salas onde $x \pmod{10} = 0$ ou $y \pmod{10} = 0$.
   O filtro existente em `src/rooms/intel.js:103` é respeitado, mantendo o banco
   fora da contagem de estruturas hostis de guerra.
3. `"0212 intel: stale or decayed power banks are pruned from intel and candidate list"`
   — Bancos com `ticksToDecay` expirado ou cuja sala foi observada sem a presença
   da estrutura são removidos do cache de intel e da lista de candidatos a raid.
4. `"0212 intel: highway scan shares the global observer budget without starving layout or visual requests"`
   — A varredura de highways consome apenas o slot do Observer empire-wide quando
   não há requisições pendentes de layout (`serveLayoutRequests`) ou observação
   manual urgente (`serveObserveRequests`), respeitando o intervalo
   `power.raid.observeInterval` (default 20 ticks).

### Scoring de Candidatos e Portais Econômicos

5. `"0212 scoring: candidate score balances power amount, decay headroom, travel distance, and room spawn capacity"`
   — Bancos são classificados por fórmula ponderada considerando volume de power
   líquido, distância em salas até a base proprietária mais próxima com terminal/power spawn,
   vagas adjacentes transitáveis ($\ge 2$) e tempo restante de vida.
6. `"0212 scoring: banks with power below power.raid.minPower or time-to-decay insufficient for travel plus kill time are rejected"`
   — Bancos com power $< \text{minPower}$ (default 3.000) ou cujo `ticksToDecay`
   seja menor que `(travelTime + timeToKill + assembleLeadTime)` são rejeitados
   com motivo explícito (`insufficient-time` / `low-power`).
7. `"0212 economics: raid net unit cost must satisfy powerEconomics.evaluate payback within power.maxPaybackDays"`
   — O custo unitário projetado do lote de power
   $$\text{unitCost} = \frac{\text{custo total de energia dos creeps} + \text{custo de boosts} + \text{custo de CPU}}{\text{power do banco}}$$
   é submetido a `powerEconomics.evaluate({ powerPrice: unitCost })`. O raid só
   recebe sinal verde se o veredito for `process` e o payback for $\le 90$ dias.
8. `"0212 economics: activity kind powerRaid:<bank room> registers spawn, renew, boost, and cpu costs via activity.idForCreep"`
   — Creeps de combate e transporte associados à operação recebem `activityId`
   no padrão `powerRaid:<bank room>`. Custos de corpo, renovação, boost e CPU
   são atribuídos exclusivamente a essa atividade no registro da 0213 C.
9. `"0212 economics: delivery of power to home storage or terminal credits activity value once using market snapshot valuation"`
   — Ao descarregar o power no Storage/Terminal da sala de origem, o valor total
   é creditado à atividade uma única vez, valorado pelo preço de mercado vivo
   (`market.snapshot()`), compondo o cálculo exato do ROI da operação.

### Composição de Squads e Modelo de Combate

10. `"0212 squad: duo composition pairs 1.25 HEAL parts per ATTACK part to out-heal 50% reflected damage unboosted"`
    — Em composições unboosted, para cada parte `ATTACK` (30 dano $\to 15$ reflexão),
    o squad designa pelo menos 1,25 partes de `HEAL` (12 cura adjacente),
    garantindo sobrevivência contínua do atacante sem recuo de cura.
11. `"0212 squad: squad kill-time model ensures total DPS finishes the 2M hits bank before creep lifetime and bank decay expire"`
    — O número de duplas alocadas multiplica o DPS total de modo que
    $$\text{tempo de abate} = \frac{2.000.000}{\text{DPS Total}} \le \min(\text{CREEP\_LIFE\_TIME} - \text{viagem}, \text{ticksToDecay} - \text{viagem}).$$
    Para 3 duos unboosted ($1.800$ DPS), o tempo de abate de $1.112$ ticks cabe
    na vida de 1 única geração de creeps.
12. `"0212 squad: attackers position only on walkable adjacent tiles while healers maintain range 1 heal distance"`
    — Se o banco possuir menos tiles livres transitáveis do que o número de
    atacantes planejados, o planejador limita a quantidade de atacantes ao número
    de vagas ou dimensiona boosts (T1/T2/T3) para cumprir o DPS naquelas vagas.
    Curadores operam imediatamente adjacentes aos atacantes.

### Logística de Transporte e Coleta

13. `"0212 hauler: hauler capacity is sized to bank power and timed to arrive within window before bank destruction"`
    — A frota de haulers soma capacidade $\ge \text{power}$ do banco. O spawn e
    a partida dos haulers são disparados quando os hits restantes do banco atingem
    $$\text{hitsTrigger} = \text{DPS Total} \times (\text{tempo de viagem do hauler} + \text{margem de segurança}),$$
    garantindo que cheguem à sala entre 10 e 50 ticks antes do banco quebrar.
14. `"0212 hauler: dropped power is scooped immediately and delivered to nearest owned room with power spawn or storage"`
    — Assim que a estrutura do banco decai em recurso no chão, os haulers
    priorizam recolher todo o drop antes que o decay natural do recurso consuma
    a carga, retornando diretamente para a sala proprietária designada.

### Modelo de Ameaça, Rival e Regras de Abort

15. `"0212 threats: rival squad with military or carry parts in target or corridor triggers immediate rejection or arrive-late abort"`
    — Presença de creeps hostis de qualquer jogador rival (incluindo `Warrobot10`)
    com partes `ATTACK`, `RANGED_ATTACK`, `HEAL` ou `CARRY` na sala do banco ou
    nas highways adjacentes impede o compromisso inicial.
16. `"0212 threats: arrive-late rule refuses banks where rival estimated kill time precedes our arrival plus safety margin"`
    — Se o rival já estiver atacando um banco, o planejador calcula o tempo
    estimado de abate do rival ($t_{\text{rival}} = \frac{\text{hits}}{\text{DPS}_{\text{rival}}}$).
    Se nossa chegada estimada for maior que $(t_{\text{rival}} - 100\text{ ticks})$,
    o bot descarta o banco para não fornecer escolta gratuita nem chegar tarde.
17. `"0212 threats: loss of heal margin or lethal hostile threat triggers squad retreat and creep recycling at nearest base"`
    — Durante a execução do ataque, se a margem de cura for rompida por dano
    externo ou se hostis armados ameaçarem haulers sem escolta, o estado muda
    para `abort`: creeps recuam para a base proprietária mais próxima e submetem-se
    a `recycleCreep()` para restituir energia ao spawn.
18. `"0212 threats: raid is inhibited if home room is under attack or defenseActive is true, preserving spawn-safe margin"`
    — O spawn de creeps de raid respeita o Princípio §9 da Constituição: se a
    sala-mãe tiver `defenseActive == true`, hostis presentes ou bucket crítico,
    o raid é pausado ou cancelado. A defesa de casa nunca é preterida.

### Persistência, Ciclo Operacional e CPU

19. `"0212 lifecycle: operation transitions deterministically through scout, commit, assemble, travel, attack, haul, deposit, close"`
    — A máquina de estados avança sequencialmente e registra cada transição no
    registro da operação. Atingido o estado `deposit`, a operação encerra-se em
    `close` e os slots são liberados.
20. `"0212 persistence: operation records persist across resets via planStore pseudo-key _powerRaids with minimal Memory footprint"`
    — Operações ativas e histórico recente persistem sob o segmento `_powerRaids`
    gerenciado por `planStore.js`, mantendo em `Memory.powerRaids` apenas ponteiros
    leves ($< 1$ KB), sobrevivendo a resets de heap e obedecendo o teto de 10
    segmentos ativos.
21. `"0212 cpu: power raid operations respect cpuTier gates, run under guard, and consume zero CPU when disabled or bucket low"`
    — Todo o ciclo de power bank roda sob `guard("powerRaid")` em `main.js`. Em
    faixas de bucket `critical` ($< 1000$), nenhum processamento de raid ou
    observação de highway é executado.
22. `"0212 rollout: phase 1 enables detection only, phase 2 runs dry-run decision simulation, phase 3 allows single active raid"`
    — Em Fase 1 (`power.raid.phase = 1`), apenas o intel de highways é alimentado;
    em Fase 2 (`phase = 2`), a decisão de go/no-go é simulada e logada sem spawns;
    em Fase 3 (`phase = 3`), raids reais são executados com limite rígido de 1
    operação simultânea (`power.raid.maxActive = 1`).
23. `"0212 config: power.raid.enabled defaults to false, and all operational thresholds are tunable via Memory.settings"`
    — A flag mestre `power.raid.enabled` é `false` por padrão. Distâncias máximas,
    limiar mínimo de power, tetos de energia e tempos de tolerância são lidos
    de `src/utils/config.js`.

---

## Constitution check

- **§1 CPU is the budget:**
  - Varredura de highways limita-se a 1 sala a cada $N$ ticks (default 20),
    apenas quando o Observer não tem requisições urgentes de layout/usuário.
  - Varredura de creeps nos bancos e em trânsito utiliza `utils/census.js` e
    `utils/roomCache.js`, sem qualquer `room.find` duplicado por tick.
  - Suspensão imediata de planejamento e combate em bucket `critical`.
- **§2 Memory is serialized every tick:**
  - O estado completo das operações e histórico de raids é persistido no
    segmento `_powerRaids` via `planStore.js` (fora do blob de `Memory`).
  - Em `Memory` reside apenas um sumário microscópico (`Memory.powerRaids = { activeId, status }`),
    garantindo impacto desprezível na serialização.
  - Nenhum objeto de jogo de Screeps é gravado em `Memory` (somente strings de ID
    e coordenadas numéricas).
- **§3 Fail soft:**
  - O despacho em `main.js` é envolvido em `guard("powerRaid")`.
  - Falha de comunicação com o Observer, corrupção de segmento ou morte prematura
    de creep transiciona a operação para `abort` sem interromper o loop principal.
- **§4 Deterministic and testable offline:**
  - Conjunto completo de testes em `test/powerBankRaidCases.js` exercitando
    intel, scoring, razão de cura, chegada tardia de rival, temporização de haulers
    e persistência via mock de `Game`, `Memory` e `RawMemory`.
- **§5 Roles are thin, utils own cross-cutting concerns:**
  - Lógica de cálculo de rotas em `src/utils/routing.js`, intel em
    `src/utils/powerBankIntel.js`, planejamento em `src/utils/powerBankPlanner.js`
    e ciclo operacional em `src/rooms/powerRaid.js`. Os roles apenas executam
    intents de ataque, cura e movimentação.
- **§6 Config over hardcode:**
  - Todos os parâmetros configuráveis residem em `Memory.settings.power.raid.*`
    com fallbacks seguros centralizados em `src/utils/config.js`.
- **§7 Prefer the no-op:**
  - Sem bancos viáveis ou com payback desfavorável, nenhum creep é spawnado e
    nenhuma rota é calculada. O estado de espera é um no-op de custo próximo a zero.
- **§9 Spending cascade (crítico $\to$ saudável $\to$ ótimo):**
  - Raids de power bank situam-se na faixa **ótima / opcional**. Qualquer sinal
    de pressão defensiva na base (`defenseActive`), falta de energia para spawns
    críticos (miners/haulers/upgraders essenciais) ou bucket baixo inibe
    imediatamente o spawn de raids.

---

## Open questions & Defaults

1. **Cadência e alcance do Observer para highways:**
   - *Decisão / Default:* Escanear highways dentro do raio Chebyshev de 10 salas
     (`OBSERVER_RANGE = 10`) a cada `power.raid.observeInterval` (default 20 ticks),
     intercalado com o `throttledExplore` normal quando não houver requisições
     pendentes do usuário.
2. **Dimensionamento de Squad (Unboosted vs Boosted):**
   - *Decisão / Default:* Padrão base unboosted composto por 3 duplas (3 atacantes
     com 20 ATTACK + 25 MOVE + 5 TOUGH e 3 curadores com 25 HEAL + 25 MOVE),
     gerando $1.800$ DPS e destruindo o banco em $\sim 1.112$ ticks. Boosts só
     serão ativados se o banco tiver menos de 3 vagas livres transitáveis e os
     compostos estiverem abundantes em estoque próprio.
3. **Regra de Chegada Tardia (*Arrive-Late Rule*) contra Rivais:**
   - *Decisão / Default:* Se um competidor (como `Warrobot10`) estiver atacando
     o banco, o tempo até a morte estimada pelo rival é comparado com nosso
     tempo de viagem + reunião. Se não pudermos chegar com pelo menos 100 ticks
     de folga antes da morte e sem garantia de superioridade militar, o banco é
     descartado como no-go.
4. **Comportamento pós-abort:**
   - *Decisão / Default:* Creeps vivos de uma operação abortada recuam para a
     sala proprietária mais próxima e acionam `recycleCreep()` no spawn para
     restituir até 100% da energia residual dos corpos ao storage/spawn.
5. **Persistência de Segmento vs Limite de 10 Segmentos:**
   - *Decisão / Default:* Utilizar a pseudo-chave `_powerRaids` no `planStore`
     apenas sob demanda (quando houver operação ativa ou histórico a consolidar),
     mantendo o cache de operações ativas no heap com cópia mínima em `Memory.powerRaids`.

---

## Revisão do lead (2026-10-29) — correções obrigatórias antes de implementar

1. **Margem de cura.** A razão `15/12 = 1,25` HEAL por ATTACK é apenas o **ponto de equilíbrio**
   (15 de dano refletido por parte de ATTACK contra 12 de cura por parte de HEAL): com 20 ATTACK e
   25 HEAL a cura é exatamente igual ao reflexo, sem folga para tick perdido, curador fora de
   alcance ou dano de um rival. A composição padrão deve ter **margem configurável**
   (`power.raid.healMargin`, default 1,25 → razão efetiva 1,56). Com o teto de 50 partes por creep
   (25 HEAL + 25 MOVE no curador): **16 ATTACK + 16 MOVE (+ TOUGH opcional) por atacante**,
   480 dano/tick e 240 refletido contra 300 de cura. O dimensionamento de duplas, o tempo de abate e
   o custo da spec (3 duos / 1.800 DPS / 1.112 ticks) devem ser recalculados com essa composição
   (4 duos = 1.920 DPS ≈ 1.042 ticks, ~38 mil de energia só nos creeps de combate) — tarefa 0.1.
2. **Custo em créditos, não só em energia.** A energia vale ~33–35 créditos neste mercado
   (`market.fairPrice.energy`), então um raid de ~38 mil de energia em creeps custa ordem de
   ~1,3 milhão de créditos, fora haulers e boosts. O portal de payback (0210) pode muito bem
   reprovar **todos** os bancos; a fase 2 (dry-run) existe para medir isso com preços reais antes de
   qualquer spawn, e a spec não assume que a fase 3 vá acontecer.
3. **Fase 3 só com aprovação do usuário.** A passagem das fases 1→2→3 e a flag
   `power.raid.enabled` em produção dependem de decisão explícita do usuário, com os números do
   dry-run em mãos (custo por power contra preço de mercado, bancos candidatos, ameaças vistas).
