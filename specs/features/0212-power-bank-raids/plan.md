# 0212 — Raids de power bank — Plan

Derivado de `spec.md`. Alinhado às diretrizes de arquitetura do repositório
([`specs/ARCHITECTURE.md`](../../ARCHITECTURE.md)), à Constituição
([`specs/constitution.md`](../../constitution.md)), ao portal econômico da
[0210](../0210-power-market-buy/spec.md) e ao registro de ROI da Tranche C da
[0213](../0213-grafana-flows-roi/spec.md).

---

## Approach

A funcionalidade é desenhada em quatro pilares desacoplados, minimizando o impacto
em CPU e garantindo segurança total contra perdas econômicas e militares:

1. **Intel e Varredura de Highways (`src/utils/powerBankIntel.js`):**
   - O Observer empire-wide agenda observações de salas de highway dentro do raio
     Chebyshev de 10 salas (`OBSERVER_RANGE = 10`), respeitando a cota global de 1
     sala por tick. A varredura só roda na ausência de requisições pendentes de
     usuário ou layout.
   - Ao obter visão de uma highway, `powerBankIntel` extrai o banco de power
     (`power`, `hits`, `ticksToDecay`, `pos`) e calcula a quantidade de tiles
     adjacentes caminháveis (`freeTiles`). Bancos decaídos ou destruídos são
     expurgados do cache.
2. **Planejador e Portais Econômicos (`src/utils/powerBankPlanner.js`):**
   - **Candidate Scoring:** Avalia bancos por uma pontuação combinada de volume de
     power ($\ge \text{minPower}$, default 3.000), distância até a base com
     power spawn/terminal mais próxima, folga de tempo ($t_{\text{decay}} > t_{\text{travel}} + t_{\text{kill}}$)
     e capacidade de spawn livre da base.
   - **Economic Gate (0210 Parity):** Projeta o custo total do raid (energia de
     combate + haulers + boosts + CPU) e calcula o custo unitário por power.
     Submete a `powerEconomics.evaluate({ powerPrice: unitCost })`; a operação só
     avança se o payback for $\le 90$ dias e o custo unitário for vantajoso em
     relação ao mercado.
   - **Threat Model & Arrive-Late Rule:** Avalia a presença de rivais (ex.: `Warrobot10`
     ou hostis genéricos). Se o rival já estiver atacando, calcula o tempo estimado
     para o rival matar o banco; se nossa chegada for posterior ou sem margem
     mínima de 100 ticks antes do abate, o banco é rejeitado.
3. **Máquina de Estados Operacional (`src/rooms/powerRaid.js`):**
   - Conduz o ciclo de vida: `scout` $\to$ `commit` $\to$ `assemble` $\to$ `travel`
     $\to$ `attack` $\to$ `haul` $\to$ `deposit` $\to$ `close`.
   - Se ocorrer perda da margem de cura ou chegada de ameaça rival intransponível,
     transiciona para `abort`: os creeps recuam para a base e são reciclados
     (`recycleCreep()`) para recuperar energia.
4. **Atribuição de ROI e Persistência (`src/utils/activity.js` / `powerRaidStore.js`):**
   - Todo creep recebe `activityId = "powerRaid:<bank room>"` via `idForCreep`.
     Custos de spawn, renovação, boost e CPU são acumulados automaticamente.
   - A entrega do power no Storage/Terminal credita o valor na atividade uma única
     vez via `market.snapshot()`.
   - O histórico e estado operacional persistem no segmento `_powerRaids` via
     `planStore.js`, mantendo `Memory.powerRaids` mínimo ($< 1$ KB).

---

## Modules

### New

| Path | Responsibility |
|------|----------------|
| `src/utils/powerBankIntel.js` | Varredura de highways pelo Observer, extração de dados do banco (`hits`, `power`, `decay`, `freeTiles`), indexação de visões e purga de expirados. |
| `src/utils/powerBankPlanner.js` | Scoring de candidatos, dimensionamento de squad (duos/quads), modelo de DPS vs kill-time, temporização de haulers, checagem de payback e regra de chegada tardia de rivais. |
| `src/rooms/powerRaid.js` | Máquina de estados do ciclo operacional (`scout` $\to$ `close` / `abort`), coordenação de movimento em comboio, despacho e reciclagem de creeps. |
| `src/utils/powerRaidStore.js` | Persistência de operações e histórico sob a pseudo-chave `_powerRaids` no `planStore`, respeitando limite de 10 segmentos ativos. |
| `test/powerBankRaidCases.js` | Bateria de testes offline cobrindo intel, scoring, economia de payback, proporção de out-heal, regras de ameaça rival e ciclo de vida. |

### Changed

| Path | Change |
|------|--------|
| `src/structures/observer.js` | Integração do gancho de scan de highways em `explorePriority`, respeitando prioridade de layout e observe console. |
| `src/rooms/intel.js` | Notificação a `powerBankIntel` ao avistar `STRUCTURE_POWER_BANK` em highway, sem poluir `FIND_HOSTILE_STRUCTURES`. |
| `src/utils/activity.js` | Suporte ao kind `powerRaid:<bank room>` em `idFor`, `idForCreep` e `parseId` para ROI da Tranche C (0213). |
| `src/utils/config.js` | Definição das configurações padrão sob `power.raid.*`. |
| `src/utils/stats.js` | Publicação do sumário de raids em `Memory.stats.powerRaids`. |
| `src/main.js` | Inclusão de `guard("powerRaid", powerRaid.run)` antes de `guard("terminalOps")` / `guard("powerPurchase")`. |
| `test/smoke.js` | Registro de `test/powerBankRaidCases.js` na suíte de testes offline. |

---

## Squad Composition & Kill-Time Model

### 1. Mecânica de Combate e Out-Heal Inegociável

- **Reflexão de Dano:** Power banks devolvem 50% de todo dano recebido diretamente
  ao atacante corpo-a-corpo (`ATTACK`).
- **Poder Unboosted:**
  - 1 parte `ATTACK` = 30 dano $\implies 15$ de reflexão por tick.
  - 1 parte `HEAL` (adjacente, alcance 1) = 12 de cura por tick.
- **Proporção Crítica de Cura:**
  $$\text{Razão} = \frac{15}{12} = 1,25 \text{ partes de HEAL por parte de ATTACK}.$$
- **Design do Duo Unboosted Padrão (2 creeps):**
  - **Atacante (50 partes):** 20 `ATTACK`, 25 `MOVE`, 5 `TOUGH`
    - Custo: $20 \times 80 + 25 \times 50 + 5 \times 10 = 2.900$ energia.
    - Dano: $20 \times 30 = 600$ DPS $\implies 300$ reflexão/tick.
  - **Curador (50 partes):** 25 `HEAL`, 25 `MOVE`
    - Custo: $25 \times 250 + 25 \times 50 = 7.500$ energia.
    - Cura: $25 \times 12 = 300$ HP/tick (adjacente ao atacante).
  - **Total por Duo:** 2 creeps, $10.400$ energia, 600 DPS líquido seguro.

### 2. Dimensionamento da Força e Tempo de Abate (*Kill-Time*)

- **Hits do Banco:** $2.000.000$ hits.
- **Vida do Creep:** $1.500$ ticks.
- **Tempo de Viagem Médio:** 150 a 200 ticks.
- **Janela Útil de Ataque:** $\sim 1.250$ ticks por geração de creeps.
- **Tabela de Cenários de DPS:**

| Composição | Creeps | Custo Energia | DPS Total | Ticks para Matar | Viabilidade em 1 Geração |
|------------|--------|---------------|-----------|------------------|--------------------------|
| 1 Duo | 2 | 10.400 | 600 | 3.333 ticks | Não (exige 3 gerações) |
| 2 Duos | 4 | 20.800 | 1.200 | 1.667 ticks | Não (exige 2 gerações) |
| **3 Duos (Padrão)** | **6** | **31.200** | **1.800** | **1.112 ticks** | **Sim** ($1.112 + 200 = 1.312 < 1.500$) |
| 4 Duos | 8 | 41.600 | 2.400 | 833 ticks | Sim (muito rápido, exige 4 vagas) |

- **Restrição de Terreno Adjacente (`freeTiles`):**
  - Cada atacante precisa de 1 tile livre adjacente ao banco.
  - Se $\text{freeTiles} \ge 3$: despacha 3 Duos unboosted.
  - Se $\text{freeTiles} = 2$: 2 atacantes unboosted levariam 1.667 ticks (inviável em 1 geração).
    Nesse caso, a operação só é aprovada se houver autorização para **Boost T1** (UH para ataque $2\times$ = 1.200 DPS cada; LO para cura $2\times$ = 24 cura/parte),
    ou se houver tempo de decay suficiente para escalonar 2 ondas de spawn.

---

## Logística de Transporte e Dimensionamento de Haulers

- **Capacidade `CARRY`:** 50 unidades de recurso por parte.
- **Fórmula de Haulers:**
  $$\text{Partes CARRY necessárias} = \left\lceil \frac{\text{power do banco}}{50} \right\rceil.$$
- **Hauler RCL 8 Típico:** 25 `CARRY`, 25 `MOVE` (capacidade: 1.250 power; custo: 2.500 energia).
  - Banco de 5.000 power: 4 haulers (5.000 capacidade; 10.000 energia).
  - Banco de 8.000 power: 7 haulers (8.750 capacidade; 17.500 energia).
- **Temporização do Despacho dos Haulers:**
  - Haulers não devem esperar na sala do banco (vulnerabilidade a hostis e gasto de TTL).
  - O spawn/partida é acionado quando os hits restantes do banco atingem:
    $$\text{hitsTrigger} = \text{DPS Total} \times (\text{tempo de spawn} + \text{tempo de viagem} + \text{folga de 30 ticks}).$$
  - Exemplo: 3 Duos ($1.800$ DPS), viagem de 150 ticks, spawn em 3 spawns simultâneos (150 ticks) $\implies \text{hitsTrigger} = 1.800 \times (150 + 150 + 30) = 594.000$ hits.
  - Haulers chegam à sala quando o banco está a $< 50.000$ hits, recolhem o drop no tick seguinte à morte e retornam imediatamente.

---

## Threat Model & Regras de Abort

### 1. Detecção do Rival e Regra de Chegada Tardia (*Arrive-Late Rule*)

- **Alvos Hostis:** Qualquer creep de jogador não-aliado (conforme `src/utils/hostiles.js`)
  que possua partes `ATTACK`, `RANGED_ATTACK`, `HEAL` ou `CARRY`.
- **Cenário 1 — Rival Já Atacando:**
  - O banco tem hits reduzidos ($< 2.000.000$) e creeps de combate do rival estão presentes.
  - Calcula o DPS do rival ($\text{DPS}_{\text{rival}}$) somando suas partes de ataque/ranged e boosts.
  - Estima o tempo para o rival quebrar o banco:
    $$t_{\text{rival}} = \frac{\text{hits restantes}}{\text{DPS}_{\text{rival}}}.$$
  - Estima nosso tempo total para engajar:
    $$t_{\text{nosso}} = t_{\text{assemble}} + t_{\text{viagem}}.$$
  - **Regra de Chegada Tardia:** Se $t_{\text{nosso}} \ge t_{\text{rival}} - 100\text{ ticks}$,
    o banco é **rejeitado imediatamente** (`refused:arrive-late`). Não commitamos.
- **Cenário 2 — Presença de Rival em Highway Adjacente:**
  - Creeps militares do rival em trânsito no corredor bloqueiam o commit do raid
    (`refused:rival-in-corridor`).

### 2. Gatilhos de Abort em Andamento

- Se um rival armado invadir a sala enquanto estamos batendo no banco:
  - Avalia se nossos curadores conseguem absorver o dano do rival + o dano refletido do banco com folga de $20\%$.
  - Se a margem for violada: transiciona para `abort`.
- Se creeps hostis com ataque aproximarem-se dos haulers sem escolta:
  - Haulers recuam uma sala imediatamente.
- Se o banco decair antes de morrer por erro de timing:
  - Squad transiciona para `abort`.

### 3. Protocolo de Recuo e Reciclagem (*Retreat & Recycle*)

- Em estado `abort` ou após a conclusão do raid:
  - Creeps vivos não ficam ociosos gastando TTL.
  - Retornam para a base proprietária mais próxima com spawn e executam `spawn.recycleCreep(creep)`.
  - Isso recupera proporcionalmente até 100% da energia restante dos corpos,
    mitigando drasticamente o prejuízo de operações canceladas.

---

## Economic Gate & Activity ROI (0210 / 0213 Parity)

1. **Cálculo de Custo Unitário Projetado:**
   $$C_{\text{total}} = (E_{\text{squad}} + E_{\text{haulers}}) \times \text{fairPrice}(\text{"energy"}) + C_{\text{boosts}} + C_{\text{cpu}}.$$
   $$\text{unitCost} = \frac{C_{\text{total}}}{\text{power do banco}}.$$
2. **Submissão a `powerEconomics.evaluate({ powerPrice: unitCost })`:**
   - O veredito deve retornar `status: "process"` e `paybackDays` $\le 90$.
   - Caso retorne `hold` ou `paybackDays` $> 90$, a operação é abortada na fase de commit.
3. **Atribuição em `src/utils/activity.js`:**
   - Creeps recebem `activityId = "powerRaid:" + bankRoom`.
   - Spawns registram custo de energia em `activity.recordSpawn()`.
   - Transferência de power no storage/terminal chama `activity.recordDelivery()`.
   - ROI publicado na Tranche C da 0213: $\text{ROI} = \frac{\text{Valor Entregue} - \text{Custo Total}}{\text{Custo Total}}$.

---

## Data Shapes

### 1. Configuração (`Memory.settings.power.raid.*`)

```javascript
Memory.settings.power = Memory.settings.power || {};
Memory.settings.power.raid = {
    enabled: false,              // Master flag (padrão FALSE para deploy seguro)
    phase: 1,                    // 1: Intel only, 2: Dry-run simulation, 3: Live raids
    minPower: 3000,              // Volume mínimo para autorizar raid
    maxDistance: 4,              // Distância máxima em salas de highway
    maxActive: 1,                // Máximo de raids simultâneos empire-wide
    observeInterval: 20,         // Ticks entre checagens de highway pelo observer
    minFreeTiles: 2,             // Mínimo de tiles livres ao redor do banco
    safetyMarginTicks: 100,      // Folga para a arrive-late rule contra rivais
    budgetEnergyCap: 60000,      // Teto máximo de energia por raid
};
```

### 2. Memória Operacional (`Memory.powerRaids`)

```javascript
Memory.powerRaids = {
    activeId: null,              // Ex: "powerRaid:W10N50:8392100" ou null
    summary: {
        lastRaidTick: 0,
        completedRaids: 0,
        abortedRaids: 0,
        totalPowerDeposited: 0,
        totalEnergySpent: 0,
    }
};
```

### 3. Registro no Heap (`powerBankIntel.heapBanks`)

```javascript
// Chaveado por nome da sala da highway:
{
    "W10N50": {
        id: "654321...",
        power: 6500,
        hits: 2000000,
        ticksToDecay: 4800,
        pos: { x: 25, y: 12, roomName: "W10N50" },
        freeTiles: 4,
        walkablePositions: [{ x: 24, y: 12 }, ...],
        discoveredAt: 8392000,
        lastObserved: 8392000,
        hostiles: [],            // Creeps hostis avistados na sala
    }
}
```

### 4. Segmento Persistido (`planStore` pseudo-chave `_powerRaids`)

```javascript
{
    v: 1,
    magic: "powerRaids",
    activeOperations: [
        {
            id: "powerRaid:W10N50:8392100",
            state: "attack",      // scout|commit|assemble|travel|attack|haul|deposit|close|abort
            bankRoom: "W10N50",
            homeRoom: "W7N49",
            power: 6500,
            initialHits: 2000000,
            squadId: "squad-8392100",
            haulers: ["hauler-1", "hauler-2"],
            startedAt: 8392100,
            projectedCost: 41200,
            unitCost: 6.33,
            paybackDays: 45.2,
        }
    ],
    history: [ ... ]             // Últimos 10 raids encerrados
}
```

---

## How It Satisfies the Constitution

- **§1 CPU is the budget:**
  - Varredura de highways executada com cadência diluída (1 sala a cada 20 ticks).
  - Varredura de creeps nos bancos reaproveita `census.allOwned()` e `roomCache`.
  - Operação desativa-se automaticamente quando `Game.cpu.bucket < 1000`.
- **§2 Memory is serialized every tick:**
  - `Memory.powerRaids` contém somente referências leves ($< 1$ KB).
  - O estado estruturado reside no heap e é arquivado no segmento `_powerRaids`
    do `planStore` somente em transições de estado.
  - IDs de objetos de jogo são armazenados como strings, nunca referências diretas.
- **§3 Fail-soft:**
  - Chamada em `main.js` protegida por `guard("powerRaid")`.
  - Morte precoce de creeps ou perda de visão aciona transição segura para `abort`.
- **§4 Testable offline:**
  - `test/powerBankRaidCases.js` valida deterministicamente as razões de cura,
    cálculos de DPS, regras de timing de haulers e a máquina de estados.
- **§6 Config over hardcode:**
  - Todos os limiares (power mínimo, distância máxima, margem contra rival,
    budget de energia) lidos via `src/utils/config.js`.
- **§9 Spending cascade:**
  - Raids pertencem à faixa **ótima**. Havendo pressão em bases próprias
    (`defenseActive`), spawn de reposição crítica ou carência de energia, raids
    são suspensos imediatamente.

---

## Risks & Mitigations

| Risco | Impacto | Mitigação |
|-------|---------|-----------|
| Rival agressivo (`Warrobot10`) rouba o power no final | Perda do power e do gasto de ataque | Regra de chegada tardia (*arrive-late rule*), monitoramento de corridors adjacentes e abort com recuo imediato se o rival contestar com superioridade. |
| Curadores não aguentam reflexão do banco | Morte de atacantes | Invariante matemática rígida de 1,25 partes de `HEAL` por parte de `ATTACK` unboosted. |
| Haulers chegam tarde e o power decai no chão | Perda do recurso colhido | Haulers despachados antecipadamente com base no `hitsTrigger` indexado ao DPS do squad. |
| Gasto de energia no raid desfalca defesa de bases | Risco de invasão | Respeito à cascata do §9: raids só spawnados se o storage tiver folga e nenhuma sala estiver em defesa ativa. |
| Consumo de CPU elevado por pathfinding em highway | Queda de bucket | Movimento em comboio, cache de rotas em highway de longa duração e gates rígidos de bucket. |

---

## Rollback

Para desativar imediatamente qualquer atividade de power bank raids em produção:

```javascript
Memory.settings.power.raid.enabled = false;
```

A alteração faz com que `powerRaid.run()` retorne imediatamente sem executar
lógica de observação, spawn ou ataque. Creeps já spawnados recuam para reciclagem.
