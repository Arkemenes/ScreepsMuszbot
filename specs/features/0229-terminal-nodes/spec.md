# 0229 — Terminal Nodes: reparo, conexão de terminal e sala isolada

- **Status:** done
- **Owner:** Arkemenes / Lead
- **Created:** 2026-12-16
- **Origem:** atualização "Terminal Nodes" do Screeps World (Steam, 2026-12-16) e a doc da API
  (`screeps/docs`: `api/source/StructureTerminalNode.md`, `Map.md`, `StructureTerminal.md`)

## Problem

A atualização "Terminal Nodes" pôs em toda sala um `StructureTerminalNode` neutro sobre um
tile de parede (2.000.000 hits, regenera 400/tick, ninguém repara nem desmonta). Ela também passou a
exigir uma cadeia de nós ativos para `StructureTerminal.send()` e `Game.market.deal()` entre
salas que não são ortogonalmente adjacentes. A conexão se consulta com
`Game.map.hasTerminalConnection(roomName1, roomName2)`. Um nó destruído deixa uma ruína por 500
ticks; o nó novo nasce inativo e só ativa depois de regenerar os hits (~5000 ticks).

Pela doc: o tipo é `STRUCTURE_TERMINAL_NODE` (`"terminalNode"`), herda só de `Structure` e
continua ativo mesmo danificado. Duas salas não vizinhas se conectam quando **cada uma faz
divisa com uma sala que tem nó ativo** de uma mesma cadeia; **o nó da própria sala com terminal
não conta**. A resposta vale para o tick inteiro (nós ativos no início dele). `send()` e
`deal()` sem conexão devolvem `ERR_NO_PATH`; `StructureTower.repair` devolve
`ERR_INVALID_TARGET` para o nó; `calcTransactionCost` não depende da cadeia.

Isso afeta o bot em três pontos:

1. **Reparo.** `utils/damagedStructures.ids()` põe na lista toda estrutura com
   `hits < hitsMax` (exceto o controller). Um nó em regeneração ou danificado entra como
   `critical`, fica no topo da ordem de `rampartRepair.priorityKey` e prende torres e builders
   num reparo que o engine recusa, enquanto ramparts e o resto da sala ficam sem reparo.
2. **Conexão.** Nenhum ponto de escolha de ordem ou de envio confere a conexão. Uma ordem de
   sala sem cadeia continua vencendo a ordenação e queimando um `deal()` a cada
   `dealRetryTicks`. Um `send()` para uma sala desconectada falha e a operação volta a
   `waiting` sem dizer por quê.
3. **Sala isolada (defesa).** Um inimigo pode destruir os nós das (até 4) salas que fazem divisa
   com uma sala nossa para cortá-la do mercado e das nossas outras salas antes de um ataque. Hoje o balanceamento de energia
   continuaria escolhendo uma origem que não alcança a sala sitiada, e nada mostra que ela está
   isolada.

## Desired outcome

- O nó nunca entra na lista de reparo.
- Ordens e transferências só são tentadas entre salas conectadas. A conexão fica indisponível
  como motivo explícito, e o bot escolhe a próxima ordem ou origem conectada.
- Uma sala nossa sem conexão com nenhuma outra sala nossa com terminal (fora as vizinhas, que sempre
  transferem direto) aparece como isolada: um log na transição, `stats` por sala e o motivo
  `terminal-disconnected` no balanceamento, que passa a usar só origens que a alcançam.

## In scope

- Novo `src/utils/terminalLink.js`:
  - `connected(a, b)` é `true` para a mesma sala, para salas ortogonalmente adjacentes, para um
    nome ausente (ordens de pixel/accessKey/cpuUnlock), quando `Game.map.hasTerminalConnection`
    não existe (servidor privado, smoke) ou quando ele lança erro. No resto, devolve o resultado
    do engine, guardado no heap por `terminalLink.cacheTicks` ticks (padrão 50).
  - `isNode(structure)` reconhece o nó pelo `structureType` (`STRUCTURE_TERMINAL_NODE` quando a
    constante existe, ou `"terminalNode"`), e também pelo nome do construtor
    `StructureTerminalNode`.
  - `isolated(roomName)`: há pelo menos uma outra sala nossa com terminal que não é vizinha e
    nenhuma delas está conectada. Calculado no máximo a cada `terminalLink.isolationCheckTicks`
    (padrão 50). Loga `[terminalLink] <sala> isolada` / `reconectada` na transição.
- `utils/damagedStructures.ids()` ignora o nó (`isNode`) e, como manda a doc de `Creep.repair`,
  todo tipo fora de `CONSTRUCTION_COST` (invader core, power bank, keeper lair), que o motor
  recusa reparar. Sem a tabela `CONSTRUCTION_COST` (smoke), só o nó sai.
- Filtro de conexão nos pontos de escolha de ordens: `terminalOps.scoredOrders()` (só com
  `candidatesOnly`), `swingTrade.quote()`, `craftPurchaseBook.quote()`,
  `marketFlip` (pernas de compra e venda) e `powerPurchase`.
- Transferências: `terminalOps.transfer()` recusa um par desconectado (com o erro
  `sem conexão de nós de terminal`); `tickTransfer()` e `relaySend()` não chamam `send()` quando
  o par perdeu a conexão depois de criado; a operação fica em `waiting` com esse erro.
  `terminalRouting.quote()` só considera o relay quando as duas pernas estão conectadas; se
  não estão, a rota fica `direct` com motivo `relay-disconnected`. Origens internas de
  `swingTrade.internalSource()` e as mensagens de `terminalMessenger` também pulam salas desconectadas.
- `rooms/energyBalancing`: as origens candidatas para um alvo são só as conectadas a ele; sem
  nenhuma por esse motivo, o observado é `terminal-disconnected`.
- `stats.rooms.<sala>.terminalIsolated` (0/1).
- Defaults novos em `utils/config.js`: `terminalLink.cacheTicks`, `terminalLink.isolationCheckTicks`.

## Out of scope

- Atacar o nó de uma sala inimiga (bloqueio econômico ofensivo): linha própria no `ROADMAP.md`.
- Preferir o relay quando só a rota direta está desconectada.
- Mudança no `exporter.py` ou no `grafana.json` (o caminho novo de stats sai pelo exporter
  genérico; painel fica com o usuário).
- Season (terminais só entre salas próprias, raider nests).

## Acceptance criteria

1. `"0229: damagedStructures ignores the terminal node"` — um nó com `hits < hitsMax` na sala não
   aparece em `damagedStructures.sorted(room)`, e um rampart danificado aparece.
   `"0229: damagedStructures skips types outside CONSTRUCTION_COST"` e
   `"0229: damagedStructures keeps unknown types when CONSTRUCTION_COST is missing"`.
2. `"0229: connected() defaults to true without hasTerminalConnection"` e
   `"0229: connected() trusts adjacent rooms and caches the engine answer"`.
3. `"0229: scoredOrders drops orders from a disconnected room"` — com
   `hasTerminalConnection` dizendo `false` para a sala da ordem de melhor preço, o candidato
   escolhido é a ordem conectada.
4. `"0229: transfer() rejects a disconnected pair"` e
   `"0229: tickTransfer holds a send when the pair lost its connection"`.
5. `"0229: relay quote falls back to direct when a leg is disconnected"`.
6. `"0229: energyBalancing reports terminal-disconnected for an isolated target"`.
7. `"0229: isolated() flags a room cut off from every non-adjacent terminal"`.
8. Filtros de `swingTrade.quote()`, `craftPurchaseBook.quote()`, `marketFlip`,
   `powerPurchase` e `terminalMessenger`: `"0229: market helpers skip disconnected orders"`
   (`powerPurchase.plan` como amostra no smoke; os demais ficam com a revisão).
9. `"0229: stats publish terminalIsolated per room"`.
10. `"0229: ERR_NO_PATH from send() marks the pair disconnected"` — um `ERR_NO_PATH` de
    `send()`/`deal()` grava o par como desconectado no cache (`terminalLink.markDisconnected`)
    e a operação fica em `waiting` com o erro de conexão.

## Constitution check

- **CPU:** `hasTerminalConnection` só é chamado por par distinto e guardado no heap por 50 ticks;
  `isolated()` roda no máximo a cada 50 ticks por sala com parada no primeiro par conectado.
  Nenhum `room.find` novo: `damagedStructures` já usa `roomCache.structures`.
- **Memory:** nada de objeto de jogo; o estado de isolamento fica no heap e só o 0/1 vai para
  `Memory.stats`.
- **Fail-soft:** sem a API ou com erro do engine, tudo se comporta como antes (`connected` true).
- **Config:** intervalos em `Memory.settings` via `utils/config`.
- **Testável offline:** stubs de `Game.map.hasTerminalConnection` no smoke.
