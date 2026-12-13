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

## Commit when a feature is done (decisão do usuário, 2026-10-28)

Quando uma funcionalidade termina (definition of done verde e, se o código roda
no jogo, deploy feito), **o lead commita na hora**, sem esperar pedido. Isto é
autorização permanente do usuário para commit neste projeto.

- Uma funcionalidade (ou etapa de uma spec) = um commit; mensagem em inglês, no
  estilo do histórico (`NNNN: o que mudou`), com a linha de co-autoria do harness.
- Faça `git add` só dos arquivos que a funcionalidade tocou. Nunca use
  `git add -A`/`.`: outra sessão pode ter arquivos modificados no mesmo checkout
  (confira `git status`; deixe os dela de fora).
- Inclua spec/tasks/ROADMAP/ARCHITECTURE da própria funcionalidade no mesmo
  commit. Se o `ROADMAP.md` tiver linhas de outra sessão, atualize só a sua linha
  ou comite os outros arquivos e avise.
- Workers continuam sem commit (ver Orquestração); o lead revisa o diff, roda os
  checks e commita.
- Não faça push, tag, release nem PR sem pedido explícito.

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

## Governança e contexto

**Governança.** Leia [a fonte comum de governança](https://github.com/Arkemenes/Config/blob/staging/infra/ai-policy/AGENTS.md) antes de executar, revisar, integrar ou publicar. Consulte a política de modelos e cotas pelo vínculo nessa fonte. Use o projeto ScreepsMuszbot no Paperclip, departamento Pessoal/Stella.

- **Estrutura do código (`graphify`):** quando existir `graphify-out/graph.json` (gerado localmente; `graphify-out/*` é git-ignored), use `graphify query "<pergunta>"` (relações: `graphify path "A" "B"`; conceitos: `graphify explain "X"`) antes de varrer arquivos. Leia `graphify-out/GRAPH_REPORT.md` só para revisão ampla de arquitetura. Após alterar código, rode `graphify update .` (só AST, sem custo de API).
- **Memória e continuidade:** a continuidade entre sessões fica no `ai-memory` v3.5.0 (`http://ai-memory:49374/mcp`, escopo configurado em `.ai-memory.toml`: `workspace = "default"`, `project = "ScreepsMuszbot"`). Decisões e contexto curado ficam no vault Obsidian (`/data/syncthing-memory`: `90-AI/Stella/` para a memória da agente e `30-Projetos/ScreepsMuszbot/` para o projeto), e o estado da tarefa em execução no documento `progresso` do Paperclip. Nunca grave segredos em issues, notas, grafo, memória ou commits.

## Orquestração (Alethe) — sempre

Toda execução neste projeto é orquestrada pela Alethe (decisão do usuário,
2026-10-27): skill `alethe` (`/alethe`) ou as ferramentas MCP `alethe_*`,
conforme o `backend` da policy. Vale para qualquer agente (Claude Code, Codex,
outros).

- O agente principal é o lead: planeja, divide em unidades limitadas,
  delega a workers e integra. Trabalho pequeno ou acoplado fica com o lead,
  mas registrado na orquestração (`note ... --kind lead`).
- Escolha o playbook com `playbook --pick` e diga qual e por quê antes da
  primeira wave; consulte `usage` antes de cada wave.
- Workers não fazem commit, push nem deploy (`npx grunt` copia para o
  cliente e reseta o heap); o lead integra, roda a definition of done e
  revisa cada diff.
- Consultas à API do Screeps (`tools/screeps-api.js`) ficam com o lead, por
  causa do rate limit compartilhado — briefs de workers dizem "sem rede/API".
- Codex com conta ChatGPT rejeita `gpt-5.5` (`model_not_found`): não fixe
  modelo nos workers Codex; use o padrão do `~/.codex/config.toml`.
- Feche cada orquestração com `report` e marque os workers
  (`used`/`partial`/`discarded`).

## Live game data — prefer Prometheus (decisão do usuário, 2026-10-28)

**Always read live data from the Prometheus on the server first**, whenever the
value is exported. It is the same data the Grafana dashboard shows, it keeps
history (no need to poll), and it costs nothing from the Screeps API budget.
Use the Screeps API (below) only for what the exporter does not publish.

- Server: ssh alias `server-do-lagarto-2` (compose project `~/screeps-server`).
  `exporter.py` runs in `screeps-server-screeps-exporter-1` (`:9101/metrics`,
  last snapshot only); Prometheus (`:9090`) scrapes it every 60 s (job
  `screeps`); Grafana (`:3000`) reads Prometheus.
- Instant value:
  `ssh -o BatchMode=yes server-do-lagarto-2 'curl -s "localhost:9090/api/v1/query?query=<promql>"'`
  (e.g. `screeps_cpu_sankey_head`, `screeps_stat_value{path="cpu.bucket"}`).
- History (before/after a deploy, trends):
  `.../api/v1/query_range?query=<promql>&start=<unix>&end=<unix>&step=<s>`.
- Find a metric: `curl -s localhost:9101/metrics | grep <name>` or
  `.../api/v1/label/__name__/values`.
- URL-encode PromQL braces/quotes (`%7B`, `%7D`, `%22`). Read only: never
  change containers, compose files or Grafana from a "read data" task.
- To publish a new `exporter.py` when the user asks, follow
  [`docs/exporter-deploy.md`](docs/exporter-deploy.md).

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
Grafana dashboard (one call every `POLL_INTERVAL`=60s, ~1440/day — the user wants 60 s for Grafana; keep it; read live data from Prometheus first, see above). Every call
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
