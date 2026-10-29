# 0215 — Laboratório local de simulação
- **Status:** in-progress (P0, P1, salas oficiais e console concluídos; ARK-318)
- **Owner:** lead / ARK-318
- **Created:** 2026-10-28

## Problem
O smoke usa mocks e não resolve a física oficial. O build atual publica no cliente local. Não existe fluxo isolado de cenários, comandos, multi-sala, replay e mídia.

## Desired outcome
Solicitar uma simulação local de um comando do bot em um conjunto de salas, guardar os resultados e obter replay/GIF/vídeo com origem dos dados e hipóteses explícitas.

## In scope
Entrega incremental em uma única issue. P0 valida standalone oficial em WSL2, duas salas sintéticas adjacentes, comando no runtime, avanço limitado, travessia, reset/repetição, replay e um clipe. P1 integra bundle real e comandos do Muszbot, cenários versionados, A/B e interface local mínima (timeline/objetos/exportação). P2 importa dados oficiais com relatório de cobertura e visibilidade. Os contratos multi-sala e mídia existem desde P0.

## Out of scope
Publicação no shard público; inferir comportamento privado de adversários; equivalência de CPU ao MMO; multi-shard; editor completo, polimento avançado de interface e busca massiva no primeiro estágio.

## Acceptance criteria
1. P0 usa pacotes oficiais standalone com versões registradas, não uma física mock. Registra se script piloto é fixture ou bundle real.
2. Uma execução controlada avança exatamente N ticks completos, com timeout e limpeza dos processos próprios; atravessa duas salas preservando identidade.
3. Reset de cenário usa novo runtime e estado inicial. Duas execuções de controle do mesmo cenário/bot devem produzir estados canônicos iguais. Ordenar IDs/chaves e ignorar somente medidas voláteis declaradas (timestamps de parede, duração de CPU, paths temporários). Posições, hits, energia, identidade, ticks, intents e Memory relevante nunca são ignorados. Divergência relevante falha o gate de repetição e bloqueia conclusões causais de A/B.
4. Replay salvo inclui metadados, terreno estático, salas, tick, objetos, logs/erros e configuração/resultado de comando. Um processo novo gera mídia das duas salas após encerrar engine/controlador, sem bot ou banco original. O artefato é autossuficiente para visualizar o intervalo registrado.
5. Clipe GIF ou MP4 demonstra as duas salas sincronizadas e identifica tick/sala.
6. P0 executa comando fixture observável exatamente uma vez no tick/fase declarados, comprovando efeito no estado e rejeitando comando inválido. P1 carrega bundle independente de src/main.js sem invocar cópia pública do grunt e faz o mesmo para comando real do Muszbot. Comando inclui nome, argumentos, tick e fase; registra retorno/erro.
7. P1 A/B usa cópias isoladas do cenário e relata primeira divergência relevante.
8. P2 captura identifica shard, tick por fonte/campo e dados observados/antigos/ausentes/assumidos. Nunca assume sala desconhecida vazia. Memory/Prometheus não substituem estado físico.
9. Nenhum segredo entra em cenário, replay, mídia ou logs; não enviar comandos ao servidor público.
10. Testes offline de contratos e smoke existente verdes; scripts checados; build de verificação não copia ao cliente.

## Constitution check

### Salas oficiais e console — tranche solicitada em 28/10

11. Lista de nomes captura estado real das salas oficiais, com terreno/objetos/IDs e proveniência temporal. Sala indisponível reprova, nunca vira vazia. Cenário salvo pode ser reusado sem rede.
12. Expressões de console repetíveis ou arquivo `{tick,expression}` são inseridas uma vez em `users.console` antes do tick escolhido. A engine executa após loop, e retorno/erro/logs ficam no replay e CLI. Nunca avaliar código de console no host.
13. Bundle real tem build separado, sem cópia pública. Usuário dono preservado; inimigos e salas fora do recorte têm hipóteses explícitas. Fixture permanece opção identificada para testes de infraestrutura.
14. Captura usa somente GET com limites e timeout;429 encerra sem retry. Não persistir credenciais. Registrar ticks por fonte, cold start, redações e serviços ausentes. Não consumir Memory em polling.
15. Validar nomes inválidos/duplicados, uma e várias salas, console com alteração de Memory, retorno e erro, e um caso real capturado. Prova P0 e smoke continuam verdes.

Ferramentas fora do bundle de runtime; nenhuma CPU/Memory em produção adicionada. IDs/referências preservados; estado derivado em heap; loops e processos limitados. Smoke permanece regressão obrigatória; simulação é evidência adicional.

## Decisions
Autonomia do usuário em 28/10 autoriza decisões rotineiras e revisão técnica independente para avançar. A base escolhida é standalone + controlador, WSL2 validado com Node22.23.4/npm10.9.9/g++/make. Não declarar etapas posteriores concluídas pela prova P0. Quando instalação ou API limitar cobertura, registrar pendência real em ARK-318.

Revisão independente da spec em 28/10 identificou lacunas em exactly-once, replay autossuficiente, repetição e limite da interface. Critérios acima incorporam os quatro achados; revisão de implementação deve comprová-los.
