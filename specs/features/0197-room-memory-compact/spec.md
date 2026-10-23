# 0197 — Memory.rooms mais enxuta

- **Status:** done (local)
- **Owner:** usuário + agente
- **Created:** 2026-10-23

## Problem

Live 2026-10-23 (`cpuAuditRoomFields()`): `Memory.rooms` com 84 KB em 526
salas, serializados todo tick. Os maiores campos são intel de salas que só
vimos de passagem:

- `enemyScanTick`: 11 KB em 458 salas. É só a cadência do scan de estruturas
  hostis (a cada 10 ticks); nenhum outro módulo lê.
- `my`: gravado como `false` em toda sala com controller que não é nossa.
- `controllerLevel`: gravado como `0` em sala neutra.

## Desired outcome

- A cadência do scan fica num `Map` na heap de `rooms/intel.js` (constituição:
  dado derivado vai para a heap). Depois de um reset global cada sala é
  escaneada uma vez a mais, nada além disso.
- Intel grava `my` só quando `true` e `controllerLevel` só quando > 0, mesmo
  padrão da 0146.
- `utils/memoryCleanup.js` apaga `enemyScanTick`, `my: false` e
  `controllerLevel: 0` já gravados (roda uma vez por global).

Auditoria dos leitores: `my` é lido por truthiness em remotes/raiding/looting/
scout/routing/transitSafety, e com `=== true` em `remotes.isMine` e
`architect`. `controllerLevel` é lido com `|| 0` em raiding e com
`=== undefined ? entry.l` em terminalOps/terminalMessenger (que só aceita ≥ 6).
Ausente equivale a `false`/`0` em todos.

## Acceptance criteria

1. `"0197: cleanup drops enemyScanTick, my false and controllerLevel 0, keeps real values"`
2. `"0197: room readers answer the same without my false / controllerLevel 0"`
3. `"0197: intel stores no my false / controllerLevel 0 / enemyScanTick and still scans hostile structures every 10 ticks"`
4. Testes 0146 seguem verdes.
5. Live: `cpuAuditMemory()` mostra `rooms` caindo de ~84 KB para ~66 KB.

## Constitution check

- **CPU:** ~18 KB a menos serializados por tick; a checagem de cadência na
  heap custa o mesmo que antes.
- **Memory:** só remove valores-padrão e dado derivado.
