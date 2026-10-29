# Laboratório local — prova P0 (0215 / ARK-318)

Prova executável com componentes oficiais do standalone. **O bot desta etapa é uma fixture de infraestrutura, não o Muszbot.** O comando `labTravel` move um creep por duas salas adjacentes. Não importa salas oficiais nem executa ainda comandos do Muszbot; essas entregas estão em P1/P2 da spec.

## Instalação isolada no WSL2

Requer Linux/WSL2, Node 22+, npm, Python3, make e g++. No Windows, em PowerShell na raiz:

```powershell
rtk wsl -d Ubuntu-24.04 -- bash /mnt/c/Users/Arkemenes/Documents/code/screeps/world/ScreepsMuszbot/tools/simulation/setup.sh
```

Pacotes nativos ficam em `~/.local/share/screepsmuszbot-lab/runtime`, fora do projeto Windows. `SCREEPS_LAB_RUNTIME` permite outro diretório Linux. `screeps` está fixado em 4.3.0; a instalação gera um package-lock no runtime e o replay informa versões efetivas. Guarde esse lock para reproduzir a instalação; não há garantia de dependências transitivas idênticas sem ele.

## Executar a prova

```powershell
rtk wsl -d Ubuntu-24.04 -- node --no-node-snapshot /mnt/c/Users/Arkemenes/Documents/code/screeps/world/ScreepsMuszbot/tools/simulation/run.cjs --ticks 20
rtk python tools/simulation/render.py tools/simulation/artifacts/replay.json tools/simulation/artifacts/demo.gif
```

O renderer usa Pillow (`python -m pip install Pillow`, se necessário; testado com 12.3.0). Não carrega Node, engine, bot ou banco. Aceita `--fps 5`; nesta etapa exporta GIF. MP4 é uma extensão prevista.

`run.cjs` aceita `--runtime`, `--ticks` (12..500), `--command labTravel` e `--out`. Cria dois mundos frescos, executa exatamente N ticks em cada, verifica travessia e execução única e compara estado físico, intents e Memory. Qualquer falha termina com status não-zero. Logs ficam nos diretórios de execução informados no replay; artefatos visuais e replay são ignorados pelo Git.

São utilizados storage, driver, runtime isolado, runner, processor e fase global oficiais. O backend HTTP/Steam e o launcher não são iniciados: o controlador inicia diretamente os processos necessários ao experimento. Não existe serviço exposto na rede: o storage usa socket Unix isolado. SIGINT/SIGTERM e timeouts encerram somente os processos criados pelo controlador.

O hook aguardado `mainLoopCustomStage` registra frames após commits e incremento do tick. Assim o frame 1001 representa o mundo após executar o script do tick 1000. O comando fixture roda no início do loop do tick 1000; o receipt registra esse tick. A/A elimina apenas `meta`/`$loki` dos registros de storage, nunca `Memory.meta`.

## Validação

```powershell
rtk node tools/simulation/contracts.cjs
rtk node test/smoke.js C:\Users\Arkemenes\Documents\code\screeps\world\ScreepsMuszbot
```

Controle validado: 20 ticks, dois runs independentes, mesmas posições/IDs/hits/fadiga/Memory/intents, travessia E0S0→E1S0 e `commandCount=1`. Cenário sintético, sem hostis, mercado ou dependências de outras salas. Não mede CPU equivalente ao MMO. Não prova determinismo para cenários arbitrários.

Os limites 12 e 500 também passaram na engine. `check-lifecycle.cjs` (executar com Node no WSL) testa SIGTERM e escalada para SIGKILL com processos reais. O renderer tem orçamento de120milhões de pixel-frames: use runs curtos para GIF nesta prova, não o run de500ticks inteiro.

O replay inclui terrenos e frames para reexportar mídia sem manter os diretórios de logs/banco. Nunca rodar `npx grunt` para preparar esta prova: o build padrão copia para o cliente público. A integração do bundle real terá build separado.
