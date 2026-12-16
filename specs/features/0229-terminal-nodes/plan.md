# 0229 — Terminal Nodes — Plan

## Approach

Um módulo só (`utils/terminalLink`) responde "este terminal alcança aquela sala?" e "isto é o
nó?". Cada ponto que escolhe ordem, origem ou destino pergunta a ele antes de chamar o engine.
Sem `Game.map.hasTerminalConnection` (servidor privado, smoke) tudo segue como antes.

## Modules

### New

| Path | Purpose |
|------|---------|
| `src/utils/terminalLink.js` | `connected(a, b)` com cache no heap (`terminalLink.cacheTicks`), `adjacent`, `isNode`, `isolated(room)` com log de transição, `reset()` para testes |

### Changed

| Path | Change |
|------|--------|
| `src/utils/damagedStructures.js` | `ids()` pula `terminalLink.isNode(s)` |
| `src/utils/terminalOps.js` | `scoredOrders` (candidatos) filtra ordens desconectadas; `transfer()` recusa par desconectado; `tickTransfer`/`startRelaySend` seguram o `send()` em `waiting`; `dispatchTerminalMessage` pula origens desconectadas |
| `src/utils/terminalRouting.js` | relay exige as duas pernas conectadas (`relay-disconnected`); `opts.connected` injetável |
| `src/utils/swingTrade.js` | `quote()` e `internalSource()` filtram por conexão |
| `src/utils/craftPurchaseBook.js`, `src/utils/powerPurchase.js`, `src/utils/marketFlip.js` | só ordens alcançáveis; `marketFlip.pricingRoom()` memoizado por tick |
| `src/utils/terminalMessenger.js` | destino e custo de mensagem só por origens conectadas |
| `src/rooms/energyBalancing.js` | origens só conectadas ao alvo; `terminal-disconnected` quando a conexão eliminou todas |
| `src/utils/stats.js` | `rooms.<sala>.terminalIsolated` |
| `src/utils/config.js` | `terminalLink.cacheTicks`, `terminalLink.isolationCheckTicks` |
| `test/smoke.js` | assertions `0229:` |

## Data shapes

- Heap: `pairs` (`"A|B" -> { tick, value }`, limpo ao passar de 5000 entradas) e `isolation`
  (`room -> { tick, value }`).
- `Memory.stats.rooms.<sala>.terminalIsolated`: 0/1.

## How it satisfies the constitution

- **CPU:** uma chamada do engine por par a cada 50 ticks; vizinhas e mesma sala não chamam.
- **Memory:** nenhum objeto de jogo; estado no heap.
- **Fail-soft:** API ausente ou erro → `connected` true.
- **Config:** intervalos em `utils/config`.

## Risks & mitigations

- **Tipo do nó:** a doc confirma `STRUCTURE_TERMINAL_NODE = "terminalNode"`; `isNode` aceita ambos.
- **Envio sem conexão:** a doc confirma `ERR_NO_PATH` em `send()` e `deal()`. O filtro evita a
  chamada; se o cache estiver velho, o `ERR_NO_PATH` marca o par como desconectado
  (`markDisconnected`) e a operação espera com o erro de conexão.
- **Cache de 50 ticks:** uma cadeia que cai custa no máximo uma tentativa falha por par, que já
  corrige o cache.
