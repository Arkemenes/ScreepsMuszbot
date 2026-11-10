# 0223 — Memory.stats em segmento

- **Status:** done (local)
- **Owner:** usuário (pedido 2026-11-10)
- **Created:** 2026-11-10

## Problem

`Memory` tem 228 KB e o engine a serializa em todo tick (~2,2 CPU/tick). `Memory.stats`
responde por 59 KB, ~0,55 CPU/tick, embora só seja reconstruído a cada 60 ticks e o
exporter o leia 1x por minuto.

## Desired outcome

`Memory.stats` continua existindo para o código do bot, sem entrar na serialização.
Os stats chegam ao exporter por um segmento, gravado ~1x por minuto.

## In scope

- `utils/statsStore.js`: `attach()` torna `Memory.stats` uma propriedade não enumerável
  a cada tick em `memory.wrap`. `JSON.stringify` passa a ignorá-la.
- `flush()` grava `JSON.stringify(Memory.stats)` no segmento fixo **99**, a cada
  `stats.segment.flushTicks` (12, ~1 min).
- `planStore`: nunca aloca o 99 (`MAX_SEGMENT` 98). O engine aceita no máximo 10
  segmentos por tick: um flush sem vaga é adiado e o próximo `activate` deixa uma
  livre, como os outros stores de segmento.
- Acima de `stats.segment.maxChars` (100 KB), o flush tira `market`, `activities`,
  `economy` e `rooms`, nessa ordem, até caber, e registra um aviso limitado.
- `exporter.py`: lê o segmento e, se vier vazio, inválido ou com erro, cai em
  `/api/user/memory?path=stats`.
- `tools/screeps-api.js`: `cpu` e `memory stats*` leem do segmento.
- Rollback: `stats.segment.enabled = false` devolve os stats à Memory e esvazia o segmento.
- Procedimento de troca do exporter em `docs/exporter-deploy.md`.

## Out of scope

- Restaurar `Memory.stats` do segmento depois de um reset global. O único campo
  persistente é `lastGlobalReset`, recriado no reset. Os demais só preenchem a lacuna
  até a próxima janela (até 60 ticks), lacuna aceita nos gráficos.
- Mudar valores ou nomes das métricas no Grafana.

## Acceptance criteria

Strings de assertion em `test/smoke.js`:

- [ ] `0223: Memory.stats stays readable and leaves the serialized Memory`
- [ ] `0223: stats survive an assignment without returning to the serialized Memory`
- [ ] `0223: the segment is written once per flushTicks`
- [ ] `0223: flush waits when ten segments are already in use`
- [ ] `0223: oversized stats drop detail to fit the segment`
- [ ] `0223: planStore never allocates the stats segment`
- [ ] `0223: activate leaves a free slot after a deferred flush`
- [ ] `0223: a payload that cannot fit waits for the next interval`
- [ ] `0223: disabled store keeps stats in Memory and empties the segment`

Medição ao vivo depois do deploy: Memory serializada abaixo de 175 KB, `memEst` com
queda de pelo menos 0,4 CPU/tick e métricas do exporter sem lacuna depois de um poll.

## Constitution check

§1 e §2: tira 59 KB da serialização por tick; o custo do flush é ~0,05 CPU/tick.
§3: `guard("statsFlush")` e fallback no exporter. §4: assertions acima. §6: config.
