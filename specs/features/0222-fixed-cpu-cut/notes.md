# 0222 — Evidência e decisões

## Resultado local

Implementação conservadora, sem rede, API, SSH, Grunt, deploy ou commit.
**A meta de −1,0 CPU/tick e Memory <205 KB não está comprovada nem coberta
pela estimativa abaixo.** Os custos de partida são os da spec de 2026-11-10;
não são medições desta execução. Não houve medição de CPU do jogo.

Todos os ganhos abaixo são **estimativas**, dependentes da distribuição dos
dados e da população. Não somar custo atribuído de um `room.find` transferido
entre spans como se fosse economia total. Não foram alterados `Memory.stats`,
seus valores/cadências, nem `Memory.rooms`.

## 1. Memory: retenção

Span: serialização pós-script (`Memory`, sem span JS próprio). Custo da spec:
228 KB / ~2,2 CPU/tick. Referência linear aproximada: ~0,0096 CPU/tick por KB;
essa proporção serve somente para estimar, não mede o custo marginal real.

Antes de decidir, busca local em todos os `.js`/`.py` do repositório (excluindo
dependências, bundle, legado e grafo) por `operations`, `recovered`,
`recoveredAdoptions`, `observations` e `closed`, seguida da leitura dos
consumidores abaixo. `rg` está indisponível; a busca foi feita com Python.

| Histórico / custo da spec | Consumidores e decisão | Ganho estimado |
| --- | --- | --- |
| `terminalOps.operations`: 26 KB, só 5/20 concluídas | **Sem novo corte.** `terminalHistory.prune` já elimina finalizadas sem referência, com `terminalOps.operationRetentionTicks = 0`. Protege cadeia/flip, hauler, pais de receipts, intents e listings. Leitores: `terminalOps`, `terminalIndex`, `terminalClaims`, `terminalFuel`, `craftLedger`, `craftPurchaseBook`, `marketAccounting`, `resourcePolicy`, `ordersAudit`, `powerPurchase`, `powerStatus`, `swingTrade`. Finalizada não significa descartável: limites por contagem poderiam apagar dependências e contabilidade. Assertion exata da spec confirma a retenção preexistente e a proteção do pai de uma operação ativa. | 0 adicional |
| `craft.recovered`: 6,6 KB | **Descartado novo cap.** `craftLedger.reconcileRecovered/recoveredBasis` usa saldo físico e custo por recurso; `craftPlanner` e `craftChain` chamam essas funções para precificar e abrir cadeias. `releaseRecovered` já limita por `craft.recoveredKeep` apenas entradas sem saldo. Não remover entradas com estoque para alcançar a meta de bytes. | 0 adicional |
| `craft.recoveredAdoptions`: 5,3 KB | **Descartado novo cap.** `craftLedger.recoveredBasis` devolve o receipt antes de debitar novamente. `craftChain.open` é o escritor indireto. A retenção atual já protege chains ativas; reduzir mais a janela sem prova de ausência de retry quebraria idempotência após reset. | 0 adicional |
| `swing.observations`: 10,8 KB | **Aplicado parcialmente.** `fixedCpu.swingObservationKeep` (20) limita observações de diagnóstico por recência. `swingTrade` escreve e `swingStatus` as mostra; o scan já substituía todo o histórico. `terminalFuel.plan` também lê quotes `eligible`, `cost > 0`, sem `opId`: todas ficam protegidas, inclusive antigas (uma mudança de `quoteMaxAge` pode torná-las úteis). Limite é de registros sem dependência, não limite absoluto. Quotes ligadas a uma operação não alimentam esse fallback de combustível. Poda antes do gate e após o scan, sem tocar `pending` ou `noRelist`. | 0–0,10 CPU/tick; teto teórico é o histórico inteiro, redução real pode ser zero com poucas entradas ou todas protegidas |
| `experiments.closed`: 8,8 KB | **Aplicado.** Leitores: `experiments.status` usa os últimos 5; `experiments.stats` somente o último. `autoStart` usa `done`/`running`, nunca `closed`. `fixedCpu.experimentClosedKeep` (5) limita retenção adicional, respeitando `experiments.keepClosed` se menor. Não reduz a janela diagnóstica de 5 se a configuração existente permitia 5+. Poda também em `reconcile`, sem esperar novo encerramento. Mantém campos completos nos registros retidos, `done`, overlays e running. | ~4,4 KB / ~0,04 CPU/tick se as 10 entradas forem de tamanho parecido; estimativa, não snapshot |

Assertion aplicada: `0222: swing observations and closed experiments are capped by config`.
Também verifica stats/status idênticos antes/depois e preservação de `done`.
Meta −25 KB **não demonstrada**: a maioria dos dados listados tem consumidores
ativos ou já possui GC seguro. Nenhuma assertion de cap de craft foi adicionada,
porque nenhum novo cap de craft foi aplicado.

## 2. Cadência de stats

Spans/custos da spec: `stats.activityRoi` ~0,2 e `stats.energyFlow` ~0,16 CPU/tick.
**Descartado** reduzir a frequência dos módulos. `activity.tick()` publica a
cada tick (inclusive `published.at`, valores cumulativos e fechamento de
atividades), não apenas no fechamento da janela. A implementação real está em
`utils/activity.js`, fora dos módulos atribuídos para escrita nesta unidade.
Em `energyFlow.step`, `energyLedger.tickCategories` e os sinks de creeps são
consumidos por tick; `win.ticks` mede observações reais e os estoques preservam
o último valor mesmo se uma sala deixar de ser própria. Pular ticks perderia
gastos ou mudaria coverage/valores. Ambas as janelas já têm cadência de
fechamento/persistência; mudar `stats.js` não remove o trabalho dos guards no
`main`. Ganho estimado: **0**, nenhuma alteração nem assertion de cadência.

## 3. Observer

Span: `observer`; custo da spec ~0,3 CPU/tick de lógica própria.
**Aplicado:** cache no heap da geometria para exploração e highways. Chave por
alcance e lista ordenada das salas dos observers. Armazena nomes e índices,
nunca estruturas persistentes. A cada decisão lê `lastVisit`/`enemies` vivos,
preserva traversal, desempates, sobreposição e primeiro observer elegível.
Mudança de alcance/ordem/sala recompõe o cache, e só duas entradas ficam no heap.
Pedidos explícitos, cadências, orçamento global e trecho `autoLoot` intocados.
Ganho estimado: **0,03–0,12 CPU/tick**; scoring e leitura do intel continuam.
Assertions adicionais verificam equivalência ao algoritmo anterior, mudança
de prioridade/visão/ordem e invalidação por alcance.

## 4. Intel por sala própria

Span: `intel`; custo da spec 0,87 CPU/tick.
**Descartado** atrasar/reusar resultado entre ticks sem sinal exato de mudança.
Dados estáticos (`sourceNumber`, mineral, controller) já são inicializados
uma vez. Hostiles, diplomacia, incidentes e defesa devem continuar imediatos.
Estruturas hostis já têm cadência de 10 ticks (ou imediata com ameaça).
`numberOfTowers` paga o primeiro `roomCache.structuresByType` da sala: ignorar
essa chamada só desloca o fill de `FIND_STRUCTURES` para outro subsistema;
não demonstra redução total. Nenhum sinal de versão exato de topologia está
disponível neste escopo sem ler a lista atual. Ganho estimado: **0**.

## 5. Builder e spawning

Spans/custos da spec: `builder.opportunistic` 0,45; `spawn.pre` 0,48 CPU/tick.

- **Builder aplicado:** índice espacial no heap, por tick e identidade da lista
  compartilhada, somente acima de `fixedCpu.builderSpatialMin` (32). Buckets de
  coordenadas evitam varrer a lista inteira em cada query. Ordena índices locais
  para preservar empates e lê `hits`/`progress` vivos. Novo tick descarta todas
  as listas, inclusive objetos. Mantém o selector linear para listas pequenas.
  Estimativa: **0,05–0,20 CPU/tick**, dependente de builders/listas grandes.
  Smoke compara 40 posições com o selector linear, testa empate entre buckets,
  alteração de hits no mesmo tick e posições no próximo; contador de operações
  verificou 506 leituras de posição (<1.000) em vez de 4.000 candidatos lineares.
  Essa contagem offline não é uma medição de CPU do Screeps.
- **Spawn aplicado parcialmente:** `WeakMap` do custo de body no ramo de renewal.
  Tipos das partes são imutáveis durante a vida do creep; dano/boost não altera
  `BODYPART_COST`. Body novo é outra chave, weak references não retêm mortos.
  Gates de energia, TTL, CLAIM, helpers, requests e needs permanecem vivos.
  Caches de needs/no-demand/idle verdict já existiam; ampliar sua validade
  alteraria resposta a mudanças de demanda. Estimativa: **0–0,02 CPU/tick**;
  não atribuir os 0,48 inteiros a este ramo. Assertion usa getter para provar
  uma leitura por body e independência de dano/body substituto.

## 6. runLootJob

Span: `hauler.runLootJob`; a spec **não informa custo isolado**. Os +0,63 CPU
citados são da atividade dos haulers, não desta rotina nem uma regressão.
**Aplicado:** `fixedCpu.haulerLootReusePath` (10) nos quatro `moveTo`: pickup,
withdraw, entrega e espera perto de storage. Seletores e operações intocados.
Ganho estimado: positivo somente em movimento repetido, **não quantificado** e
**excluído da meta fora do loot**. Assertion exata da spec executa os quatro
ramos com override 37 e verifica alvo, `range: 1` e `reusePath`.

## Verificação e pendências

- `node --check`: oito JS tocados, verde.
- `node test/smoke.js "<raiz deste worktree>"`: verde, 14.208 assertions,
  incluindo 11 da seção 0222. Na primeira versão, a fixture nova usava o `Game`
  lexical do harness em vez de `global.Game`; corrigida. O contador de posições
  tinha um limite inicial de 400 incompatível com a cobertura dos buckets:
  mediu 506, e o teste exige redução de pelo menos 75% (<1.000 de 4.000).
- `git diff --check`: verde.
- Dependências locais: worktree veio sem `node_modules`; junction local para
  o `node_modules` já instalado no checkout principal, sem download/alteração
  das dependências. A primeira tentativa de smoke falhou por módulo ausente.
- Consulta graphify tentada antes do fonte: launcher falhou (`uv trampoline`),
  pacote Python indisponível. Fallback leu anchors e relações AST diretamente de
  `graphify-out/graph.json`. Sem escrita no grafo: fora dos caminhos atribuídos
  e ferramenta indisponível; atualização incremental fica para o lead.
- Estimativa total fora do loot: **~0,12–0,48 CPU/tick**, não −1,0 demonstrado.
  O intervalo não é evidência de ganho live. Confirmar bytes/CPU após integração
  e deploy pelo lead; não marcar o alvo global da feature como alcançado.
