# 0207 — Plan

Desenho revisado pelo worker Alethe job-04: separar autorização de novos intents de reconciliação de intents já aceitos.

1. `boostLogistics.applicationAuthorization(room,lab,creep,record)` valida apenas fatos baratos. Não usar `freeLab`, pois o próprio lab já está reservado; não recomputar worth/readiness/relatórios nesta correção.
2. `boostExecutor.claim()` valida reserva própria preparada antes de movimento/capture/boostCreep; negar inicia encerramento com motivo e devolve o tick ao builder.
3. `boostExecutor.tick()` confirma antes do gate enabled/sala, preservando fast path sem registro. Missing owner/lab também libera compromisso.
4. `boostLogistics.cancel/tickRoom` conservam recibo/estado de aplicação até confirmação. Manual takeover ocorre somente depois, com pin preservado. Transporte pending é campo distinto do recibo de boost.
5. Estender fixtures existentes com regressões off/sala, prazo/reset/pin sem manutenção, cancel/takeover de applying e missing owner. Check/smoke/grunt/graphify; preservar checkout existente.
