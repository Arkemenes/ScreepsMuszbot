# 0212 — Coleta de recursos de highway (power banks e deposits) — Plan

Derivado de `spec.md`. Alinhado às diretrizes de arquitetura do repositório
([`specs/ARCHITECTURE.md`](../../ARCHITECTURE.md)), à Constituição
([`specs/constitution.md`](../../constitution.md)), ao portal econômico da
[0210](../0210-power-market-buy/spec.md), ao registro de ROI da Tranche C da
[0213](../0213-grafana-flows-roi/spec.md) e à política industrial de commodities
([0111 / 0116 / 0124](../../ARCHITECTURE.md#refining-and-reaction-lab-policy)).

---

## Approach

A funcionalidade é estruturada em quatro pilares desacoplados, minimizando o impacto
em CPU e garantindo proteção total contra perdas econômicas e militares:

1. **Intel e Varredura Unificada de Highways (`src/utils/highwayIntel.js`):**
   - O Observer empire-wide agenda observações de salas de highway dentro do raio
     linear de 10 salas (`OBSERVER_RANGE = 10`), respeitando a cota global de 1 sala
     por tick. A varredura só roda na ausência de requisições pendentes de usuário
     ou layout (`serveLayoutRequests`).
   - Ao obter visão de uma highway, `highwayIntel` detecta fontes de recursos:
     - `powerBank` via busca filtrada em `roomCache`;
     - `deposit` via `FIND_DEPOSITS`.
   - Extrai atributos completos: `kind` (`powerBank` | `deposit`), `resource`
     (`power`, `silicon`, `metal`, `biomass`, `mist`), `hits` ou `cooldown`,
     `ticksToDecay`, coordenadas exatas e tiles adjacentes transitáveis (`freeTiles`).
   - Alvos decaídos, destruídos ou com cooldown excessivo são expurgados do cache.
2. **Planejador, Modelos Físicos e Portais Econômicos (`src/utils/highwayPlanner.js`):**
   - **Candidate Scoring:** Avalia oportunidades por fórmula ponderada de volume,
     distância até a base com storage/terminal mais próxima, folga de decay e
     capacidade de spawn livre.
   - **Modelo de Combate para Power Banks (Margem de Cura Obrigatória):**
     - Aplica a margem de cura real (`highway.powerBanks.healMargin = 1.25` sobre o
       equilíbrio de 1,25 $\implies$ razão efetiva de 1,56 `HEAL` por `ATTACK`);
     - Duo unboosted: Atacante 16 ATTACK + 16 MOVE + 18 TOUGH ($2.260$ energia,
       480 dano $\to 240$ reflexão) + Curador 25 HEAL + 25 MOVE ($7.500$ energia,
       300 cura/tick adjacente);
     - Força padrão de 4 duos ($1.920$ DPS total, tempo de abate $\sim 1.042$ ticks),
       viável dentro da vida de 1 geração de creeps ($1.500$ ticks).
   - **Modelo de Exaustão para Deposits (Curva Exponencial e Ponto de Corte):**
     - Harvester padrão: 25 WORK + 5 CARRY + 15 MOVE ($3.500$ energia, $122.500$ créditos);
     - Extração: 1 recurso/tick por parte WORK (25 unidades por colheita);
     - Cooldown exponencial: $\text{CD} = \lceil 0,001 \times \text{totalHarvested}^{1,2} \rceil$;
     - Ponto de corte rígido em $\text{CD} \ge \text{maxCooldown}$ (default 100 ticks).
   - **Economic Gate & Precificação Real da Energia (~35 cr):**
     - Cota a energia gasta a valor de mercado (`market.fairPrice.energy` ~33–35 créditos);
     - Power banks: custo unitário submetido a `powerEconomics.evaluate({ powerPrice: unitCost })`
       exigindo payback $\le 90$ dias;
     - Depósitos: exige receita projetada em créditos superior a todos os custos
       de energia, boosts e CPU ($R_{\text{créditos}} > C_{\text{total}}$).
   - **Threat Model & Arrive-Late Rule:**
     - Detecção de rivais (ex.: `Warrobot10`) no alvo ou em corredores adjacentes;
     - Regra de chegada tardia: calcula o tempo estimado de término do rival ($t_{\text{rival}}$).
       Se $t_{\text{nosso}} \ge t_{\text{rival}} - 100\text{ ticks}$, rejeita imediatamente.
3. **Máquina de Estados Operacional (`src/rooms/highwayOps.js`):**
   - Conduz o ciclo de vida: `scout` $\to$ `commit` $\to$ `assemble` $\to$ `travel` $\to$
     `operate` (`attack` | `harvest`) $\to$ `haul` $\to$ `deposit` $\to$ `close`.
   - Se houver perda da margem de cura ou surgimento de ameaça rival armed, transiciona
     para `abort`: creeps recuam para a base e são reciclados no spawn via `recycleCreep()`.
   - Entrega física de commodities e power exclusivamente no **Storage** ou **Terminal**
     da base proprietária, integrando-se naturalmente ao `craftPlanner.js` e `resourcePolicy.js`.
4. **Atribuição de ROI e Persistência (`src/utils/activity.js` / `src/utils/highwayStore.js`):**
   - Todo creep de highway recebe `activityId = "highway:" + kind + ":" + roomName`
     (ex.: `highway:powerBank:W10N50` ou `highway:deposit:W20N30`).
   - Custos de spawn, renovação, boost e CPU são acumulados no registro da 0213 C.
   - A entrega do recurso credita o valor na atividade uma única vez via `market.snapshot()`.
   - O histórico e estado operacional persistem no segmento `_highwayOps` via `planStore.js`,
     mantendo `Memory.highwayOps` mínimo ($< 1$ KB).

---

## Modules

### New

| Path | Responsibility |
|------|----------------|
| `src/utils/highwayIntel.js` | Varredura de highways pelo Observer, detecção de fontes (`powerBank` e `deposit`), extração de dados (`hits`, `cooldown`, `resource`, `decay`, `freeTiles`), indexação e purga de expirados. |
| `src/utils/highwayPlanner.js` | Scoring de candidatos, dimensionamento de combate para power banks (margem de cura), dimensionamento de harvesters e curva de exaustão para depósitos, temporização de haulers, checagem de payback econômico e regras de rivais. |
| `src/rooms/highwayOps.js` | Máquina de estados do ciclo operacional (`scout` $\to$ `close` / `abort`), coordenação de movimento em comboio, despacho e reciclagem de creeps. |
| `src/utils/highwayStore.js` | Persistência de operações e histórico sob a pseudo-chave `_highwayOps` no `planStore`, respeitando limite de 10 segmentos ativos. |
| `test/highwayResourceCases.js` | Bateria de testes offline cobrindo abstração unificada, intel de highway, curva de cooldown de depósitos, margem de cura de power banks, economia com energia a 35 cr, regras de ameaça rival e ciclo de vida. |

### Changed

| Path | Change |
|------|--------|
| `src/structures/observer.js` | Integração do gancho de scan de highways em `explorePriority`, respeitando prioridade de layout e console. |
| `src/rooms/intel.js` | Notificação a `highwayIntel` ao avistar `STRUCTURE_POWER_BANK` ou `FIND_DEPOSITS` em highways, mantendo-os fora de `FIND_HOSTILE_STRUCTURES`. |
| `src/utils/activity.js` | Suporte ao kind `highway:<kind>:<room>` em `idFor`, `idForCreep` e `parseId` para ROI da Tranche C (0213). |
| `src/utils/config.js` | Definição das configurações sob `highway.powerBanks.*` e `highway.deposits.*`, com fallbacks retrocompatíveis para `power.raid.*`. |
| `src/utils/stats.js` | Publicação do sumário de operações em `Memory.stats.highwayOps`. |
| `src/main.js` | Inclusão de `guard("highwayOps", highwayOps.run)` antes de `guard("terminalOps")` / `guard("powerPurchase")`. |
| `test/smoke.js` | Registro de `test/highwayResourceCases.js` na suíte de testes offline. |

---

## Combat & Harvester Models

### 1. Modelo de Combate para Power Banks (Margem de Cura Inegociável)

- **Mecânica de Reflexão:** 50% do dano causado pelo atacante corpo-a-corpo volta como dano sofrido.
- **Valores Unboosted:**
  - 1 parte `ATTACK` = 30 dano $\implies 15$ de reflexão por tick.
  - 1 parte `HEAL` (adjacente, range 1) = 12 de cura por tick.
- **Ponto de Equilíbrio vs Margem de Segurança:**
  - Ponto de equilíbrio: $\frac{15}{12} = 1,25$ partes `HEAL` por parte `ATTACK`.
  - Margem de cura (`highway.powerBanks.healMargin`): $1,25$ sobre o ponto de equilíbrio
    $$\text{Razão Efetiva} = 1,25 \times 1,25 = 1,5625 \text{ partes HEAL / ATTACK}.$$
- **Duo Padrão (50 partes):**
  - **Atacante:** 16 `ATTACK`, 16 `MOVE`, 18 `TOUGH`
    - Custo: $16 \times 80 + 16 \times 50 + 18 \times 10 = 2.260$ energia.
    - Dano: $16 \times 30 = 480$ DPS $\implies 240$ reflexão/tick.
  - **Curador:** 25 `HEAL`, 25 `MOVE`
    - Custo: $25 \times 250 + 25 \times 50 = 7.500$ energia.
    - Cura: $25 \times 12 = 300$ HP/tick (adjacente ao atacante).
  - **Folga de Cura:** $300 - 240 = 60$ HP/tick ($+25\%$ de margem sobre o dano refletido).
  - **Total por Duo:** 2 creeps, $9.760$ energia, 480 DPS líquido seguro.
- **Dimensionamento da Força (4 Duos):**
  - 4 atacantes + 4 curadores = 8 creeps;
  - Custo total em energia: $4 \times 9.760 = 39.040$ energia ($\sim 1,36$ milhão de créditos a 35 cr/energia);
  - DPS Total: $4 \times 480 = 1.920$ DPS;
  - Tempo de abate: $\frac{2.000.000}{1.920} \approx 1.042$ ticks;
  - Viabilidade temporal: $1.042\text{ ticks} + 200\text{ ticks de viagem} = 1.242 < 1.500$ ticks de TTL. Cabe perfeitamente em 1 única geração de creeps.

---

### 2. Modelo de Exaustão para Deposits (Curva Exponencial)

- **Extração Básica:** 1 recurso de commodity por tick por parte `WORK` ativa.
- **Harvester Padrão (45 partes):**
  - 25 `WORK`, 5 `CARRY`, 15 `MOVE`;
  - Custo de energia: $25 \times 100 + 5 \times 50 + 15 \times 50 = 3.500$ energia ($122.500$ créditos a 35 cr);
  - Extrai 25 unidades por colheita.
- **Fórmula de Cooldown:**
  $$\text{CD} = \left\lceil 0,001 \times (\text{totalHarvested})^{1,2} \right\rceil.$$
- **Intervalo Entre Colheitas:** $(1 + \text{CD})$ ticks.
- **Taxa Efetiva de Extração:** $\frac{25}{1 + \text{CD}}$ unidades/tick.

#### Tabela de Progressão de Exaustão e Custo Unitário

| Total Colhido ($N$) | Cooldown Resultante | Intervalo de Ciclo | Rendimento Efetivo | Colheitas em 1.200 ticks | Volume por Vida do Creep | Custo Energia / Unidade | Custo Créditos / Unidade (35 cr) | Avaliação de Lucratividade |
|---------------------|---------------------|--------------------|--------------------|--------------------------|--------------------------|-------------------------|----------------------------------|----------------------------|
| **0** | $0$ ticks | 1 tick | $25,00$ unid/tick | contínuo | $\sim 25.000$ unid.* | $0,14$ energia | $4,9$ créditos | Excepcional |
| **5.000** | $28$ ticks | 29 ticks | $0,86$ unid/tick | $41$ | $1.025$ unidades | $3,41$ energia | $119,5$ créditos | Altamente Viável |
| **20.000** | $145$ ticks | 146 ticks | $0,17$ unid/tick | $8$ | $200$ unidades | $17,50$ energia | $612,5$ créditos | Marginal |
| **50.000** | $436$ ticks | 437 ticks | $0,057$ unid/tick | $2$ | $50$ unidades | $70,00$ energia | $2.450,0$ créditos | **Inviável (Abandonar)** |

*\*limitado pela taxa de transporte dos haulers.*

- **Ponto de Corte Econômico:**
  Quando o cooldown atinge `highway.deposits.maxCooldown = 100` ticks ($\approx 15.000$ unidades colhidas),
  cada harvester produz menos de $300$ unidades em sua vida inteira, elevando o custo de energia
  para $> 11$ energia por unidade ($> 385$ créditos). Como matérias-primas brutas costumam
  oscilar no mercado entre 100 e 250 créditos, o bot **encerra a operação** e marca o
  depósito como esgotado.

---

## Logística de Transporte e Haulers

- **Capacidade `CARRY`:** 50 unidades de recurso por parte.
- **Hauler Padrão:** 25 `CARRY`, 25 `MOVE` (capacidade: 1.250 unidades; custo: 2.500 energia).
- **Logística para Power Banks:**
  - Capacidade total dimensionada para o power anunciado ($\lceil \text{power} / 50 \rceil$ partes CARRY);
  - Partida temporizada para chegar entre 10 e 50 ticks antes da quebra da estrutura:
    $$\text{hitsTrigger} = \text{DPS Total} \times (\text{tempo spawn} + \text{tempo viagem} + 30\text{ ticks}).$$
- **Logística para Deposits (Shuttle Service):**
  - O harvester possui apenas 5 CARRY (250 unidades de buffer interno, preenchido em 10 colheitas a CD=28);
  - Haulers atuam em modo vaivém (*shuttle*): chegam ao depósito, recolhem a carga do harvester
    via transferência adjacente (`creep.transfer`) e retornam imediatamente ao Terminal da base;
  - Se a capacidade do harvester estiver cheia e nenhum hauler estiver presente, o harvester pausa
    a colheita para não dropar commodity no chão.

---

## Threat Model & Regras de Abort

### 1. Detecção do Rival e Regra de Chegada Tardia (*Arrive-Late Rule*)

- **Alvos Hostis:** Qualquer creep de jogador não-aliado (`src/utils/hostiles.js`) com partes
  `ATTACK`, `RANGED_ATTACK`, `HEAL`, `WORK` ou `CARRY`.
- **Cenário 1 — Rival Já Operando na Fonte:**
  - Power bank: rival atacando o banco com hits reduzidos. Calcula $\text{DPS}_{\text{rival}}$
    e estima $t_{\text{rival}} = \frac{\text{hits}}{\text{DPS}_{\text{rival}}}$.
    Se $t_{\text{nosso}} \ge t_{\text{rival}} - 100\text{ ticks}$, rejeita (`refused:arrive-late`).
  - Deposit: rival colhendo o depósito. Se o cooldown atual somado ao ritmo do rival esgotar
    o depósito antes de nossa chegada com folga de lucro, rejeita (`refused:rival-mining`).
- **Cenário 2 — Rival em Trânsito no Corredor:**
  - Creeps militares do rival em trânsito na highway adjacente bloqueiam o commit (`refused:rival-in-corridor`).

### 2. Gatilhos de Abort e Reciclagem

- Se um rival armado invadir a sala da operação:
  - Para depósitos: harvesters e haulers recuam imediatamente para a sala anterior (sem combate);
  - Para power banks: avalia se os curadores suportam o dano do rival + reflexão com folga de $20\%$. Se violada, aborta.
- Protocolo pós-abort:
  - Creeps vivos recuam para a base proprietária mais próxima e executam `spawn.recycleCreep()`,
    restituindo proporcionalmente a energia residual dos corpos ao spawn/storage.

---

## Economic Gate & Activity ROI (0210 / 0213 Parity)

1. **Cálculo de Custo Unitário Projetado (Energia precificada em créditos):**
   $$C_{\text{total}} = (E_{\text{creeps}} + E_{\text{haulers}}) \times \text{market.fairPrice}(\text{"energy"}) + C_{\text{boosts}} + C_{\text{cpu}}.$$
2. **Critérios de Aprovação:**
   - **Power Banks:** Custo unitário por power submetido a `powerEconomics.evaluate({ powerPrice: unitCost })`.
     Exige status `process` e payback $\le 90$ dias.
   - **Deposits:** Receita projetada a valor de mercado deve superar os custos totais:
     $$\text{Receita} = \text{Volume Estimado} \times \text{market.snapshot().resources}[resource].\text{fairPrice}.$$
     Exige $\frac{\text{Receita}}{C_{\text{total}}} \ge \text{highway.deposits.minProfitMargin}$ (default 1,20).
3. **Atribuição em `src/utils/activity.js`:**
   - Creeps recebem `activityId = "highway:" + kind + ":" + roomName`;
   - Spawns registram custos em `activity.recordSpawn()`;
   - Entrega no storage/terminal registra créditos via `activity.recordDelivery()`;
   - Recursos sem cotação de mercado são marcados como `unpriced` e excluídos do saldo líquido.

---

## Data Shapes

### 1. Configuração (`Memory.settings.highway.*`)

```javascript
Memory.settings.highway = {
    // Configurações globais
    phase: 1,                    // 1: Intel only, 2: Dry-run simulation, 3: Live ops
    maxDistance: 4,              // Distância máxima em salas de highway
    observeInterval: 20,         // Ticks entre checagens pelo observer
    safetyMarginTicks: 100,      // Folga para arrive-late rule contra rivais

    // Power Banks
    powerBanks: {
        enabled: false,          // Master flag (default FALSE)
        minPower: 3000,          // Volume mínimo de power para autorizar raid
        healMargin: 1.25,        // Margem sobre o equilíbrio de cura (1.56 efetivo)
        maxActive: 1,            // Máximo de raids simultâneos empire-wide
        budgetEnergyCap: 60000,  // Teto máximo de energia por raid
    },

    // Deposits
    deposits: {
        enabled: false,          // Master flag (default FALSE)
        maxCooldown: 100,        // Teto de cooldown para corte de mineração
        minProfitMargin: 1.20,   // Margem mínima de lucro sobre custo em créditos
        maxActive: 1,            // Máximo de operações simultâneas de depósito
        budgetEnergyCap: 25000,  // Teto de energia por operação
    }
};
```

### 2. Memória Operacional (`Memory.highwayOps`)

```javascript
Memory.highwayOps = {
    activeOperations: [],        // IDs de operações ativas (ex.: "highway:deposit:W20N30:8392100")
    summary: {
        lastScanTick: 0,
        completedOps: 0,
        abortedOps: 0,
        totalPowerDeposited: 0,
        totalCommoditiesDeposited: 0,
        totalEnergySpent: 0,
    }
};
```

### 3. Registro no Heap (`highwayIntel.heapSources`)

```javascript
{
    "W10N50": {
        id: "654321...",
        kind: "powerBank",       // "powerBank" | "deposit"
        resource: "power",       // "power" | "silicon" | "metal" | "biomass" | "mist"
        hits: 2000000,           // Para power banks
        cooldown: 0,             // Para deposits
        totalHarvested: 0,
        ticksToDecay: 4800,
        pos: { x: 25, y: 12, roomName: "W10N50" },
        freeTiles: 4,
        discoveredAt: 8392000,
        lastObserved: 8392000,
        hostiles: [],
    }
}
```

### 4. Segmento Persistido (`planStore` pseudo-chave `_highwayOps`)

```javascript
{
    v: 1,
    magic: "highwayOps",
    activeOperations: [
        {
            id: "highway:deposit:W20N30:8392100",
            kind: "deposit",
            state: "harvest",    // scout|commit|assemble|travel|operate|haul|deposit|close|abort
            targetRoom: "W20N30",
            homeRoom: "W21N31",
            resource: "biomass",
            initialCooldown: 12,
            harvester: "harvester-1",
            haulers: ["hauler-1"],
            startedAt: 8392100,
            projectedCostCredits: 154000,
            projectedRevenueCredits: 285000,
            roi: 0.85,
        }
    ],
    history: [ ... ]
}
```

---

## How It Satisfies the Constitution

- **§1 CPU is the budget:**
  - Varredura de highways distribuída (1 sala a cada 20 ticks);
  - Reaproveita censos de creeps e caches de salas;
  - Desativação imediata se bucket $< 1000$.
- **§2 Memory is serialized every tick:**
  - Estado completo mantido no heap e arquivado no segmento `_highwayOps`;
  - `Memory.highwayOps` serializa menos de 1 KB;
  - Sem referências diretas a objetos de jogo.
- **§3 Fail-soft:**
  - Execução envolvida em `guard("highwayOps")`;
  - Falha de visão, hostilidade súbita ou morte de creep aciona transição segura para `abort`.
- **§4 Testable offline:**
  - Testes em `test/highwayResourceCases.js` validam fórmulas matemáticas de cooldown,
    margens de cura, temporização de haulers e a máquina de estados.
- **§6 Config over hardcode:**
  - Todos os limiares configuráveis em `Memory.settings.highway.*`.
- **§9 Spending cascade:**
  - Operações situam-se na faixa **ótima**. Havendo emergência defensiva (`defenseActive`)
    ou restrição energética nas bases, novas operações são inibidas.

---

## Risks & Mitigations

| Risco | Impacto | Mitigação |
|-------|---------|-----------|
| Rival agressivo (`Warrobot10`) ataca creeps na highway | Perda de creeps e energia investida | Regra de chegada tardia, monitoramento de corredores adjacentes e abort com recuo e reciclagem imediata. |
| Curadores não absorvem reflexão do power bank | Morte de atacantes | Margem de cura real de 1,25 sobre o equilíbrio (1,56 partes HEAL por ATTACK) e duo padronizado com 16 ATTACK. |
| Harvester gasta tempo excessivo em cooldown de depósito | Prejuízo financeiro por TTL ocioso | Regra de corte rígido em $\text{CD} \ge 100$ ticks, encerrando a colheita antes da perda de rentabilidade. |
| Gasto de energia no raid desfalca defesa de bases | Risco de invasão | Cascata do §9: operações de highway só spawnadas se o storage tiver folga e nenhuma base estiver sob ataque. |
| Spawns bloqueiam produção industrial da base | Atraso em creeps civis | Spawns de highway operam em prioridade secundária, respeitando a fila de renovação e reposição de mineradores/haulers. |

---

## Rollback

Para desativar imediatamente qualquer operação de highway em produção:

```javascript
Memory.settings.highway.powerBanks.enabled = false;
Memory.settings.highway.deposits.enabled = false;
```

A alteração faz com que `highwayOps.run()` retorne imediatamente sem spawnar creeps
ou gastar CPU. Creeps ativos recuam para reciclagem no spawn.
