# 0222 — Reduzir CPU fixa

- **Status:** done (local)
- **Owner:** usuário (pedido 2026-11-10)
- **Created:** 2026-11-10

## Problem

Limite de 20 CPU, demanda de ~22,5 sem os cortes automáticos. O bucket fica em
~1.000 e `craftPlanner`, `market`, `swingTrade` e `terminalOps` seguem parados.
Medição de 2026-11-10:

- `Memory` tem 228 KB e custa ~2,2 CPU/tick para serializar. Históricos:
  `terminalOps.operations` 26 KB (5 de 20 concluídas), `craft.recovered` 6,6 KB,
  `craft.recoveredAdoptions` 5,3 KB, `swing.observations` 10,8 KB,
  `experiments.closed` 8,8 KB.
- Módulos de base: `intel` 0,87, `observer` ~0,3 de lógica própria,
  `spawn.pre` 0,48, `builder.opportunistic` 0,45, `stats.activityRoi` 0,2,
  `stats.energyFlow` 0,16.

Investigação dos haulers: os +0,63 CPU não são regressão de lógica. Com o ARK-341,
`hauler.holdSkip` caiu de 7,1 para 3,1 chamadas/tick e os haulers voltaram a
trabalhar. Sobra `hauler.runLootJob`, com `moveTo` sem `reusePath` explícito.

## Desired outcome

Pelo menos **1,0 CPU/tick** de redução em custo fixo, sem contar o loot (0220 e
0221), mantendo o comportamento e os dados publicados no Grafana.

## In scope

Cada item entra só se o código mostrar que é seguro. O que não for seguro é
registrado como descartado em `notes.md`, com o motivo.

1. Memory: limites de retenção por config para os históricos acima. Só se apaga o
   que nenhum consumidor lê depois de concluído. Meta: −25 KB.
2. `stats.activityRoi` e `stats.energyFlow`: rodar em cadência, sem mudar o valor
   publicado por tick nem perder acumulados.
3. `observer`: reduzir a lógica de base que roda todo tick.
4. `intel`: evitar repetir por sala própria o que não mudou.
5. `builder.opportunistic` e `spawn.pre`: cachear o que hoje é refeito por creep ou
   por tick.
6. `hauler.runLootJob`: `reusePath` por config em todo `moveTo`.

## Out of scope

`autoLoot`, `looter`, `looting`, `lootRelay` e `routing` (0220 e 0221). Mudança no
formato de `Memory.stats` lido pelo exporter. Podar `Memory.rooms` de salas
estrangeiras, porque a exploração voltaria a gastar CPU refazendo a intel.

## Acceptance criteria

Strings de assertion em `test/smoke.js`, uma por item aplicado:

- [ ] `0222: closed terminal operations are capped by config`
- [ ] `0222: recovered craft history is capped by config`
- [ ] `0222: swing observations and closed experiments are capped by config`
- [ ] `0222: activityRoi keeps the same published value on the slower cadence`
- [ ] `0222: energyFlow keeps its accumulated totals on the slower cadence`
- [ ] `0222: runLootJob passes reusePath to moveTo`

`notes.md` lista cada item com o span, o custo atual e a estimativa de ganho.
Medição ao vivo depois do deploy: `Memory` abaixo de 205 KB e queda somada de pelo
menos 1,0 CPU/tick nos spans alvo.

## Constitution check

§1: cada corte tem antes/depois por span. §2: reduz a Memory. §4: assertions acima.
§6: limites e cadências em config.
