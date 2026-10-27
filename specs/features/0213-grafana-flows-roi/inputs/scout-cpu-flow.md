É possível montar hoje um Sankey parcial. **Faltam CPU por operação/alvo, população média por categoria e medição isolada da escrita de Memory.**

1. **O que os dados atuais permitem**

- **Haulers, upgraders, miners, builders:** CPU em `cpu.meter.roles.<role>.avg`. `calls` representa execuções/tick; serve como denominador de CPU por execução, mas não como população quando há throttling.
- **Operações:** agrupar roles como `looter`, `remoteMiner`, `remoteHauler`, `reserver`, `pioneer` e `raider`. Hoje só há totais por role.
- **Managers:** módulos de `guard()` e tipos de estruturas permitem separar spawn, defense, market/terminal, links, planner etc. O sufixo da sala é descartado por `meterKey()`.
- **Instrumentação:** módulos `stats`, `intentMeter`, relatórios e spans existentes. **Não somar módulos, roles, estruturas, spans e intents:** são visões sobrepostas. Spans são inclusivos; intents já estão dentro da CPU medida.
- **Outros:** diferença entre `meter.used` e uma partição exclusiva dos custos conhecidos.

Evidências: [cpuMeter.js:18](src/utils/cpuMeter.js:18), [cpuMeter.js:94](src/utils/cpuMeter.js:94), [main.js:176](src/main.js:176), [main.js:434](src/main.js:434).

O exporter publica `screeps_stat_value{path="cpu.meter.roles.avg",span="hauler"}`; a mesma convenção vale para modules, structures e creepRooms. `tick` está fora de `CPU_METER_GROUPS`, portanto vira, por exemplo, `path="cpu.meter.tick.entry.avg"`. Os painéis atuais já mostram módulos/roles/estruturas e CPU inferida pelo bucket. [exporter.py:109](exporter.py:109), [grafana.json:3170](grafana.json:3170), [grafana.json:4443](grafana.json:4443).

2. **O que falta**

**Operação/alvo:** `creepRooms` atribui CPU a `memory.home || creep.room.name`, não à sala alvo. Logo não permite reconstruir `loot W16N40` ou `remote W7N42`. [main.js:426](src/main.js:426).

A atribuição pode ser acrescentada usando dados existentes:

- looter, remoteMiner/remoteHauler: `targetRoom`;
- reserver: `mission` distingue reserve/claim/contest;
- squads: resolver `squadId` para `Memory.squads[id].room`, que permanece o alvo original durante retirada;
- scout: `targetRoom` é destino exploratório, exigindo classificação própria.

Não encontrei contrato genérico `memory.operation`/`remoteRoom`. Exemplos: [looter.js:372](src/roles/looter.js:372), [remoteMiner.js:151](src/roles/remoteMiner.js:151), [reserver.js:206](src/roles/reserver.js:206), [squad.js:404](src/utils/squad.js:404).

**Memory write:** não é medido isoladamente. `RawMemory._parsed = Memory` deixa a serialização para depois do loop. `cpu.accounting.residual` estima **débito pelo bucket − script**, incluindo finalização e outros custos não atribuídos. Não equivale a serialização. [memory.js:24](src/utils/memory.js:24), [cpuAccounting.js:62](src/utils/cpuAccounting.js:62).

Além disso, meter e accounting usam janelas diferentes por padrão: 60 e 600 ticks. `endTick()` ocorre antes de `cpuReport` e do epílogo dos wrappers. [cpuMeter.js:135](src/utils/cpuMeter.js:135), [cpuAccounting.js:26](src/utils/cpuAccounting.js:26), [main.js:527](src/main.js:527).

3. **Desenho mínimo proposto**

Reutilizar o delta já medido por creep; resolver categoria/operação **antes** de executar o role, pois ele pode alterar sua memória. Acrescentar agregação em lote, sem outro relógio por creep. Contar população antes do throttle na passagem existente, usando `census.allOwned()` como origem; nenhum novo scan de `Game.creeps`.

Partição exclusiva, nesta precedência: operação identificada → role local → other. Managers combinam módulos exclusivos e tipos de estruturas; o módulo agregado `structure` não entra novamente. Instrumentação recebe stats/relatórios; resto não atribuído vai para other.

Manter acumuladores no heap. Guardar apenas o vetor do tick anterior para parear com o débito observado no tick seguinte. Fechar janela comum de 100 ticks; médias de CPU, população e fluxos usam **os mesmos ticks válidos**. Publicar:

```js
Memory.stats.cpu.sankey = {
  version: 1,
  fromTick, toTick, ticks, pairedTicks, skippedTicks,
  script, charged, limit, limitUsed, bucketDraw, postScript,
  groups: {
    haulers: { cpu, creeps },
    operations: { cpu, creeps },
    managers: { cpu, creeps },
    upgraders: { cpu, creeps },
    memoryInstrumentation: { cpu, creeps },
    miners: { cpu, creeps },
    builders: { cpu, creeps },
    other: { cpu, creeps }
  },
  operations: [{ kind: "loot", room: "W16N40", cpu, creeps }],
  managers: [{ name: "spawn", cpu }]
};
```

Todos os números de custo/população são médias por tick da janela pareada; limites e cobertura são explícitos. `postScript` entra em `memoryInstrumentation`, identificado como **residual estimado**. Cabeçalho: “gasto X / limite L; script Y + pós-script Z; bucket N/10000”. Para escrever literalmente “Memory write Z”, seria necessária uma medição adicional; cronometrar `JSON.stringify` artificialmente acrescentaria trabalho e não mediria a serialização efetiva do motor.

Por tick válido: `limitUsed=min(charged,limit)` e `bucketDraw=max(charged-limit,0)`; depois calcular médias. `max(média−limite,0)` esconderia saques intercalados com reposição. Distribuir as duas fontes proporcionalmente entre categorias é uma **convenção visual**, não atribuição causal.

Exporter, gauges dedicadas:

```text
screeps_cpu_sankey_edge{source,target}                 # CPU/tick
screeps_cpu_sankey_creeps{group}                      # população média
screeps_cpu_sankey_cpu_per_creep{group}               # cpu / população
screeps_cpu_sankey_summary{field}                     # escalares acima
```

Arestas: `limit|bucket → categoria`; `operations → loot W16N40`; `managers → spawn`, etc. Instant query `screeps_cpu_sankey_edge`, formato Table, labels em colunas, renomear `Value` para `value`: entrega `source,target,value`. Contagens ficam em consulta auxiliar/tooltips; nomes e números permanecem separados.

4. **Riscos e limites**

- Caps configuráveis, por exemplo 32 pares operação/sala; excedentes em `other`. Managers em enum fixa. Nunca usar creep name, squad ID, tick ou valor numérico em labels.
- Limitar também o universo histórico de salas para conter churn de séries; limpar gauges desaparecidas a cada publicação.
- Publicar só snapshots fechados; arrays limitados, sem histórico em Memory. Mais Memory aumenta justamente o custo investigado.
- Bucket cheio/vazio, pixels, gaps e resets invalidam inferências. Expor cobertura e omitir fluxos completos quando inválidos; residual negativo deve sinalizar inconsistência.
- O lap atual carrega overhead de iterações puladas para a próxima execução medida; atribuição por operação terá essa aproximação.

**Handoff:** análise concluída; arquivos alterados: nenhum. Checks: `node --check` nos três JS, AST do exporter, JSON do dashboard e teste local dos labels passaram. Sem rede/API; smoke/build não executados. Graphify CLI falhou; consulta local ao grafo funcionou, sem tokens de API. Risco principal: apresentar residual como serialização exata ou combinar janelas incompatíveis.

STATUS: DONE_WITH_CONCERNS
SUMMARY: O Sankey parcial já é viável; o completo requer atribuição exclusiva por operação e janela pareada, preservando o pós-script como residual estimado.