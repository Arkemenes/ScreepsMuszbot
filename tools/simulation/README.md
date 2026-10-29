# Laboratório local de simulação (0215 / ARK-318)

Motor de simulação standalone baseado na engine oficial do Screeps (`screeps 4.3.0`, `@screeps/engine 4.3.0`, `@screeps/driver 5.3.0`) executando em WSL2 com controlador e renderizador.

Permite:
1. **Simular salas sintéticas ou oficiais:** importar salas do servidor oficial (como `W7N49`) com terreno real, todos os objetos, usuário dono e Memory.
2. **Executar comandos de console:** simular comandos de console via mecanismo nativo `users.console` da engine Screeps, com execução pós-loop, preservando retorno, logs e erros no replay e CLI.
3. **Mudar de bot:** rodar fixtures de teste (`console-bot.js`, `fixture.js`) ou o bundle real isolado do Muszbot (gerado via `build.cjs` sem copiar para o cliente do jogo).
4. **Gerar Replays e GIFs/Vídeos:** exportação autossuficiente em JSON e renderização independente em GIF/mídia das salas sincronizadas.

## Instalação no WSL2

Requer Linux/WSL2, Node 22+, npm, Python3, make e g++. No Windows, em PowerShell na raiz:

```powershell
wsl -d Ubuntu-24.04 -- bash tools/simulation/setup.sh
```

Pacotes nativos ficam em `~/.local/share/screepsmuszbot-lab/runtime`, fora do projeto Windows.

## Uso rápido via PowerShell

O script `simulate.cjs` coordena captura, build do bundle (quando solicitado), execução na engine oficial via WSL2 e renderização automática do GIF:

### 1. Simular uma sala oficial com comando de console
```powershell
node tools/simulation/simulate.cjs --rooms W7N49 --console "Game.rooms.W7N49.controller.level" --ticks 5 --gif tools/simulation/artifacts/w7n49.gif
```

### 2. Simular spawn de creep ou ação no jogo
```powershell
node tools/simulation/simulate.cjs --rooms W7N49 --console "Game.spawns.Spawn1.spawnCreep([WORK, CARRY, MOVE], 'TestCreep')" --ticks 5
```

### 3. Simular rodando o Muszbot real
```powershell
node tools/simulation/simulate.cjs --rooms W7N49 --bot muszbot --ticks 5
```

### 4. Prova técnica sintética P0 (A/A determinismo com duas salas)
```powershell
wsl -d Ubuntu-24.04 -- node --no-node-snapshot tools/simulation/run.cjs --ticks 20 --command labTravel
python tools/simulation/render.py tools/simulation/artifacts/replay.json tools/simulation/artifacts/demo.gif
```

## Opções do `simulate.cjs` / `run.cjs`

- `--rooms <lista>`: lista de 1 a 4 salas separadas por vírgula (ex: `W7N49` ou `W7N49,W8N49`). Se não existir cenário salvo, captura automaticamente da API oficial.
- `--scenario <path>`: caminho para arquivo de cenário JSON já capturado.
- `--console "<expr>"`: expressão JavaScript a ser executada no console da engine Screeps.
- `--console-tick <offset>`: tick de execução do console (0-based, default 0).
- `--console-file <path>`: arquivo JSON com lista de comandos `[{ tick, expression }]`.
- `--bot <tipo>`: `console` (console fixture), `muszbot` (bundle real compilado), `fixture` (fixture P0).
- `--ticks <N>`: número de ticks para simular (1..500).
- `--gif <path>`: caminho do GIF gerado (default `tools/simulation/artifacts/simulation.gif`).
- `--aa` ou `--compare`: roda duas execuções frescas e compara igualdade canônica de estado.

## Validação

```powershell
node tools/simulation/contracts.cjs
node test/smoke.js C:\Users\Arkemenes\Documents\code\screeps\world\ScreepsMuszbot
```
