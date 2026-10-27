# 0207 — Autorização e confirmação de boost no ponto da aplicação

- **Status:** done (local); revisão Alethe aprovada, aplicação live na ARK-203.
- **Issue:** ARK-203; limite do workspace impede issue separada.
- **Created:** 2026-10-26.

## Problem

O executor retorna por configuração antes de confirmar aplicações já enviadas. Manutenção de logística pode transferir um lab manualmente antes de conciliar seu recibo; em CPU critical também pode ser pulada enquanto `claim()` aplica uma reserva vencida. Investigação e reproduções Alethe identificaram esses caminhos.

## Acceptance criteria

1. `0207 confirm while disabled`: off/mudança de sala não impede confirmação de intent anterior nem mantém compromisso de readiness preso; nenhum intent novo.
2. `0207 authorize prepared claim`: antes de mover/aplicar, validar registro canônico/owner/sessão/prazo/pin/habilitação e lab próprio ativo/compatível, sem depender de manutenção prévia.
3. `0207 preserve pending receipt`: cancelamento/takeover não descarta recibo de boost submetido; confirmar primeiro, preservar pin manual e encerrar sem reaplicar.
4. `0207 missing owner`: owner/lab ausente encerra como incerto e libera compromisso; passagem seguinte idempotente.
5. Caminho sem reserva preparada continua barato; nenhuma avaliação econômica nova por creep/tick, nenhuma varredura global adicional, nenhum histórico novo.
