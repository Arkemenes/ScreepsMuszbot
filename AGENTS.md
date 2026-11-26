# AGENTS.md

Guidance for AI assistants working in this repo.

## This project is spec-driven

Before any non-trivial change, read:

1. [`specs/constitution.md`](specs/constitution.md) — non-negotiable principles
2. [`specs/ARCHITECTURE.md`](specs/ARCHITECTURE.md) — current system shape
3. [`specs/ROADMAP.md`](specs/ROADMAP.md) — the backlog

The specs use Portuguese prose with English/code technical anchors (file
paths, identifiers, section headers, smoke-assertion strings). Match that
style when writing new specs. Conversation with the user is in Portuguese;
code comments stay English.

For a new feature, follow [`specs/README.md`](specs/README.md):
`spec.md` → review → `plan.md` → `tasks.md` → implement task-by-task.
Create `specs/features/NNNN-name/` (next free number) and a `ROADMAP.md` row.

## Definition of done (every code change)

- `node --check` on every touched file — clean
- `node test/smoke.js "$(pwd)"` — green (add/adjust assertions for the
  change)
- `npx grunt` — builds `dist/main.js`
- `ROADMAP.md` / `ARCHITECTURE.md` updated if status or shape changed

## Hard rules (from the constitution — do not violate)

- One pass over `Game.creeps` per tick → use `utils/census`.
  One `room.find(type)` per tick → use `utils/roomCache`.
- Never put a game object in `Memory` — store `.id`, resolve with
  `Game.getObjectById`.
- Static/derived data (terrain, cost matrices, routes) → heap, not `Memory`.
- Every subsystem call in `main.js` is wrapped by `guard()`.
- Loops / step machines need a stall guard, not `while (true)`.
- Config (enemy list, counts, flags) → `Memory.settings` / a config module,
  not literals.

## Build

`grunt` (`grunt-scripts/mergeFiles.js` + `module-concat`) bundles the `require`
graph from `src/main.js` into `dist/main.js`. `dist/` and `Gruntfile.js` are
git-ignored.

## Offline testing

`test/smoke.js` stubs `Game` / `Memory` / Screeps constants and runs
`main.loop()` across several phases plus unit checks. It is the only test
harness — keep it green and extend it.

## Fluxo de trabalho (Paperclip + Git Flow + graphify + Alethe)

- **Tarefas e gates (Paperclip):** o projeto `ScreepsMuszbot` no Paperclip (identificadores `MUS-*`, departamento Pessoal / Stella) é a fonte de verdade de tarefas e decisões. Toda tarefa de projeto segue dois gates com aprovação do dono: **Gate 1** (especificação/plano aprovado antes de implementar) e **Gate 2** (entrega revisada, testada, conferida de forma independente e enviada ao remoto antes de qualquer merge). Em dúvida, pare e pergunte; nunca assuma decisões do dono.
- **Git Flow:** duas branches permanentes, `main` (produção/deploy) e `staging` (integração). Toda feature ou correção usa branch própria `feature/<tarefa>-<slug>` ou `fix/<tarefa>-<slug>` (ex.: `feature/MUS-287-arrumacao-repo`) a partir de `staging`, com commits em português citando o identificador `MUS-*`. Nunca commitar direto em `main` nem em `staging`, nem fazer force-push. O merge em `staging` só ocorre após aprovação no Gate 2; publicação em `main` exige cartão `PUBLICAR Arkemenes/ScreepsMuszbot <commit>` aprovado no Gate 2 (e segue `staging` → `main`, um branch por push).
- **Orquestração e revisão (Alethe):** delegue unidades independentes e revisões a workers descartáveis via skill `alethe` (`python3 ~/.agents/skills/alethe/scripts/orchestrate.py`); trabalho pequeno, acoplado ou ambíguo fica com o agente principal. Todo código e entrega passa por revisão e conferência independente por modelo de **família diferente** da de quem escreveu (contra evidências em estado limpo da branch antes do Gate 2).
- **Estrutura do código (`graphify`):** quando existir `graphify-out/graph.json` (gerado localmente; `graphify-out/*` é git-ignored), use `graphify query "<pergunta>"` (relações: `graphify path "A" "B"`; conceitos: `graphify explain "X"`) antes de varrer arquivos. Leia `graphify-out/GRAPH_REPORT.md` só para revisão ampla de arquitetura. Após alterar código, rode `graphify update .` (só AST, sem custo de API).
- **Memória e continuidade:** a continuidade entre sessões fica no `ai-memory` v3.5.0 (`http://ai-memory:49374/mcp`, escopo configurado em `.ai-memory.toml`: `workspace = "default"`, `project = "ScreepsMuszbot"`). Decisões e contexto curado ficam no vault Obsidian (`/data/syncthing-memory`: `90-AI/Stella/` para a memória da agente e `30-Projetos/ScreepsMuszbot/` para o projeto), e o estado da tarefa em execução no documento `progresso` do Paperclip. Nunca grave segredos em issues, notas, grafo, memória ou commits.

## Live game data (Screeps API)

The Screeps token is **read-only** (query only). `tools/screeps-api.js` is a
GET-only client that reads `SCREEPS_TOKEN`, `SCREEPS_HOST`, and `SCREEPS_SHARD`
from the Paperclip project environment or `.env` (template in `.env.example`;
`.env` is git-ignored). Never print, log or commit the token.

**When to query:** whenever live evidence matters — measuring CPU before and
after a change, checking the bucket, confirming a deploy behaves as expected,
or when offline tests and the live game disagree. Prefer live data over
guessing.

**Query sparingly.** `/api/user/memory` is rate-limited (~1440 calls/day per
token) and the same budget is consumed by `exporter.py`, which feeds the
Grafana dashboard (one call every `POLL_INTERVAL`=120s, ~720/day). Every call
an agent makes is taken from the dashboard's budget, and an HTTP 429 blocks
both for hours. Rules of thumb:

- One query per question; reuse the output instead of re-fetching.
- Never poll in a loop. After a deploy, wait at least one meter window
  (`stats.cpuWindowTicks`, 60 ticks ≈ 3–4 min) before measuring again.
- Fetch the narrowest path you need (`stats.cpu`, not all of `Memory`).
- On HTTP 429, stop and tell the user; do not retry.

Commands:

- `node tools/screeps-api.js cpu [n]` — bucket, limit, CPU meter window
  (modules / roles / structures / spans) and bucket balance from
  `Memory.stats.cpu`. Use it first for any CPU question.
- `node tools/screeps-api.js memory <path>` — e.g. `stats`, `settings`,
  `rooms.W1N1` (`gz:` payloads are decoded).
- `node tools/screeps-api.js segment <id>` — one RawMemory segment.
- `node tools/screeps-api.js get <endpoint> [k=v ...]` — any GET endpoint,
  e.g. `get /api/user/overview interval=8`.
