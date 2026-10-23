# 0200 — Torre só repara o crítico com bucket baixo

- **Status:** done (local)
- **Owner:** usuário + agente
- **Created:** 2026-10-23

## Problem

Live 2026-10-23 (`stats.cpu.meter.intents`): com o bucket abaixo de 1000, as 17
torres faziam ~6,5 `repair` por tick, ~1,3 CPU só de intents mais ~0,8 de
lógica. Do total de ~19,7 CPU/tick, ~7,4 são intents (0,2 cada). Reparo
saudável/ótimo não é urgente quando o bucket é que está em risco.

O load de energia dos haulers (`hauler.loadEnergy`, ~1,5 CPU/tick, 0,35 por
chamada) mistura intent, caminhada e a checagem de estoque do craft
(`stockPolicy.consumerAvailable`), sem como separar.

## Desired outcome

- `structures/tower.js`: até a faixa `cpu.towerCriticalOnlyMaxBand` (padrão
  `"low"`, ou seja critical e low) a torre só escolhe alvo do tier crítico,
  inclusive no "dobrar no mais urgente". `null` desliga. Nas faixas normal/full
  nada muda.
- Spans de diagnóstico `hauler.loadEnergy.craftGate` e `hauler.loadEnergy.move`
  para a próxima medição dizer onde está o custo do load.

## Acceptance criteria

1. `"0200: with the bucket low a tower repairs only critical-tier damage; in the full band it repairs the rest too"`
2. Testes de torre existentes (0070/0071/0072/ARK-116) verdes.
3. Live: `intents.tower.repair` cai de ~6,5 para perto de 0–2 por tick com o
   bucket abaixo de 3000.

## Constitution check

- **CPU:** menos intents de repair; a checagem de faixa é uma leitura de
  `cpuTier.level()` por torre que procura reparo.
- **Defesa:** dano crítico continua com as torres em qualquer faixa; combate e
  cura não mudam.
