# 0209 — Plan

Desenho inicial revisado na auditoria Alethe job-11: evidência atual insuficiente; implementar observação antes de reduzir população.

1. `energyWork.resolve` agrega upgrade por role no mesmo loop que já calcula cada ação. Energia inferior0 quando unknown, superior conservador; efeito permanece estimado. `energyLedger.tickUpgradeRoles` oferece view compartilhada somente leitura, sem chamar `events()`.
2. `energyReport` agrega por role em cada bloco e publica médias/qualidade. Conservar os agregados antigos. Delta entre snapshots reais do controller tem intervalo próprio e não vira atribuição individual.
3. Novo `utils/upgraderDemand` registra decisão somente de observação após todas as deduções de `needs`: target legado e de spawn idênticos; motivos para insuficiência de dados, safety, override e capacidade marginal não comprovada. `stats` publica resumo compacto.
4. Config `population.onDemand.upgrader.enabled=true` permite diagnóstico; não criar autoStart nem cap. Futuro piloto usa setting separado, sem reutilizar builder.pilot.
5. Testar resolver real com contribuintes mistos/zero/unknown, agregação/gaps/reset e invariância do target. Check/smoke/build/graphify, revisão Alethe e acompanhamento na ARK-204.

## Fora desta tranche

Não chamar events por creep/tick; não mudar spawn/conversão. Cap, telemetria de execução efetiva/throttle por candidato, allowlist de experimento e recuperação até primeiro efeito ficam em tarefas explícitas subsequentes. Não encerrar ARK-204 apenas por ter relatório.
