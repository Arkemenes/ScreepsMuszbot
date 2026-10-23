# 0190 — Preview do plano conforme o bucket

- **Status:** done (local)
- **Owner:** usuário + agente
- **Created:** 2026-10-23

## Problem

O preview do plano (`plan.visualize`, ~0,29 CPU/tick em 7 salas) era tier 2 da
0162: todo tick em normal/full, desligado abaixo de 3000. O usuário não quer
desligá-lo (`planVisual(false)`), e sim reduzir a frequência quando o bucket
está baixo.

## Desired outcome

Frequência por faixa do `utils/cpuTier`: critical desligado, low 1 tick a cada
3, normal e full todo tick (ajuste do usuário: o custo é baixo e o ganho visual
é grande). Um RoomVisual dura um tick, então com
N > 1 o preview pisca — troca de visual estável por CPU.

## In scope

- `planner.visualizeEveryByBand` `{critical:0, low:3, normal:1, full:1}`
  (0 = desligado; override por chave em `Memory.settings`).
- `architect.previewDue()` na grade `Game.time % N`; sai o tier `planPreview`.
- `planVisual(false)` / `planner.visualizeEnabled` continuam valendo.

## Out of scope

- Mudar o replay em heap/redraw (`planner.visualizeRedrawInterval`).

## Acceptance criteria

1. The smoke test asserts `"0190: the plan preview shows by bucket band"` —
   em 15 ticks: critical 0, low 5, normal 15, full 15.

## Constitution check

- **CPU:** corta ~2/3 do custo em low; zero em critical; normal/full como antes.
- **Memory:** nada novo além do override opcional em `Memory.settings`.
