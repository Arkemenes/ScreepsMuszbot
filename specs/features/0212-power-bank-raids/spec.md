# 0212 — Coleta de recursos de highway (power banks e deposits)

- **Status:** spec
- **Owner:** Arkemenes (via agente)
- **Created:** 2026-10-28

> **Nota de contexto e esclarecimento ao usuário:**
> O usuário questionou textualmente: *"Sobre essa parte de coletar power, podemos
> estender para quaisquer recursos que spawnam (como por exemplo tissue, soul, etc)"*.
>
> **Esclarecimento fundamental sobre o jogo Screeps:** Recursos complexos como
> `tissue`, `phlegm`, `cell`, `muscle`, `organoid`, `wire`, `switch`, `transistor`,
> `microchip`, `circuit`, `condensate`, `concentrate`, `extract`, `spirit`, `emanation`,
> `tube`, `fixtures`, `frame`, `hydraulics`, `machine` (e nomes metafóricos como "soul")
> são **commodities manufaturadas** nas fábricas de jogadores (`STRUCTURE_FACTORY`)
> a partir de receitas multi-nível (níveis 1 a 5, exigindo o operador
> `PWR_OPERATE_FACTORY`). Elas **não spawnam no mapa**.
>
> O que realmente surge de forma autônoma e transitória nas highways do mapa são:
> 1. **Power banks** (`STRUCTURE_POWER_BANK`): contêm o recurso bruto `power`
>    (500 a 10.000 unidades) protegido por 2.000.000 de hits e 50% de reflexão de dano;
> 2. **Deposits** (`Deposit`): contêm as 4 commodities de base bruta — `silicon`,
>    `metal`, `biomass` e `mist` —, colhidas com partes `WORK` sem combate direto,
>    mas sujeitas a uma curva exponencial de exaustão / cooldown após cada extração.
>
> *(Nota: Invader Strongholds dropam caixas de commodities processadas e minerais
> ao serem destruídos, mas assalto a strongholds constitui mecânica de combate
> de cerco distinta e permanece fora de escopo).*
>
> Esta especificação generaliza a 0212 para cobrir **todas as fontes de recursos
> de highway** sob uma abstração unificada (`powerBank` e `deposit`), mantendo as
> diretrizes inegociáveis da revisão do lead (2026-10-29): margem de cura real
> contra reflexão, precificação de energia a valor de mercado em créditos (~35 cr),
> governança estrita de rollout em 3 fases, e fase 3 (operações reais) sujeita à
> autorização explícita do usuário após análise dos números da simulação dry-run.

---

## Problem

Hoje a única fonte automatizada de power é a compra no mercado via terminal
([0210](../0210-power-market-buy/spec.md)), liberada sob o critério de payback em
até 90 dias (`power.maxPaybackDays`). No entanto, o suprimento de power no mercado
pode tornar-se escasso ou com spreads proibitivos, travando o avanço do Global Power
Level (GPL) e a evolução do PowerCreep (`Smooth Operator`, ROADMAP 0214 / 0150).
Paralelamente, o bot planeja cadeias industriais de commodities através do
`craftPlanner` ([0111 / 0116 / 0124](../../ARCHITECTURE.md#refining-and-reaction-lab-policy)),
mas depende exclusivamente da compra de matérias-primas básicas (`silicon`, `metal`,
`biomass`, `mist`) no mercado, o que drena o saldo de créditos e limita a margem
de lucro das fábricas.

Tanto power banks quanto deposits surgem naturalmente nos corredores de highway
(salas onde coordenada $x$ ou $y$ é múltiplo de 10). Contudo, o bot atualmente
**não possui capacidade de colher nenhum recurso de highway**:
1. `src/structures/powerSpawn.js:1-8` documenta power bank raids expressamente
   como "fora de escopo";
2. `src/rooms/intel.js:102-105` filtra explicitamente `STRUCTURE_POWER_BANK` do
   scan de estruturas hostis, descartando visão e dados do banco;
3. `src/rooms/intel.js` não executa busca de `FIND_DEPOSITS`, ignorando qualquer
   depósito de commodity que surja durante a passagem de scouts ou observações;
4. Não há varredura de highways pelo Observer (`src/structures/observer.js`), nem
   registro estruturado de recursos, quantidades, posições livres ou decay no intel;
5. Não há modelo de combate adaptado à reflexão de dano do power bank (50% do dano
   volta ao atacante, exigindo healers dedicados e margem de cura superior ao ponto
   de equilíbrio);
6. Não há modelo de colheita para depósitos com cálculo de cooldown exponencial
   ($\text{cooldown} = \lceil 0,001 \times \text{totalHarvested}^{1,2} \rceil$),
   tornando impossível determinar o ponto de exaustão em que o custo de manter
   o harvester supera o valor econômico do recurso extraído;
7. **Ameaça de competidor agressivo:** Um jogador vizinho agressivo (o bot já
   mantém `Warrobot10` como hostil padrão em `src/utils/hostiles.js:3`) opera raids
   frequentes em highways. Enviar squads sem verificação de presença rival, sem
   regra de chegada tardia (*arrive-late rule*) ou sem protocolo de recuo e
   reciclagem arrisca perda total de creeps, desperdício de energia/boosts e
   abastecimento do inimigo;
8. Falta integração com o registro de atividades do ROI da Tranche C da
   [0213](../0213-grafana-flows-roi/spec.md), impossibilitando avaliar se a
   operação de highway foi mais barata ou mais cara que a compra direta no mercado.

---

## Desired outcome

O bot passa a identificar, planejar e executar operações de coleta de recursos em
highways próximas de forma autônoma, modular, estritamente lucrativa e com postura
ultraconservadora contra rivais:

1. **Abstração Unificada de Fontes de Highway (`highwayResource`):**
   Observer e intel tratam todas as oportunidades sob um modelo comum com dois
   subtipos distintos:
   - `powerBank`: requer destruição por combate (squad atacante + curador) e
     haulers volumosos; gera `power`;
   - `deposit`: requer colheita civil com partes `WORK` (sem combate contra o
     alvo); gera `silicon`, `metal`, `biomass` ou `mist`, sujeito a resfriamento
     exponencial por exaustão.
   O intel registra para cada fonte: `id`, `kind`, `resource`, quantidade/rate,
   cooldown atual, hits (se bank), posição exata, tiles livres adjacentes,
   `ticksToDecay`, última observação e presença de competidores.
2. **Avaliação Econômica e Payback Unificado (0210 / 0213 Parity):**
   Toda oportunidade é submetida a um portal econômico rigoroso onde a energia
   gasta é valorada ao seu preço real de mercado em créditos (`market.fairPrice.energy`,
   ordem de ~33–35 créditos). O custo total projetado da operação
   ($\text{custo energia dos creeps} \times \text{fairPrice} + \text{boosts} + \text{frete} + \text{CPU}$)
   é confrontado com o valor de mercado do recurso obtido via `market.snapshot()`.
   Para power banks, aplica-se o critério de payback $\le 90$ dias via
   `powerEconomics.evaluate`. Para depósitos, exige-se ROI líquido positivo e
   relação créditos gerados por energia gasta superior a 1,0. Cada operação recebe
   uma atividade dedicada `highway:<kind>:<room>` via `src/utils/activity.js`.
3. **Composição e Margem de Cura de Power Banks (Lead Review 2026-10-29):**
   Power banks são atacados por duplas (1 atacante + 1 curador) respeitando
   obrigatoriamente uma **margem de cura configurável** (`highway.powerBanks.healMargin`,
   default 1,25 $\to$ razão efetiva 1,56 `HEAL` por `ATTACK`). Com o limite de 50
   partes por creep, adota-se o duo padrão de **16 ATTACK + 16 MOVE** (480 dano/tick,
   240 refletido) escoltado por **25 HEAL + 25 MOVE** (300 cura/tick). O dimensionamento
   prevê 4 duos unboosted ($1.920$ DPS total, destruindo os 2.000.000 de hits em
   $\sim 1.042$ ticks), com consumo de $\sim 38.400$ de energia em creeps de combate.
4. **Mecânica de Exaustão e Corte de Depósitos:**
   Depósitos são minerados por creeps harvesters dedicados com partes `WORK`
   (rendimento de 1 recurso por tick por parte `WORK`). A cada extração, o cooldown
   cresce conforme a fórmula oficial $\lceil 0,001 \times \text{totalHarvested}^{1,2} \rceil$.
   O planejador calcula a taxa efetiva de extração por tick e interrompe o envio
   de novos creeps assim que o cooldown ultrapassa o teto econômico configurável
   (`highway.deposits.maxCooldown`, default 100 ticks), ponto em que o tempo de
   espera ociosa consome o TTL do creep e torna o custo unitário desvantajoso.
5. **Integração com a Cadeia de Commodities e Fábricas:**
   Recursos de depósitos colhidos são entregues no Storage ou Terminal da base
   proprietária designada. A decisão de vendê-los no mercado como matéria-prima
   bruta ou consumi-los nas fábricas para manufaturar produtos de níveis superiores
   (`tissue`, `phlegm`, `cell`, `wire`, etc.) fica integralmente sob a governança
   dos módulos existentes `craftPlanner.js`, `factory.js` e `resourcePolicy.js`,
   sem reinvenção da lógica industrial pelo módulo de highway.
6. **Logística Sincronizada:**
   Haulers com partes `CARRY` são despachados de forma sincronizada:
   - Para power banks: partem antecipadamente com base no `hitsTrigger` indexado ao
     DPS do squad, chegando à sala entre 10 e 50 ticks antes da quebra da estrutura;
   - Para depósitos: operam como shuttles de transporte regular entre a highway e
     o storage próprio, evitando que o harvester pare de trabalhar por lotação de carga.
7. **Modelo de Ameaça Compartilhado e Regras de Abort:**
   Monitoramento constante de hostis na sala e corredores adjacentes. Presença
   de competidores armados (como `Warrobot10`) impede o início da operação. Se um
   rival já estiver atuando na fonte, aplica-se a regra de chegada tardia (*arrive-late rule*):
   o bot descarta a fonte se não puder concluir a coleta antes do rival com folga
   segura. Se uma ameaça militar insuperável surgir durante a operação, os creeps
   recuam imediatamente para a base e executam `recycleCreep()` no spawn para
   restituir a energia residual. Qualquer operação é suspensa se a sala-mãe estiver
   sob ataque (`defenseActive == true`) ou o bucket estiver em nível crítico (< 1000).
8. **Rollout Gradual em 3 Fases com Aprovação do Usuário:**
   - **Fase 1:** Apenas detecção e intel no heap/Memory, sem qualquer spawn;
   - **Fase 2:** Simulação completa de decisão dry-run, calculando custos em créditos,
     energia e ROI projetado nos logs e métricas;
   - **Fase 3:** Operações reais empire-wide (no máximo 1 por tipo simultaneamente),
     iniciando obrigatoriamente por depósitos (menor risco, sem combate) e
     **somente após aprovação expressa do usuário** dos números medidos na Fase 2.

---

## In scope

- Abstração estrutural de fontes de highway (`powerBank` e `deposit`) cobrindo
  identificação, posições de trabalho transitáveis e telemetria de exaustão/decay.
- Módulo de intel dedicado `src/utils/highwayIntel.js` para scan de highways,
  extração de atributos de bancos e depósitos, e purga de alvos esgotados/decaídos.
- Integração da varredura de highways em `src/structures/observer.js` respeitando
  o orçamento compartilhado de 1 sala observada por tick empire-wide.
- Gancho de detecção em `src/rooms/intel.js` para registrar `FIND_DEPOSITS` e
  alimentar `highwayIntel` com visões incidentais de highways.
- Módulo planejador e econômico `src/utils/highwayPlanner.js` com dimensionamento
  de squads de combate (power banks com margem de cura), dimensionamento de
  harvesters e cálculo da curva de exaustão (deposits), temporização de haulers,
  scoring de candidatos e validação de payback contra `powerEconomics` e `market`.
- Módulo de ciclo operacional `src/rooms/highwayOps.js` governando a máquina de
  estados determinística: `scout` $\to$ `commit` $\to$ `assemble` $\to$ `travel` $\to$
  `operate` (`attack` | `harvest`) $\to$ `haul` $\to$ `deposit` $\to$ `close` (ou `abort`).
- Extensão de `src/utils/activity.js` para suportar atividades do tipo
  `highway:<kind>:<room>`, integrando custos de spawn/boost/CPU e créditos de
  entrega na Tranche C da 0213.
- Modelo de ameaça em `src/utils/hostiles.js` e `src/utils/highwayPlanner.js`:
  detecção de concorrentes agressivos (`Warrobot10`), cálculo de tempo de abate/colheita
  do rival, regra de chegada tardia (*arrive-late rule*) e gatilhos de recuo/reciclagem.
- Configuração modular em `Memory.settings.highway.*` via `src/utils/config.js`
  com flags por tipo (`highway.powerBanks.enabled` e `highway.deposits.enabled`)
  desligadas por padrão (`false`), e aliases compatíveis para `power.raid.*`.
- Persistência compacta de operações em `planStore` sob a pseudo-chave `_highwayOps`
  respeitando o teto de 10 segmentos ativos, com espelho mínimo em `Memory.highwayOps`.
- Métricas em `Memory.stats.highwayOps` e exportação para Prometheus / Grafana.
- Suíte de testes unitários e de integração em `test/highwayResourceCases.js`
  registrada em `test/smoke.js`.

---

## Out of scope

- Venda direta e compulsória de commodities de depósitos ou de power no mercado
  (o power destina-se a GPL e powerCreeps via `powerSpawn`; commodities brutas
  são armazenadas e administradas pelas políticas já existentes do `craftPlanner`
  e `resourcePolicy`).
- Assalto a Invader Strongholds (cidadelas de invasores contêm caixas de
  commodities, mas exigem táticas de cerco e demolição de torres fora deste escopo).
- Ataques ofensivos contra bases, spawns ou controllers de outros jogadores (operações
  estritamente restritas a recursos neutros em highways).
- Combate militar proativo contra squads de outros jogadores em highways (se o
  rival contestar o recurso com força militar, o bot aborta para preservar patrimônio).
- Utilização de nukers ou power creeps nas operações de highway.
- Modificação manual de painéis do Grafana ou deploy de containers neste pacote.

---

## Game Mechanics & Constants

Toda a formulação matemática apoia-se nas regras e constantes do Screeps:

### 1. Constantes Gerais de Highway e Creeps

| Parâmetro | Valor | Descrição |
|-----------|-------|-----------|
| `OBSERVER_RANGE` | 10 salas | Alcance linear máximo de escaneamento do Observer. |
| `CREEP_LIFE_TIME` | 1.500 ticks | Vida máxima de creeps normais de trabalho e combate. |
| `CARRY_CAPACITY` | 50 unid. / parte | Capacidade de carga por parte `CARRY`. |
| `HARVEST_POWER` | 2 energia / tick | Extração de fonte de energia por parte `WORK`. |
| `HARVEST_MINERAL_POWER` | 1 mineral / tick | Extração de mineral por parte `WORK`. |
| `HARVEST_DEPOSIT_POWER` | 1 recurso / tick | Extração de commodity de depósito por parte `WORK`. |
| Preço base da energia | ~33–35 créditos | Custo de oportunidade de 1 energia no mercado atual (`market.fairPrice.energy`). |

---

### 2. Mecânica de Power Banks (Combate e Reflexão)

| Parâmetro | Valor / Fórmula | Descrição |
|-----------|-----------------|-----------|
| `POWER_BANK_HITS` | $2.000.000$ hits | Vida da estrutura do power bank. |
| `POWER_BANK_DECAY` | $5.000$ ticks | Tempo de vida natural da estrutura a partir do surgimento. |
| `POWER_BANK_CAPACITY_MAX` | $500$ a $10.000$ power | Volume de power contido no banco. |
| `POWER_BANK_HIT_BACK` | $0,50$ ($50\%$) | Fração do dano corpo-a-corpo refletido ao atacante. |
| `ATTACK_POWER` | $30$ dano / tick / parte | Dano unboosted de `ATTACK`. |
| `HEAL_POWER` | $12$ HP / tick / parte | Cura adjacente unboosted de `HEAL`. |
| Ponto de equilíbrio de cura | $\frac{15}{12} = 1,25$ HEAL / ATTACK | Proporção que zera o dano refletido em condições ideais sem folga. |
| Margem de cura (`healMargin`) | $1,25$ (configurável) | Multiplicador de segurança contra ticks perdidos ou atrasos de curador. |
| Razão efetiva de cura | $1,25 \times 1,25 = 1,5625$ | Proporção real de partes `HEAL` por parte `ATTACK`. |
| **Duo unboosted seguro** | **16 ATTACK, 16 MOVE, 18 TOUGH** + **25 HEAL, 25 MOVE** | Atacante: 480 dano $\to 240$ refletido. Curador: 300 cura ($+25\%$ de margem). Custo duo: $9.680$ energia. |
| **Força padrão (4 duos)** | **4 Atacantes + 4 Curadores** | $1.920$ DPS total $\implies \frac{2.000.000}{1.920} \approx 1.042$ ticks para destruir. Custo: $38.720$ energia ($\sim 1,35$ milhão de créditos). |

---

### 3. Mecânica de Deposits (Exaustão Exponencial)

| Parâmetro | Valor / Fórmula | Descrição |
|-----------|-----------------|-----------|
| `DEPOSIT_EXHAUST_MULTIPLIER` | $0,001$ | Multiplicador da fórmula oficial de exaustão. |
| `DEPOSIT_EXHAUST_POW` | $1,2$ | Expoente da fórmula oficial de exaustão. |
| `DEPOSIT_DECAY_TIME` | $50.000$ ticks | Tempo para o depósito sumir se ficar sem ser colhido (reinicia a 50k a cada colheita). |
| Fórmula de cooldown | $\text{CD} = \left\lceil 0,001 \times (\text{totalHarvested})^{1,2} \right\rceil$ | Ticks de bloqueio aplicados ao depósito após cada extração. |
| Harvester padrão (45 partes) | **25 WORK, 5 CARRY, 15 MOVE** | Extrai 25 unidades por ação de colheita. Custo: $3.500$ energia ($122.500$ créditos a 35 cr/energia). |

#### Curva de Exaustão e Comportamento Econômico

À medida que o depósito é explorado, o cooldown cresce superlinearmente. Como a
ação de colheita dura 1 tick e em seguida o depósito permanece travado por $\text{CD}$ ticks,
o intervalo entre colheitas consecutivas é de $(1 + \text{CD})$ ticks.

A tabela a seguir demonstra a evolução para o harvester padrão (25 WORK extraindo 25 unidades/colheita)
ao longo de 1.200 ticks úteis de trabalho na sala (descontando 300 ticks de viagem ida/volta):

| Total Já Colhido ($N$) | Cooldown Resultante ($\text{CD}$) | Intervalo ($1+\text{CD}$) | Taxa Efetiva de Extração | Colheitas em 1.200 ticks | Volume Colhido por Creep | Custo Energético por Unidade | Custo em Créditos por Unidade (35 cr) | Veredito Econômico |
|------------------------|-----------------------------------|---------------------------|--------------------------|--------------------------|--------------------------|------------------------------|--------------------------------------|--------------------|
| **0** (virgem) | $0$ ticks | 1 tick | $25,00$ unid/tick | contínuo | $\sim 25.000$ unid. (limitado por haulers) | $0,14$ energia | $4,9$ créditos | **Altamente lucrativo** |
| **5.000** | $\lceil 0,001 \times 5000^{1,2} \rceil = \mathbf{28}$ ticks | 29 ticks | $0,86$ unid/tick | $41$ colheitas | $1.025$ unidades | $3,41$ energia | $119,5$ créditos | **Lucrativo** (commodities valem >150 cr) |
| **20.000** | $\lceil 0,001 \times 20000^{1,2} \rceil = \mathbf{145}$ ticks | 146 ticks | $0,17$ unid/tick | $8$ colheitas | $200$ unidades | $17,50$ energia | $612,5$ créditos | **Marginal / Risco de prejuízo** |
| **50.000** | $\lceil 0,001 \times 50000^{1,2} \rceil = \mathbf{436}$ ticks | 437 ticks | $0,057$ unid/tick | $2$ colheitas | $50$ unidades | $70,00$ energia | $2.450,0$ créditos | **Prejuízo severo (Abandonar)** |

> [!IMPORTANT]
> **Ponto de Corte e Abandono:** A partir de $\text{CD} \approx 100$ ticks, o harvester
> passa mais de 99% do seu tempo ocioso esperando o cooldown do depósito baixar.
> O custo fixo de manter o corpo do creep vivo (consumo de TTL e ocupação de spawn)
> faz o custo unitário por recurso colhido disparar. O bot adota a regra rígida de
> **corte por exaustão**: se o cooldown do depósito atingir `highway.deposits.maxCooldown`
> (default 100 ticks, equivalente a $\approx 15.000$ unidades colhidas), a operação
> é encerrada e o depósito é marcado como esgotado.

---

### 4. Cadeia de Commodities e Destino dos Recursos

Os quatro depósitos fornecem os insumos basilares para as fábricas de commodities:

```
[Biomass Deposit] ---> biomass ---> cell ---> phlegm ---> tissue ---> muscle ---> organoid
[Metal Deposit]   ---> metal   ---> wire ---> switch ---> transistor ---> microchip ---> circuit
[Mist Deposit]    ---> mist    ---> condensate ---> concentrate ---> extract ---> spirit ---> emanation
[Silicon Deposit] ---> silicon ---> tube ---> fixtures ---> frame ---> hydraulics ---> machine
```

- A operação de highway colhe a matéria-prima bruta (`biomass`, `metal`, `mist`, `silicon`)
  e descarrega exclusivamente no **Storage** ou **Terminal** da base proprietária;
- O `craftPlanner.js` (ROADMAP 0111/0116) detecta os estoques disponíveis e decide
  automaticamente se compensa produzir compostos mais avançados ou manter reserva;
- A operação de highway não toma decisões fabris: sua função encerra-se com a entrega
  segura e o registro do crédito contábil correspondente na atividade.

---

## Acceptance criteria

As strings entre aspas e código em inglês representam as asserções exatas a serem
validadas na suíte de testes (`test/highwayResourceCases.js`).

### Detecção e Intel de Highway

1. `"0212 intel: observer records resource sources with kind, resource, decay, pos, and free adjacent tiles without creating new room.find per tick"`
   — Ao observar uma sala de highway com power bank ou deposit, `highwayIntel` extrai
   `kind` (`powerBank` ou `deposit`), tipo de recurso (`power`, `silicon`, `metal`,
   `biomass`, `mist`), `hits` ou `cooldown`, `ticksToDecay`, coordenadas exatas e
   computa os tiles adjacentes caminháveis (`freeTiles`). Utiliza `roomCache` sem
   disparar múltiplos `room.find` por tick.
2. `"0212 intel: resource sources are detected only in highway rooms and filtered out of enemyStructures in intel.js"`
   — Fontes só são processadas em salas onde $x \pmod{10} = 0$ ou $y \pmod{10} = 0$.
   O filtro existente em `src/rooms/intel.js:103` é mantido para power banks e
   estendido para que depósitos não poluam listas de estruturas inimigas.
3. `"0212 intel: stale or decayed sources are pruned from intel and candidate list"`
   — Alvos cujo `ticksToDecay` expirou, bancos destruídos ou depósitos cujo cooldown
   excedeu o limite econômico são expurgados do cache de intel e da lista de candidatos.
4. `"0212 intel: highway scan shares the global observer budget without starving layout or visual requests"`
   — A varredura de highways consome apenas o slot do Observer empire-wide quando
   não há requisições pendentes de layout (`serveLayoutRequests`) ou observações
   manuais prioritárias (`serveObserveRequests`), respeitando o intervalo
   `highway.observeInterval` (default 20 ticks).

### Mecânica e Dimensionamento de Depósitos

5. `"0212 deposit: harvest cooldown follows exponential exhaustion curve ceil(0.001 * totalHarvested^1.2)"`
   — O modelo matemático de depósitos calcula com precisão exata o cooldown gerado
   após cada extração baseando-se no volume cumulativo colhido.
6. `"0212 deposit: deposits exceeding maxCooldown or decay headroom are rejected before commitment"`
   — Depósitos cujo cooldown atual seja maior que `highway.deposits.maxCooldown`
   (default 100 ticks) ou cujo tempo restante para decay for menor que o tempo de
   viagem do harvester são sumariamente rejeitados.
7. `"0212 deposit: harvester body sizes WORK parts against cooldown return and operates without combat healer"`
   — Harvesters de depósitos são compostos por partes `WORK`, `CARRY` e `MOVE` sem
   partes de cura militar (`HEAL`), eliminando custos desnecessários de combate.

### Mecânica e Dimensionamento de Power Banks

8. `"0212 powerBank: duo composition enforces configurable heal margin above equilibrium to absorb reflected damage"`
   — Duplas de combate aplicam a margem de cura (`highway.powerBanks.healMargin = 1.25`),
   garantindo razão de pelo menos 1,56 partes de `HEAL` por parte de `ATTACK`. Com 16 `ATTACK`
   (480 dano $\to 240$ reflexão), o curador provê 25 `HEAL` (300 cura/tick adjacente).
9. `"0212 powerBank: squad kill-time model ensures total DPS finishes 2M hits bank before creep lifetime and decay expire"`
   — O planejamento dimensiona 4 duos ($1.920$ DPS), garantindo a quebra da estrutura
   em $\sim 1.042$ ticks, plenamente viável na vida de uma única geração de creeps ($1.500$ ticks).
10. `"0212 powerBank: attackers position only on walkable adjacent tiles while healers maintain range 1 heal distance"`
    — Se o banco tiver menos vagas adjacentes que os atacantes previstos, o planejador
    restringe o squad ao número de vagas físicas transitáveis ou recorre a boosts.

### Scoring de Candidatos e Portais Econômicos

11. `"0212 scoring: candidate score balances resource yield, decay headroom, travel distance, and room spawn capacity"`
    — Fontes de recursos são ranqueadas por fórmula ponderada considerando volume
    projetado, distância até a base proprietária mais próxima, vagas adjacentes e folga de decay.
12. `"0212 scoring: candidates with yield below threshold or insufficient time-to-decay are rejected"`
    — Bancos com power $< \text{minPower}$ (default 3.000) ou depósitos sem folga de
    viagem são descartados com justificativa explícita (`insufficient-time` / `low-yield`).
13. `"0212 economics: highway operation net unit cost prices energy at market fairPrice and satisfies payback gate"`
    — Toda energia investida nos creeps da operação é cotada ao preço real de mercado
    em créditos (`market.fairPrice.energy` ~35 cr). Para power banks, a operação
    exige payback $\le 90$ dias via `powerEconomics.evaluate`. Para depósitos,
    exige valor líquido positivo ($R_{\text{créditos}} > C_{\text{energia}} \times 35 + C_{\text{boosts}} + C_{\text{cpu}}$).
14. `"0212 economics: activity kind highway:<kind>:<room> registers spawn, renew, boost, and cpu costs via activity.idForCreep"`
    — Creeps da operação recebem `activityId = "highway:" + kind + ":" + roomName`
    (ex.: `highway:powerBank:W10N50` ou `highway:deposit:W20N30`). Custos de spawn,
    renovação, boost e CPU são debitados exclusivamente a essa atividade (0213 C).
15. `"0212 economics: delivery of resource to home storage or terminal credits activity value once using market snapshot valuation"`
    — Ao descarregar o recurso no Storage ou Terminal de destino, o valor é creditado
    à atividade uma única vez com base na cotação do `market.snapshot()`. Recursos sem
    preço de mercado são sinalizados como `unpriced` e auditados separadamente.

### Integração com Cadeia Fabril

16. `"0212 factory: harvested deposit commodities are delivered to storage or terminal without altering factory craft planner"`
    — A entrega física de commodities no Storage/Terminal abastece os estoques gerais
    da base, ficando a cargo do `craftPlanner` decidir sua conversão em produtos
    superiores (`tissue`, `wire`, etc.) ou venda.

### Logística de Transporte e Haulers

17. `"0212 hauler: hauler capacity is sized to resource payload and timed to arrive within window before collection"`
    — A frota de haulers é dimensionada pela carga esperada. Para power banks, partem
    com base no `hitsTrigger` para chegar minutos antes da quebra. Para depósitos,
    shuttles ciclam continuamente entre o alvo e o terminal da base.
18. `"0212 hauler: dropped or harvested resources are scooped immediately and delivered to nearest owned room"`
    — Todo recurso no chão ou extraído é recolhido sem perda por decay e entregue
    diretamente à base proprietária mais próxima com terminal/storage.

### Modelo de Ameaça, Rival e Regras de Abort

19. `"0212 threats: rival presence with military or carry parts in target or corridor triggers immediate rejection or arrive-late abort"`
    — Creeps hostis de outros jogadores (incluindo `Warrobot10`) com partes militares
    ou de transporte na sala do recurso ou corredores de acesso bloqueiam o commit.
20. `"0212 threats: arrive-late rule refuses sources where rival estimated completion precedes our arrival plus safety margin"`
    — Se um competidor já estiver minerando o depósito ou atacando o banco, o
    planejador estima o tempo de término do rival. Se nossa chegada for posterior ou
    sem margem de segurança ($\ge 100$ ticks), a oportunidade é rejeitada.
21. `"0212 threats: loss of heal margin or lethal hostile threat triggers squad retreat and creep recycling at nearest base"`
    — Se a margem de cura for rompida ou hostis armados ameaçarem a operação, o
    estado transiciona para `abort`: creeps recuam para a base e executam
    `recycleCreep()` no spawn para restituir a energia dos corpos.
22. `"0212 threats: highway operations are inhibited if home room is under attack or defenseActive is true"`
    — Conforme o Princípio §9 da Constituição, se a base-mãe estiver com `defenseActive == true`,
    qualquer spawn ou operação de highway é suspenso imediatamente.

### Ciclo Operacional, Persistência e CPU

23. `"0212 lifecycle: operation transitions deterministically through scout, commit, assemble, travel, operate, haul, deposit, close"`
    — A máquina de estados avança sequencialmente por estados bem definidos e encerra-se
    em `close` com liberação de slots e registro de histórico.
24. `"0212 persistence: operation records persist across resets via planStore pseudo-key _highwayOps with minimal Memory footprint"`
    — Operações persistem no segmento `_highwayOps` gerenciado pelo `planStore.js`,
    mantendo em `Memory.highwayOps` apenas sumários microscópicos ($< 1$ KB).
25. `"0212 cpu: highway operations respect cpuTier gates, run under guard, and consume zero CPU when disabled or bucket low"`
    — O despachante roda sob `guard("highwayOps")` em `main.js`. Quando desativado
    ou com bucket em nível crítico ($< 1000$), consome zero CPU de processamento.
26. `"0212 rollout: phase 1 enables detection only, phase 2 runs dry-run simulation with credit costs, phase 3 enables real operations per kind with deposit first"`
    — A transição das fases respeita a ordem: Fase 1 (intel), Fase 2 (simulação com
    custos reais em créditos e energia cotada a ~35 cr), e Fase 3 (operações reais,
    liberando depósitos primeiro e power banks depois, cada um sob aval do usuário).
27. `"0212 config: highway flags default to false, and all operational thresholds are tunable via Memory.settings"`
    — Flags mestres `highway.deposits.enabled` e `highway.powerBanks.enabled` iniciam
    como `false`. Aliases para `power.raid.*` são preservados para retrocompatibilidade.

---

## Constitution check

- **§1 CPU is the budget:**
  - Varredura de highways consome 1 sala a cada $N$ ticks (default 20), apenas quando
    o Observer não atende comandos urgentes de layout ou console;
  - Censo de creeps e detecção de fontes reaproveitam `utils/census.js` e `utils/roomCache.js`,
    sem `room.find` duplicado;
  - Suspensão imediata de planejamento em bucket crítico ($< 1000$).
- **§2 Memory is serialized every tick:**
  - O estado estruturado reside no segmento `_highwayOps` via `planStore.js`;
  - Em `Memory` reside apenas um ponteiro compacto (`Memory.highwayOps = { activeId, status }`),
    garantindo impacto serializado desprezível ($< 1$ KB);
  - IDs de objetos de jogo são gravados como strings, nunca referências diretas.
- **§3 Fail soft:**
  - Despacho em `main.js` envolvido em `guard("highwayOps")`;
  - Perda de visão, esgotamento precoce ou dano excessivo transicionam a operação
    para `abort` sem quebrar o loop principal.
- **§4 Deterministic and testable offline:**
  - Bateria completa de testes em `test/highwayResourceCases.js` validando fórmulas
    de cooldown de depósitos, margem de cura de power banks, chegada tardia de rivais
    e máquina de estados offline.
- **§5 Roles are thin, utils own cross-cutting concerns:**
  - Navegação em `src/utils/routing.js`, inteligência em `src/utils/highwayIntel.js`,
    economia em `src/utils/highwayPlanner.js` e máquina de estados em `src/rooms/highwayOps.js`.
    Roles apenas executam intents (`attack`, `heal`, `harvest`, `transfer`).
- **§6 Config over hardcode:**
  - Todas as variáveis (margem de cura, cooldown máximo de depósitos, distâncias,
    tetos de energia) residem em `Memory.settings.highway.*` via `src/utils/config.js`.
- **§7 Prefer the no-op:**
  - Sem alvos economicamente viáveis ou com payback negativo, nenhum creep é gerado
    e o subsistema permanece em estado ocioso de custo zero.
- **§9 Spending cascade (crítico $\to$ saudável $\to$ ótimo):**
  - Coleta de recursos em highways é atividade de nível **ótimo**. Havendo pressão
    defensiva em casa (`defenseActive`), carência de energia para reposição crítica
    ou bucket baixo, spawns de highway são imediatamente bloqueados.

---

## Open questions & Defaults

1. **Salas de spawn de deposits (comportamento e constantes):**
   - *Premissa da Spec:* O Screeps documenta que depósitos surgem em salas de highway
     (onde $x \pmod{10} = 0$ ou $y \pmod{10} = 0$), frequentemente concentrados em
     interseções / encruzilhadas ($x \pmod{10} = 0 \land y \pmod{10} = 0$).
   - *Default adotado:* A spec assume scan em todas as salas de highway dentro do
     raio do Observer (`OBSERVER_RANGE = 10`), com prioridade de pontuação para
     encruzilhadas.
   - *Ação de verificação:* Mapeada para validação na Tarefa 0.1 de `tasks.md`.
2. **Dimensionamento de Harvester de Depósito (WORK vs CARRY):**
   - *Premissa da Spec:* Harvester puro de 25 WORK satura rapidamente qualquer
     capacidade interna de carga se não houver haulers dedicados.
   - *Default adotado:* Harvester com proporção híbrida leve (25 WORK, 5 CARRY, 15 MOVE)
     atuando em conjunto com haulers de transporte lançados assim que o depósito entra em operação.
3. **Ponto de Corte de Cooldown para Abandono de Depósito:**
   - *Premissa da Spec:* Como o cooldown cresce com $\text{totalHarvested}^{1,2}$, colher
     depósitos com cooldown muito alto gera prejuízo financeiro severo.
   - *Default adotado:* `highway.deposits.maxCooldown = 100` ticks (equivalente a
     $\approx 15.000$ unidades colhidas). Acima desse patamar, o depósito é abandonado.
4. **Handoff com Fábricas e Políticas de Estoque:**
   - *Premissa da Spec:* A operação de highway não deve reinventar a lógica fabril.
   - *Default adotado:* Todo recurso de depósito é depositado no Storage/Terminal
     e precificado pelo `market.snapshot()`. A decisão de refinar para níveis
     superiores (`tissue`, `wire`, etc.) compete ao `craftPlanner.js` e `resourcePolicy.js`.
5. **Retrocompatibilidade de Configuração:**
   - *Default adotado:* Configurações migram para `highway.powerBanks.*` e `highway.deposits.*`.
     Leituras de `power.raid.*` são mantidas como aliases de fallback no `src/utils/config.js`.

---

## Revisão do lead (2026-10-29) — Diretrizes Incorporadas e Mantidas

1. **Margem de cura obrigatória:** A razão $1,25$ é apenas o ponto de equilíbrio de
   danos. A composição padrão adota margem de cura real com fator configurável
   `highway.powerBanks.healMargin` (default 1,25 $\to$ razão efetiva 1,56). O atacante
   emprega 16 ATTACK + 16 MOVE (480 dano, 240 reflexão), coberto por curador com 25 HEAL + 25 MOVE
   (300 cura). O squad padrão conta com 4 duos ($1.920$ DPS total, $\sim 1.042$ ticks
   de abate, $\sim 38.400$ de energia em creeps de combate).
2. **Custo real em créditos (~35 cr/energia):** A energia é cotada a valor de mercado
   (`market.fairPrice.energy` ~33–35 cr). Um squad de power bank custa mais de 1,3 milhão
   de créditos só em energia de combate. A Fase 2 (dry-run) existe para simular essa
   viabilidade econômica sem arriscar spawns reais.
3. **Fase 3 somente com autorização do usuário:** A transição para a Fase 3 (operações
   reais) depende de decisão explícita do usuário baseada nos relatórios da Fase 2.
   Depósitos entram em produção primeiro por serem pacíficos (sem combate), e power banks
   somente em seguida.
