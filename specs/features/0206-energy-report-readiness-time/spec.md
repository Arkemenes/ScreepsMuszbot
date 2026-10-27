# 0206 — Evidência temporal de energia compatível com readiness

- **Status:** done (local); aplicação/CPU live pendentes na ARK-203.
- **Issue:** ARK-203 (limite gratuito impede issue separada).
- **Created:** 2026-10-26.

## Problem

`energyReport.sampleTicks=10` agrega observações, mas `report.toTick` aponta para o início do bloco. A readiness exige idade máxima de um tick e cobertura de 95% em cada subjanela. Com os defaults, nenhuma fase satisfaz as duas condições. Dois workers Alethe reproduziram zero aprovações após aquecimento com os módulos reais; `sampleTicks=1` funciona como controle positivo.

## Desired outcome

Evidência continuamente coletada pode aprovar em qualquer fase do bloco, inclusive antes de `observe()` no tick seguinte. Gaps, reset, horizonte insuficiente e recursos insuficientes continuam impedindo admissão. Nenhum gate econômico é relaxado para forçar boosts.

## Acceptance criteria

1. `0206 actual freshness`: timestamp da última observação bem-sucedida separado do timestamp da leitura de estoque; dados parados envelhecem.
2. `0206 block phases`: produtor real com blocos de 10 ticks e readiness real aprovam após aquecimento nas dez fases, antes/depois da coleta, para horizontes 1200/1400/1500.
3. `0206 exact coverage`: contar somente ticks realmente observados na janela, incluindo interseções de blocos nas bordas; nenhum gap é preenchido artificialmente.
4. `0206 gaps and reset`: coleta interrompida, reset e janela curta retornam unknown quando falta cobertura/frescor/horizonte; saldo insuficiente continua blocked.
5. Agregados de ações não são interpolados nas bordas. Taxas continuam usando instantes reais das leituras de estoque. Sem histórico por tick na Memory ou aumento de varreduras.

## Constitution check

Dados adicionais ficam no heap; census/roomCache e guard existentes permanecem. Build, smoke e sintaxe obrigatórios. Aprovação offline não comprova aplicação live de boost.
