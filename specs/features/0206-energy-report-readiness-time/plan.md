# 0206 — Plan

1. Reproduzir o defeito no smoke com `energyReport` e `readinessContext` reais, sem substituir os produtores por cobertura inventada.
2. Em `energyReport`, guardar o último tick observado de cada bloco e abrir bloco novo ao detectar gap. Preservar um bloco de borda para contar a interseção exata de ticks observados com janelas. Separar cobertura temporal dos agregados de ações, sem interpolar gasto/WORK.
3. Oferecer evidência temporal exata para `readinessContext`: última observação, ticks cobertos e cobertura. Preservar os timestamps de estoque usados no cálculo das taxas. Usar contagem de interseções também nas seis subjanelas.
4. Testar todas as fases, ordem real do main, TTLs, gaps, reset e saldo baixo. Manter sampleTicks=10 e maxAgeTicks=1.
5. Check nos JS tocados, smoke completo, grunt, graphify; atualizar roadmap/arquitetura. Aceite live separado, respeitando orçamento da API.

## Revisão Alethe

Direção aprovada com precisão temporal incorporada: a janela de evidência é `(L-n, L]`, onde L é a última observação bem-sucedida daquela sala. Frescor é `Game.time-L`, avaliado separadamente. Cada bloco representa `[t,last]` contíguo, `n=last-t+1`; o bloco que cruza a borda é retido apenas para a evidência, sem mudar os agregados de ações existentes. As seis subjanelas usam a mesma âncora L; cobertura não inventa taxa quando faltam dois snapshots de estoque. Testar horizonte1500 antes/depois da coleta, cache no mesmo tick, gaps internos/nas bordas e taxa desconhecida.

## Riscos

`sample.n` não representa duração se houve tick ausente: blocos devem ser contíguos. Alterar denominadores de agregados sem numeradores equivalentes distorce duty; por isso a evidência temporal tem view própria e não reescala ações nas bordas. Sem coleta nova, a view não pode usar `Game.time` como se fosse observação.
