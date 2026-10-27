A base existe para gastos e terminais; faltam a origem da energia e a contabilidade comum por atividade. Referências abaixo são do checkout observado, sujeito às edições concorrentes.

1. **O que já é medido**

| Fonte, destino ou aresta | Evidência existente |
|---|---|
| Spawn, renew, build, repair, upgrade e torres | `src/utils/energyLedger.js:42` define categorias; `:202` expõe o tick; `:275` soma janela padrão de **60 ticks**, sem dividir por ticks. Qualidade/estimativas em `:225`. |
| Controllers | Upgrade estimado por role em `energyLedger.js:215`; progresso observado separado em `src/utils/energyReport.js:246`. Energia consumida e progresso boostado são medidas distintas. |
| Estoque/reserva | `energyReport.js:65` soma storage, terminal e containers. Blocos padrão de 10 ticks, janela de 1500 em `:42`; delta e renda proxy em `:305`. **Não identifica fontes**. |
| Mercado: compras, vendas, frete e taxas em créditos | `src/utils/terminalOps.js:376` registra operação, owner, sala, origem/destino, quantidade, créditos, `transactionEnergy`, `marketFees`. Deals conciliados em `:743`; fills de listings em `:1154`. |
| Terminal entre salas próprias | `terminalOps.js:1439` confirma envio e registra quantidade/frete. `sentAmount` representa enviado; `receivedAmount` acompanha recebimento operacional/descarregamento, não constitui outra chegada ao terminal (`:1783`, `:1846`). |
| Balanceamento | Está em **`src/rooms/energyBalancing.js`**: cria operações em `:164`; publica estado, origem, solicitado/enviado em `:178`. |
| Harvest próprio, remotes e loot | Há ações e atribuições, sem acumuladores de produção/entrega. Harvest entra como “agiu”, sem quantidade em `src/utils/energyWork.js:161`. Entregas: `src/roles/remoteHauler.js:148`, `src/roles/looter.js:118` e `:275`. |
| Publicação/Grafana | `src/utils/stats.js:275` publica RCL/estoques e `:300` ledger/report. Exporter: gasto por categoria em `exporter.py:353`, transfers em `:271`. Dashboard atual mostra transfers (`grafana.json:2459`), gastos (`:2633`) e renda **proxy** (`:5703`); não há Sankey/ROI. |

2. **O que falta**

- Separar entrada por harvest próprio, remote específico, alvo real de loot, compra e terminal próprio; também retiradas/aportes líquidos da reserva.
- Dividir spawn por finalidade. O custo já é registrado após spawn bem-sucedido em `src/rooms/spawning.js:421`, mas `:431` guarda apenas categoria/sala.
- Atribuir entregas, boosts, renew, CPU e frete ao mesmo activity ID; conservar início/fim e totais após encerrar a missão. Hoje `src/rooms/looting.js:159` apaga a missão.
- Registrar demais consumos/perdas: links, aplicação de boosts, processamento de power, decay/morte etc. `src/structures/powerSpawn.js:21` não alimenta o ledger.
- Conciliar operações externas/não geridas: o log atual não é um livro completo de todas as transações da conta.
- ROI realizado: `src/utils/marketFlip.js:238` acumula **`expectedNetProfit`**. Swing usa owner contínuo por sala/recurso (`src/utils/swingTrade.js:204`), sem fechar um ciclo econômico. A compra de power em edição já tem acumulados de quantidade/créditos/frete (`src/utils/powerPurchase.js:193`), mas não comprova retorno.

3. **Desenho mínimo proposto**

**Janela e conservação.** Acrescentar um observador de fluxos independente, alimentado por eventos, com acumuladores esparsos por sala/tick. Agregar em blocos de 10 ticks e ring de aproximadamente 1000 ticks no heap; persistir blocos fechados e checkpoints em segmento versionado. Reaproveitar o padrão de `src/utils/energyReportStore.js:193`, respeitando alocação de `src/utils/planStore.js:125`. Publicar somente resumo a cada intervalo de stats (`stats.js:166`).

Cada bloco guarda entradas, saídas, pares de terminal, snapshots inicial/final e cobertura. Taxas usam ticks realmente cobertos; gaps/reset não viram zeros. Se mantiver blocos inteiros, expor o intervalo real, aproximadamente 1000 ticks.

Definir explicitamente:

- `R`: reserva em storage; `A`: energia operacional restante, incluindo carga sob custódia.
- `fromReserve=max(-ΔR,0)`; `toReserve=max(ΔR,0)`, calculados sobre a janela.
- `residual = entradas + fromReserve − saídas − toReserve − ΔA`.

Mostrar `unaccounted ±` assinado; valores negativos exigem aresta visual invertida, pois Sankey usa magnitude positiva. Não esconder residual em `other`: este significa categoria conhecida porém agregada.

Centro: um nó por sala própria, RCL e flag de hub configurável; o hub aliado de `terminalRelay` não deve ser automaticamente classificado como próprio. Cabeçalho: entrada externa/tick, estoque final com Δ/tick, upgrade/tick e percentual das saídas, com denominador explícito.

**Spawn → atividade.** No ponto central anterior ao spawn, preencher `memory.activityId` e registrar o custo do corpo realmente escolhido, inclusive fallback, apenas no spawn real bem-sucedido:

- loot: aproveitar `lootId` (`looter.js:371`);
- remote: ID da sessão de mineração por home/alvo; ambos os roles já têm `targetRoom` (`remoteHauler.js:181`, `src/roles/remoteMiner.js:151`);
- helper: preservar mãe pagadora e sala beneficiária (`src/roles/helper.js:97`);
- demais: `home:<sala>:<purpose>`.

Renew e boosts confirmados debitam a mesma atividade. Para boost, aproveitar recibo confirmado de `src/utils/boostExecutor.js:179`, incluindo energia e composto.

**Entrega → retorno.** Emitir evento com activity ID, recurso, quantidade, origem real e sala receptora; conciliar no tick seguinte, com deduplicação e qualidade explícita. `OK` sozinho não prova quantidade executada.

Creditar uma única admissão no patrimônio doméstico, inclusive entrega direta a trabalhador. Relay creep→creep preserva proveniência, sem gerar retorno; handoff é relevante em `src/utils/handoff.js:56`. Saque oportunista no caminho precisa registrar o alvo real, além da missão. Movimentação posterior entre storage/terminal/salas próprias não gera novo retorno.

Valorar no snapshot existente de mercado (`src/utils/market.js:371`), congelando preço/tick e mantendo quantidade bruta. Preço ausente fica `unpriced`. Separar valor entregue estimado de receita realizada: vender depois o mesmo recurso não pode somar os dois como retorno.

Para flips, usar buy/sell reais, taxas e estoque remanescente; owners já conectam as pernas (`marketFlip.js:168`, `:283`). Power pode mostrar custo/retorno projetado; ROI realizado depende de benefício operacional efetivamente medido.

**CPU.** Acrescentar activity ID ao batch já existente no loop (`src/main.js:437`), sem outro percurso de creeps. CPU compartilhada fica em overhead ou recebe regra declarada. Manter CPU bruta e conversão opcional `cpu × creditsPerCpu`, configurável e datada; é custo de oportunidade, não débito real.

**Shape compacto sugerido:**

```js
Memory.stats.economy = {
  version: 1, fromTick, toTick, observedTicks, gapTicks,
  rooms: {
    W7N49: {
      rcl, hub, reserveEnd, reserveDelta, activeDelta,
      sources: {}, sinks: {}, residual
    }
  },
  transfers: [{ from, to, sent, arrived, fee }],
  activities: [{
    slot, id, kind, home, target, startTick, endTick,
    window: { costs: {}, returns: {}, cpu, net, roi },
    lifetime: { costs: {}, returns: {}, cpu, net, roi },
    quality
  }],
  other: {}
};
```

Limitar atividades a top-N estável, por exemplo 20, mais `other`; limitar também alvos/arestas. Histórico detalhado e atividades encerradas ficam em arquivo segmentado com retenção limitada. `roi=(returns−costs)/costs`; custo zero ou avaliação incompleta retorna `null`.

**Prometheus/Grafana:**

- `screeps_energy_flow_per_tick{room,source,target}`: valor numérico vira coluna `value`; consulta instantânea, formato tabela, labels→campos.
- `screeps_terminal_energy_per_tick{from_room,to_room,phase="sent|arrived|fee"}`.
- `screeps_energy_residual_per_tick{room}`, cobertura e tick do snapshot; RCL/hub em métricas de nó separadas.
- `screeps_activity_cost_credits{slot,kind,component,scope}`, retorno, CPU, net e ROI equivalentes; `scope="window|lifetime"`. Metadados/início/fim associados ao slot.

Adicionar exporter explícito: o fallback atual transforma listas em caminhos indexados (`exporter.py:159`), não fornece labels de aresta/atividade. Substituir gauges a cada snapshot; não usar `rate()` sobre médias de janela. IDs históricos em labels causam churn mesmo com top-N; usar slots estáveis nas métricas numéricas.

4. **Riscos e handoff**

Principal risco: dupla contagem. Uma transferência própria gera saída e entrada pareadas, mais **um** frete; no total do império, o principal cancela. Descarregar terminal não é nova chegada. Compra de energia usa quantidade bruta mais frete separado, ou líquido, nunca ambos. Reserva e carga em trânsito precisam da mesma fronteira contábil dos eventos.

CPU/Memory: hooks globais, conciliação e serialização podem custar mais que os acumuladores. Usar census/roomCache, eventos limitados, mapas esparsos e orçamento de bytes; não ampliar cegamente o histórico por tick do ledger. Persistência concorrente exige ajuste de schema, não gravação paralela no mesmo segmento.

Handoff: investigação e desenho concluídos com evidência estática. **Arquivos alterados: nenhum.** Checks: leitura de código/config/dashboard e consulta local ao grafo por fallback JSON; CLI graphify falhou no trampoline `uv`, e `rg` estava indisponível. Sem testes, build, rede, API ou atualização do Linear. Limitações: checkout concorrente e ausência de validação runtime.

STATUS: DONE_WITH_CONCERNS  
SUMMARY: Há telemetria reutilizável de gastos e terminal; Sankey conservativo e ROI exigem eventos de origem/entrega, activity IDs e acumuladores limitados com qualidade explícita.