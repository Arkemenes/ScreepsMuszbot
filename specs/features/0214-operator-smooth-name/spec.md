# 0214 — Operador: nome "Smooth Operator" e renomeação do PowerCreep live

- **Status:** done.
- **Issue:** ARK-203 (limite de issues).
- **Created:** 2026-10-27.

## Problem

O operador nasce como `operator-<tick base36>` (`src/powerCreeps/operator.js`), um nome sem
identidade legível e que não diz nada sobre o papel do creep. O usuário quer nomes crescentes por
operador, e o PowerCreep já vivo (`operator-1dwxp0`, W7N49) precisa adotar o novo padrão sem
perder `Memory.powerCreeps` nem `managed`.

## Acceptance criteria

1. `0214 smooth name`: o primeiro operador é `Smooth Operator`; cada operador extra acrescenta um
   "o" a "Smooth" (`Smoooth Operator`, `Smoooooth Operator`, ...). O nome escolhido está livre em
   `Game.powerCreeps` e em `Memory.powerCreeps`.
2. `0214 no adoption`: a criação continua restrita ao gate de 48h e a um GPL livre; nada adota
   operador criado fora do bot.
3. `0214 live rename`: o PowerCreep live `operator-1dwxp0` vira `Smooth Operator` com a chave de
   `Memory.powerCreeps` migrada e `managed` preservado. `PowerCreep.rename` retorna `ERR_BUSY`
   enquanto o creep está spawnado, então o console pausa `managed`, chama `suicide()` (volta a
   não-spawnado, sem perder nível/poderes) e renomeia no tick seguinte.

## Scope

Só o nome e a migração one-off. Gate de 48h, plano de poderes, contabilidade de GPL, lifecycle e
segurança permanecem sob 0150/0208/0210. O rename live é um comando de console do usuário (a API é
read-only); nenhum código do bot chama `rename()` automaticamente.
