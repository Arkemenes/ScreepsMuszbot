import math
import os, time, json, base64, gzip, requests
from prometheus_client import start_http_server, Gauge

SCREEPS_HOST = os.environ.get("SCREEPS_HOST", "screeps.com")
SCREEPS_SHARD = os.environ.get("SCREEPS_SHARD", "shard3")
TOKEN = os.environ["SCREEPS_TOKEN"]
POLL_INTERVAL = int(os.environ.get("POLL_INTERVAL", "120"))
STATS_SEGMENT = int(os.environ.get("STATS_SEGMENT", "99"))
BASE_URL = f"https://{SCREEPS_HOST}"

# --- Métricas já em uso, com dados reais ---
gcl_level = Gauge('screeps_gcl_level', 'Nível de GCL')
gcl_progress = Gauge('screeps_gcl_progress', 'Progresso do GCL')
gcl_progress_total = Gauge('screeps_gcl_progress_total', 'Progresso total necessário do GCL')
cpu_used = Gauge('screeps_cpu_used', 'CPU usado no último tick')
cpu_limit = Gauge('screeps_cpu_limit', 'Limite de CPU')
cpu_bucket = Gauge('screeps_cpu_bucket', 'Bucket de CPU')
game_time = Gauge('screeps_game_time', 'Tick atual do jogo')
room_energy = Gauge('screeps_room_energy_available', 'Energia disponível na sala', ['room'])
room_energy_capacity = Gauge('screeps_room_energy_capacity', 'Capacidade de energia da sala', ['room'])
room_storage_energy = Gauge('screeps_room_storage_energy', 'Energia no storage', ['room'])
room_terminal_energy = Gauge('screeps_room_terminal_energy', 'Energia no terminal', ['room'])
room_controller_level = Gauge('screeps_room_controller_level', 'Nível do controller', ['room'])
room_controller_progress = Gauge('screeps_room_controller_progress', 'Progresso do controller', ['room'])
room_controller_progress_total = Gauge('screeps_room_controller_progress_total', 'Progresso total do controller', ['room'])

# --- Métricas "avançadas" (já implementadas no stats.js) ---
memory_used_bytes = Gauge('screeps_memory_used_bytes', 'Bytes de memória usados')
heap_used_bytes = Gauge('screeps_heap_used_bytes', 'Heap usado (bytes)')
heap_total_bytes = Gauge('screeps_heap_total_bytes', 'Heap total alocado (bytes)')
heap_limit_bytes = Gauge('screeps_heap_limit_bytes', 'Limite de heap (bytes)')
last_global_reset_tick = Gauge('screeps_last_global_reset_tick', 'Tick do último global reset')
last_memory_reset_tick = Gauge('screeps_last_memory_reset_tick', 'Tick do último memory reset')
room_total_energy_assets = Gauge('screeps_room_total_energy_assets', 'Energia total (storage+terminal)', ['room'])
room_hatchery_uptime = Gauge('screeps_room_hatchery_uptime', 'Uptime do spawn (0-1)', ['room'])
room_avg_barrier_hits = Gauge('screeps_room_avg_barrier_hits', 'Média de hits em ramparts/walls', ['room'])
room_defcon = Gauge('screeps_room_defcon', 'Nível de DEFCON da sala', ['room'])
room_mineral = Gauge('screeps_room_mineral', 'Assets de minerais base', ['room', 'mineral'])
room_compound_t3 = Gauge('screeps_room_compound_t3', 'Assets de compostos T3', ['room', 'compound'])
room_energy_spent = Gauge('screeps_room_energy_spent', 'Energia gasta por categoria', ['room', 'category'])
market_credits = Gauge('screeps_market_credits', 'Créditos no mercado')
resource_amount = Gauge('screeps_resource_amount', 'Inventário físico total por recurso', ['resource'])
resource_sell_value = Gauge('screeps_resource_sell_value', 'Sell Value por recurso (market.fairPrice.sellPrice)', ['resource'])
assets_unpriced_resources = Gauge('screeps_assets_unpriced_resources', 'Tipos de recurso em estoque sem Sell Value')
market_bought_amount = Gauge('screeps_market_bought_amount', 'Quantidade comprada', ['resource'])
market_sold_amount = Gauge('screeps_market_sold_amount', 'Quantidade vendida', ['resource'])
market_bought_credits = Gauge('screeps_market_bought_credits', 'Créditos gastos', ['resource'])
market_sold_credits = Gauge('screeps_market_sold_credits', 'Créditos recebidos', ['resource'])
terminal_transfer_energy = Gauge('screeps_terminal_transfer_energy', 'Transferência de energia entre salas', ['from_room', 'to_room', 'resource'])
collection_game_time = Gauge('screeps_collection_game_time', 'Game.time do snapshot recente coletado')
collection_interval_ticks = Gauge('screeps_collection_interval_ticks', 'Ticks entre coletas válidas distintas')
collection_gap_ticks = Gauge('screeps_collection_gap_ticks', 'Ticks não cobertos pela janela recente entre as duas últimas coletas')
collection_window_ticks = Gauge('screeps_collection_window_ticks', 'Tamanho da janela recente em ticks')
collection_window_covered = Gauge('screeps_collection_window_covered', '1 se o intervalo observado cabe na janela; 0 se desconhecido ou incompleto')
collection_repeated = Gauge('screeps_collection_repeated', '1 se a coleta repetiu o mesmo Game.time')

# --- CPU Sankey (ROADMAP 0213A): Memory.stats.cpu.sankey ---
cpu_path = Gauge('screeps_cpu_path', 'Caminho do Sankey de CPU (CPU/tick, média da janela)', ['group', 'kind', 'leaf'])
cpu_role_path = Gauge('screeps_cpu_role_path', 'Caminho do Sankey de CPU por role (CPU/tick, média da janela)', ['role', 'kind', 'leaf'])
cpu_room_path = Gauge('screeps_cpu_room_path', 'Caminho do Sankey de CPU por sala (CPU/tick, média da janela)', ['room', 'group', 'leaf'])
cpu_sankey_group = Gauge('screeps_cpu_sankey_group', 'CPU/tick por grupo do Sankey', ['group'])
cpu_sankey_creeps = Gauge('screeps_cpu_sankey_creeps', 'População média por grupo do Sankey', ['group'])
cpu_sankey_cpu_per_creep = Gauge('screeps_cpu_sankey_cpu_per_creep', 'CPU/tick por creep em cada grupo com população', ['group'])
cpu_sankey_head = Gauge('screeps_cpu_sankey_head', 'Cabeçalho do Sankey de CPU (spent/limit/over/bucket/memEst/ticks)', ['field'])

# --- Energy Sankey (ROADMAP 0213B): Memory.stats.economy ---
energy_path = Gauge('screeps_energy_path', 'Caminho do Sankey de energia (energia/tick, média da janela)', ['source', 'room', 'sink'])
energy_head = Gauge('screeps_energy_head', 'Cabeçalho da economia de energia (in/reserve/ctrl/ctrlShare/unaccounted/ticks/coverage)', ['field'])
energy_transfer = Gauge('screeps_energy_transfer', 'Transferências de terminal entre salas próprias (energia/tick)', ['from_room', 'to_room', 'phase'])
energy_room = Gauge('screeps_energy_room', 'Metadados da sala de economia (hub, rcl)', ['room', 'hub', 'rcl'])

# --- Activity ROI (ROADMAP 0213C): Memory.stats.activities ---
activity_cost = Gauge('screeps_activity_cost', 'Custo da atividade em créditos-equivalente', ['slot', 'kind', 'room', 'scope'])
activity_value = Gauge('screeps_activity_value', 'Valor entregue pela atividade em créditos-equivalente', ['slot', 'kind', 'room', 'scope'])
activity_roi = Gauge('screeps_activity_roi', 'ROI da atividade ((valor - custo) / custo)', ['slot', 'kind', 'room', 'scope'])
activity_cpu = Gauge('screeps_activity_cpu', 'CPU bruto consumido pela atividade', ['slot', 'kind', 'room', 'scope'])
activity_info = Gauge('screeps_activity_info', 'Informações da atividade por slot', ['slot', 'id', 'status', 'home', 'unpriced'])
activity_unpriced = Gauge('screeps_activity_unpriced', 'Contagem de recursos sem preço na valoração da atividade', ['slot', 'scope'])

# Fallback for new Memory.stats fields. Named metrics above remain the stable
# dashboard contract; these families make new scalar fields observable without
# requiring a Python edit for every addition to stats.js.
generic_stat_value = Gauge(
    'screeps_stat_value',
    'Numeric scalar discovered in Memory.stats',
    ['path', 'room', 'mineral', 'compound', 'category', 'direction', 'span', 'role', 'state'],
)
generic_stat_info = Gauge(
    'screeps_stat_info',
    'Text scalar discovered in Memory.stats',
    ['path', 'room', 'mineral', 'compound', 'category', 'direction', 'span', 'role', 'state', 'value'],
)


def decode_data(data):
    if not data:
        return None
    if isinstance(data, str) and data.startswith("gz:"):
        compressed = base64.b64decode(data[3:])
        decompressed = gzip.decompress(compressed)
        return json.loads(decompressed)
    if isinstance(data, str):
        return json.loads(data)
    return data


RATE_LIMITED = object()


def fetch_stats():
    # ROADMAP 0223: the bot publishes stats to a segment; Memory is only the fallback
    # for a bot version that has not written the segment yet.
    stats = fetch_stats_from("/api/user/memory-segment", {"segment": STATS_SEGMENT, "shard": SCREEPS_SHARD})
    if stats is RATE_LIMITED:
        return None
    if isinstance(stats, dict) and stats:
        return stats
    stats = fetch_stats_from("/api/user/memory", {"path": "stats", "shard": SCREEPS_SHARD})
    return None if stats is RATE_LIMITED else stats


def fetch_stats_from(endpoint, params):
    try:
        r = requests.get(
            f"{BASE_URL}{endpoint}",
            headers={"X-Token": TOKEN},
            params=params,
            timeout=10
        )
    except requests.exceptions.RequestException as e:
        print(f"Erro de rede ao buscar stats: {e}")
        return None

    if r.status_code == 429:
        retry_after = int(r.headers.get("Retry-After", POLL_INTERVAL))
        print(f"Rate limit esgotado (429). Aguardando {retry_after}s (~{retry_after/3600:.1f}h).")
        time.sleep(retry_after)
        return RATE_LIMITED

    if not r.ok:
        print(f"Erro HTTP {r.status_code} ao buscar stats: {r.text[:200]}")
        return None

    try:
        return decode_data(r.json().get("data"))
    except (ValueError, OSError) as e:
        print(f"Resposta invalida de {endpoint}: {e}")
        return None


CPU_METER_GROUPS = ("modules", "roles", "structures", "creepRooms", "spans", "fns", "intents")


def _generic_stats(value, path=(), labels=None):
    """Yield scalar stats while turning known dynamic maps into labels."""
    labels = dict(labels or {})

    if isinstance(value, dict):
        for key, child in value.items():
            if path == ("cpu",) and key == "sankey":
                # published through the dedicated screeps_cpu_path / screeps_cpu_sankey_* gauges
                continue
            if path == () and key == "economy":
                # published through the dedicated screeps_energy_path / screeps_energy_* gauges
                continue
            if path == () and key == "activities":
                # published through the dedicated screeps_activity_* gauges
                continue
            child_labels = dict(labels)
            if path == ("rooms",) and "room" not in labels:
                child_labels["room"] = str(key)
                child_path = path
            elif path and path[-1] == "minerals" and "mineral" not in labels:
                child_labels["mineral"] = str(key)
                child_path = path
            elif path and path[-1] == "compoundsT3" and "compound" not in labels:
                child_labels["compound"] = str(key)
                child_path = path
            elif path and path[-1] == "energySpent" and "category" not in labels:
                child_labels["category"] = str(key)
                child_path = path
            elif path[-2:] == ("energyReport", "utilization") and "role" not in labels:
                # energyReport (ROADMAP 0154-B): WORK utilization per creep role
                child_labels["role"] = str(key)
                child_path = path
            elif path[-2:] == ("labReport", "top") and "state" not in labels:
                # labReport (ROADMAP 0155): share of lab-ticks per wait/busy state
                child_labels["state"] = str(key)
                child_path = path
            elif (
                path and path[-1] == "transactions" and
                key in ("bought", "sold") and "direction" not in labels
            ):
                child_labels["direction"] = str(key)
                child_path = path
            elif (
                len(path) == 3 and path[:2] == ("cpu", "meter") and
                path[2] in CPU_METER_GROUPS and "span" not in labels
            ):
                # cpuMeter (ROADMAP 0113): module / role / structure type / span /
                # function name becomes the `span` label, the field (avg, max, calls,
                # self, total) stays in the path
                child_labels["span"] = str(key)
                child_path = path
            else:
                child_path = path + (str(key),)
            yield from _generic_stats(child, child_path, child_labels)
        return

    if isinstance(value, list):
        for index, child in enumerate(value):
            yield from _generic_stats(child, path + (str(index),), labels)
        return

    if isinstance(value, bool) or value is None:
        return

    if isinstance(value, (int, float)) and math.isfinite(value):
        yield "value", ".".join(path), labels, value
    elif isinstance(value, str) and value:
        yield "info", ".".join(path), labels, value[:120]


def update_generic_metrics(stats):
    """Export scalar fields not covered by the named dashboard metrics."""
    generic_stat_value.clear()
    generic_stat_info.clear()
    for kind, path, labels, value in _generic_stats(stats):
        metric_labels = {
            "path": path,
            "room": labels.get("room", ""),
            "mineral": labels.get("mineral", ""),
            "compound": labels.get("compound", ""),
            "category": labels.get("category", ""),
            "direction": labels.get("direction", ""),
            "span": labels.get("span", ""),
            "role": labels.get("role", ""),
            "state": labels.get("state", ""),
        }
        if kind == "value":
            generic_stat_value.labels(**metric_labels).set(value)
        else:
            generic_stat_info.labels(value=value, **metric_labels).set(1)


def update_asset_metrics(stats):
    """Publish the same resource key for stock and Sell Value; never reuse old quotes."""
    resource_amount.clear()
    resource_sell_value.clear()
    prices = stats.get("market", {}).get("fairPrice", {})
    unpriced = 0
    for resource, amount in stats.get("assets", {}).get("resources", {}).items():
        if isinstance(amount, bool) or not isinstance(amount, (int, float)) or not math.isfinite(amount) or amount <= 0:
            continue
        resource_amount.labels(resource=resource).set(amount)
        price = prices.get(resource, {}).get("sellPrice")
        if isinstance(price, bool) or not isinstance(price, (int, float)) or not math.isfinite(price) or price < 0:
            unpriced += 1
            continue
        resource_sell_value.labels(resource=resource).set(price)
    assets_unpriced_resources.set(unpriced)


_previous_terminal_routes = set()
_previous_sparse = {}
_previous_collection_tick = None


def _publish_sparse(name, gauge, current):
    previous = _previous_sparse.get(name, set())
    gauge.clear()
    for labels in previous | current.keys():
        gauge.labels(**dict(labels)).set(current.get(labels, 0))
    _previous_sparse[name] = set(current)


def update_sparse_metrics(stats):
    """Replace window/stock gauges; a missing series closes at zero once."""
    finite = lambda n: not isinstance(n, bool) and isinstance(n, (int, float)) and math.isfinite(n) and n >= 0
    for field, label, gauge in (("minerals", "mineral", room_mineral), ("compoundsT3", "compound", room_compound_t3)):
        current = {}
        for room, values in stats.get("rooms", {}).items():
            for resource, amount in values.get(field, {}).items():
                if finite(amount):
                    current[(("room", room), (label, resource))] = amount
        _publish_sparse(field, gauge, current)
    tx = stats.get("market", {}).get("transactions", {})
    for side, amount_gauge, credit_gauge in (("bought", market_bought_amount, market_bought_credits),
                                            ("sold", market_sold_amount, market_sold_credits)):
        for field, gauge in (("amount", amount_gauge), ("credits", credit_gauge)):
            current = {(("resource", r),): entry.get(field, 0) for r, entry in tx.get(side, {}).items()
                       if finite(entry.get(field, 0))}
            _publish_sparse(side + "." + field, gauge, current)


def update_collection_coverage(stats):
    """Coverage of recent Gauges in game ticks; never accumulate snapshots."""
    global _previous_collection_tick
    telemetry = stats.get("telemetry", {})
    tick, window = telemetry.get("tick"), telemetry.get("windowTicks")
    valid = lambda n: not isinstance(n, bool) and isinstance(n, (int, float)) and math.isfinite(n)
    if not valid(tick) or not valid(window) or window <= 0:
        collection_window_covered.set(0)
        collection_repeated.set(0)
        collection_interval_ticks.set(0)
        collection_gap_ticks.set(0)
        collection_window_ticks.set(0)
        _previous_collection_tick = None
        return
    delta = tick - _previous_collection_tick if _previous_collection_tick is not None else None
    collection_game_time.set(tick)
    collection_window_ticks.set(window)
    collection_repeated.set(int(delta == 0))
    if delta == 0:
        return
    collection_interval_ticks.set(max(0, delta) if delta is not None else 0)
    collection_gap_ticks.set(max(0, delta - window) if delta is not None else 0)
    collection_window_covered.set(int(delta is not None and 0 <= delta <= window))
    _previous_collection_tick = tick


def _finite_cpu(n):
    """Return n as a float when it is a finite, non-negative number; otherwise None."""
    if isinstance(n, bool) or not isinstance(n, (int, float)) or not math.isfinite(n) or n < 0:
        return None
    return float(n)


def _finite_num(n):
    """Return n as a float when it is a finite number (can be negative, e.g. ROI); otherwise None."""
    if isinstance(n, bool) or not isinstance(n, (int, float)) or not math.isfinite(n):
        return None
    return float(n)


def _unique_node(name, taken, suffix):
    """Sankey node names must be unique across columns: suffix a leaf that collides."""
    candidate = name
    if candidate in taken:
        candidate = f"{name} ({suffix})"
    index = 2
    while candidate in taken:
        candidate = f"{name} ({suffix} {index})"
        index += 1
    return candidate


def _sankey_leaves(entries, taken, other_label, suffix, label_of):
    """Turn [[...,cpu]] entries into {leaf name: cpu}; every leaf name is unique and marked in taken."""
    leaves = {}
    for entry in entries if isinstance(entries, list) else []:
        if not isinstance(entry, (list, tuple)) or len(entry) < 2:
            continue
        cpu = _finite_cpu(entry[-1])
        if cpu is None or cpu <= 0:
            continue
        name = other_label if entry[0] == "other" else label_of(entry)
        if not name:
            continue
        if name not in leaves:
            name = _unique_node(name, taken, suffix)
            taken.add(name)
        leaves[name] = leaves.get(name, 0.0) + cpu
    return leaves


def update_cpu_sankey(stats):
    """Publish Memory.stats.cpu.sankey (closed window, per-tick averages) as Sankey paths.

    Paths: screeps_cpu_path{group, kind, leaf} = CPU/tick
      group: group name (creeps, operations, managers, memory+instrumentation, other).
      kind:  "intent 0.2/acao" (fixed game action floor) vs "logica otimizavel" (script logic).
      leaf:  for intent: action class.method (e.g. "creep.move", "spawn.spawnCreep");
             for script: subsystem for managers, "<kind> <room>" for operations, or
             "<group> (script)" for groups without breakdown.
             Node names are unique across columns.
    Every gauge is cleared per publish so labels that left the window do not linger.
    """
    for gauge in (cpu_path, cpu_role_path, cpu_room_path, cpu_sankey_group, cpu_sankey_creeps, cpu_sankey_cpu_per_creep, cpu_sankey_head):
        gauge.clear()
    sankey = stats.get("cpu", {}).get("sankey")
    if not isinstance(sankey, dict):
        return

    head = sankey.get("head") if isinstance(sankey.get("head"), dict) else {}
    for field in ("spent", "limit", "over", "bucket", "bucketMax", "memEst", "script"):
        value = _finite_cpu(head.get(field))
        if value is not None:
            cpu_sankey_head.labels(field=field).set(value)
    if "bucketMax" not in head:
        cpu_sankey_head.labels(field="bucketMax").set(10000.0)
    ticks = _finite_cpu(sankey.get("ticks"))
    if ticks is not None:
        cpu_sankey_head.labels(field="ticks").set(ticks)

    standard_groups = {"operations", "managers", "memory+instrumentation", "other"}
    groups = {}
    for entry in sankey.get("groups", []) if isinstance(sankey.get("groups"), list) else []:
        if not isinstance(entry, (list, tuple)) or len(entry) < 2 or not isinstance(entry[0], str) or not entry[0]:
            continue
        cpu = _finite_cpu(entry[1])
        if cpu is None:
            continue
        creeps = _finite_cpu(entry[2]) if len(entry) > 2 else 0.0
        grp_name = entry[0] if entry[0] in standard_groups else "creeps"
        prev_cpu, prev_creeps = groups.get(grp_name, (0.0, 0.0))
        groups[grp_name] = (prev_cpu + cpu, prev_creeps + (creeps or 0.0))

    kind_intent = "intent 0.2/acao"
    kind_script = "logica otimizavel"
    cross_column_nodes = set(groups) | {kind_intent, kind_script}

    op_leaves = _sankey_leaves(
        sankey.get("ops"), cross_column_nodes, "other operations", "op",
        lambda e: f"{e[0]} {e[1]}" if len(e) >= 3 and isinstance(e[1], str) and e[1] else str(e[0]))
    mgr_leaves = _sankey_leaves(
        sankey.get("mgrs"), cross_column_nodes, "other managers", "mgr", lambda e: str(e[0]))

    # operations / managers are groups; if the bot did not publish them, derive them from the leaves
    for name, leaves in (("operations", op_leaves), ("managers", mgr_leaves)):
        if name not in groups and leaves:
            groups[name] = (sum(leaves.values()), 0.0)

    for name, (cpu, creeps) in groups.items():
        cpu_sankey_group.labels(group=name).set(cpu)
        cpu_sankey_creeps.labels(group=name).set(creeps)
        if creeps > 0:
            cpu_sankey_cpu_per_creep.labels(group=name).set(cpu / creeps)

    raw_intents = sankey.get("intents", {})
    intents_data = {}
    if isinstance(raw_intents, dict):
        for grp, act_map in raw_intents.items():
            if not isinstance(act_map, dict):
                continue
            target_grp = grp if grp in standard_groups else "creeps"
            grp_dict = intents_data.setdefault(target_grp, {})
            for act, val in act_map.items():
                act_cpu = _finite_cpu(val)
                if act_cpu is not None and act_cpu > 0:
                    grp_dict[str(act)] = grp_dict.get(str(act), 0.0) + act_cpu

    for group_name, (cpu, creeps) in groups.items():
        if cpu <= 0:
            continue

        raw_group_intents = intents_data.get(group_name, {})
        valid_intents = {}
        if isinstance(raw_group_intents, dict):
            for act, val in raw_group_intents.items():
                act_cpu = _finite_cpu(val)
                if act_cpu is not None and act_cpu > 0:
                    valid_intents[str(act)] = act_cpu

        total_intent = sum(valid_intents.values())
        if total_intent > cpu:
            scale = cpu / total_intent
            valid_intents = {k: v * scale for k, v in valid_intents.items()}
            total_intent = cpu

        script_cpu = max(0.0, cpu - total_intent)

        # 1. Intent paths
        for act, act_cpu in valid_intents.items():
            if act_cpu > 0:
                leaf_name = _unique_node(act, cross_column_nodes, "intent")
                cpu_path.labels(group=group_name, kind=kind_intent, leaf=leaf_name).set(act_cpu)

        # 2. Script paths
        if script_cpu > 0:
            if group_name == "managers" and mgr_leaves:
                sum_leaves = sum(mgr_leaves.values())
                scale = script_cpu / sum_leaves if sum_leaves > 0 else 0.0
                for leaf_name, leaf_val in mgr_leaves.items():
                    val = leaf_val * scale
                    if val > 0:
                        cpu_path.labels(group=group_name, kind=kind_script, leaf=leaf_name).set(val)
            elif group_name == "operations" and op_leaves:
                sum_leaves = sum(op_leaves.values())
                scale = script_cpu / sum_leaves if sum_leaves > 0 else 0.0
                for leaf_name, leaf_val in op_leaves.items():
                    val = leaf_val * scale
                    if val > 0:
                        cpu_path.labels(group=group_name, kind=kind_script, leaf=leaf_name).set(val)
            else:
                leaf_name = _unique_node(f"{group_name} (script)", cross_column_nodes, "script")
                cpu_path.labels(group=group_name, kind=kind_script, leaf=leaf_name).set(script_cpu)

    # C2: Per-role view: publish screeps_cpu_role_path and per-role population / cpu_per_creep
    roles_list = sankey.get("roles", [])
    if isinstance(roles_list, list):
        for entry in roles_list:
            if isinstance(entry, (list, tuple)) and len(entry) >= 2:
                r_name = str(entry[0])
                r_cpu = _finite_cpu(entry[1]) or 0.0
                r_creeps = _finite_cpu(entry[2]) if len(entry) > 2 else 0.0
                cpu_sankey_creeps.labels(group=r_name).set(r_creeps)
                if r_creeps > 0:
                    cpu_sankey_cpu_per_creep.labels(group=r_name).set(r_cpu / r_creeps)
                leaf_name = _unique_node(f"{r_name} (script)", cross_column_nodes, "role")
                if r_cpu > 0:
                    cpu_role_path.labels(role=r_name, kind=kind_script, leaf=leaf_name).set(r_cpu)

    for grp_name in ("operations", "managers", "memory+instrumentation", "other"):
        if grp_name == "managers" and mgr_leaves:
            mgr_cpu = groups.get("managers", (0.0, 0.0))[0]
            sum_leaves = sum(mgr_leaves.values())
            scale = mgr_cpu / sum_leaves if sum_leaves > 0 else 0.0
            for leaf_name, leaf_val in mgr_leaves.items():
                val = leaf_val * scale
                if val > 0:
                    cpu_role_path.labels(role="managers", kind=kind_script, leaf=leaf_name).set(val)
        elif grp_name == "operations" and op_leaves:
            op_cpu = groups.get("operations", (0.0, 0.0))[0]
            sum_leaves = sum(op_leaves.values())
            scale = op_cpu / sum_leaves if sum_leaves > 0 else 0.0
            for leaf_name, leaf_val in op_leaves.items():
                val = leaf_val * scale
                if val > 0:
                    cpu_role_path.labels(role="operations", kind=kind_script, leaf=leaf_name).set(val)
        elif grp_name in groups:
            grp_cpu = groups[grp_name][0]
            if grp_cpu > 0:
                leaf_name = _unique_node(f"{grp_name} (script)", cross_column_nodes, "script")
                cpu_role_path.labels(role=grp_name, kind=kind_script, leaf=leaf_name).set(grp_cpu)

    # C3: Per-room view: publish screeps_cpu_room_path
    room_paths_list = sankey.get("roomPaths", [])
    if isinstance(room_paths_list, list):
        for entry in room_paths_list:
            if isinstance(entry, (list, tuple)) and len(entry) >= 4:
                r_room = str(entry[0])
                r_grp = str(entry[1])
                r_leaf = str(entry[2])
                r_cpu = _finite_cpu(entry[3])
                if r_cpu is not None and r_cpu > 0:
                    node_taken = {r_room, r_grp}
                    safe_leaf = _unique_node(r_leaf, node_taken, "leaf")
                    cpu_room_path.labels(room=r_room, group=r_grp, leaf=safe_leaf).set(r_cpu)


def update_energy_sankey(stats):
    """Publish Memory.stats.economy (closed window, per-tick averages) as Sankey paths.

    Paths: screeps_energy_path{source, room, sink} = energy/tick
      source: "src: <name>" (harvest, remote <room>, bought, from own rooms, from reserve, other, unaccounted)
      room:   "<room>" (owned room name)
      sink:   "dst: <name>" (controllers, creeps, build+repair, market, to own rooms, to reserve, fees, other, unaccounted)

    Gauges:
      screeps_energy_path{source, room, sink} = energy/tick
      screeps_energy_head{field} = value
      screeps_energy_transfer{from_room, to_room, phase} = energy/tick (phase in sent, arrived, fee)

    Every gauge is cleared per publish so labels that left the window do not linger.
    """
    for gauge in (energy_path, energy_head, energy_transfer, energy_room):
        gauge.clear()
    economy = stats.get("economy")
    if not isinstance(economy, dict):
        return

    head = economy.get("head") if isinstance(economy.get("head"), dict) else {}
    for field in ("in", "toReserve", "fromReserve", "reserve", "ctrl", "ctrlShare", "unaccounted", "uncertainty", "terminalSent", "terminalArrived", "terminalFee"):
        value = _finite_cpu(head.get(field))
        if value is not None:
            energy_head.labels(field=field).set(value)
    for field in ("ticks", "coverage"):
        value = _finite_cpu(economy.get(field))
        if value is not None:
            energy_head.labels(field=field).set(value)

    # Transfers
    transfers = economy.get("transfers", [])
    if isinstance(transfers, list):
        for entry in transfers:
            if isinstance(entry, (list, tuple)) and len(entry) >= 4:
                from_room = str(entry[0])
                to_room = str(entry[1])
                sent = _finite_cpu(entry[2])
                arrived = _finite_cpu(entry[3])
                if sent is not None and arrived is not None:
                    fee = max(0.0, sent - arrived)
                    energy_transfer.labels(from_room=from_room, to_room=to_room, phase="sent").set(sent)
                    energy_transfer.labels(from_room=from_room, to_room=to_room, phase="arrived").set(arrived)
                    energy_transfer.labels(from_room=from_room, to_room=to_room, phase="fee").set(fee)

    # Rooms & Paths
    rooms = economy.get("rooms", {})
    if isinstance(rooms, dict):
        for room_name, room_data in rooms.items():
            if not isinstance(room_data, dict):
                continue
            is_hub = "1" if room_data.get("hub") else "0"
            rcl = str(room_data.get("rcl", 0))
            energy_room.labels(room=str(room_name), hub=is_hub, rcl=rcl).set(1)
            src_list = room_data.get("src", [])
            dst_list = room_data.get("dst", [])
            sources = {}
            for entry in src_list if isinstance(src_list, list) else []:
                if isinstance(entry, (list, tuple)) and len(entry) >= 2:
                    val = _finite_cpu(entry[1])
                    if val is not None and val > 0:
                        name = f"src: {entry[0]}"
                        sources[name] = sources.get(name, 0.0) + val
            sinks = {}
            for entry in dst_list if isinstance(dst_list, list) else []:
                if isinstance(entry, (list, tuple)) and len(entry) >= 2:
                    val = _finite_cpu(entry[1])
                    if val is not None and val > 0:
                        name = f"dst: {entry[0]}"
                        sinks[name] = sinks.get(name, 0.0) + val

            total_src = sum(sources.values())
            total_dst = sum(sinks.values())
            if total_src <= 0 or total_dst <= 0:
                continue

            base = max(total_src, total_dst)
            for src_name, src_val in sources.items():
                for sink_name, sink_val in sinks.items():
                    flow = (src_val * sink_val) / base
                    if flow > 0:
                        energy_path.labels(source=src_name, room=str(room_name), sink=sink_name).set(flow)


def update_activities(stats):
    """Publish Memory.stats.activities (slots with window and life metrics).

    Gauges:
      screeps_activity_cost{slot, kind, room, scope}
      screeps_activity_value{slot, kind, room, scope}
      screeps_activity_roi{slot, kind, room, scope}
      screeps_activity_cpu{slot, kind, room, scope}
      screeps_activity_info{slot, id, status, home, unpriced} = 1
      screeps_activity_unpriced{slot, scope} = count of unpriced resources

    Labels:
      slot: stable slotKey (run_1..N, close_1..N, other)
      scope: window | life
      status: running | closed | other
      roi is omitted (not 0) when null.
    Every gauge is cleared per publish so stale label sets do not linger.
    """
    for gauge in (activity_cost, activity_value, activity_roi, activity_cpu, activity_info, activity_unpriced):
        gauge.clear()

    if not isinstance(stats, dict):
        return
    raw_activities = stats.get("activities")
    if not raw_activities:
        return

    entries = []
    if isinstance(raw_activities, list):
        entries = raw_activities
    elif isinstance(raw_activities, dict):
        if any(k in raw_activities for k in ("running", "closed", "other")):
            for section in ("running", "closed"):
                sec_items = raw_activities.get(section, [])
                if isinstance(sec_items, list):
                    entries.extend(sec_items)
            other_item = raw_activities.get("other")
            if isinstance(other_item, dict):
                entries.append(other_item)
        else:
            entries = list(raw_activities.values())

    for entry in entries:
        if not isinstance(entry, dict):
            continue
        status = str(entry.get("status") or "running")
        slot_num = entry.get("slot", 0)
        slot_key = entry.get("slotKey")
        if not slot_key:
            if status == "closed":
                slot_key = f"close_{slot_num}"
            elif status == "other":
                slot_key = "other"
            else:
                slot_key = f"run_{slot_num}"
        slot = str(slot_key)
        act_id = str(entry.get("id") or "other")
        kind = str(entry.get("kind") or "other")
        room = str(entry.get("room") or "")
        home = str(entry.get("home") or "")

        top_unpriced = entry.get("unpriced")
        if isinstance(top_unpriced, (list, tuple, set)):
            unpriced_str = ",".join(str(x) for x in top_unpriced)
        elif top_unpriced:
            unpriced_str = str(top_unpriced)
        else:
            unpriced_str = ""

        activity_info.labels(
            slot=slot,
            id=act_id,
            status=status,
            home=home,
            unpriced=unpriced_str,
        ).set(1)

        for scope in ("window", "life"):
            scope_data = entry.get("win" if scope == "window" else "life")
            if not isinstance(scope_data, dict):
                continue

            cost = _finite_num(scope_data.get("cost"))
            if cost is not None and cost >= 0:
                activity_cost.labels(slot=slot, kind=kind, room=room, scope=scope).set(cost)

            val = _finite_num(scope_data.get("value"))
            if val is not None and val >= 0:
                activity_value.labels(slot=slot, kind=kind, room=room, scope=scope).set(val)

            cpu = _finite_num(scope_data.get("cpu"))
            if cpu is not None and cpu >= 0:
                activity_cpu.labels(slot=slot, kind=kind, room=room, scope=scope).set(cpu)

            roi = _finite_num(scope_data.get("roi"))
            if roi is not None:
                activity_roi.labels(slot=slot, kind=kind, room=room, scope=scope).set(roi)

            scope_unpriced = scope_data.get("unpriced")
            unpriced_count = len(scope_unpriced) if isinstance(scope_unpriced, (list, tuple, set)) else (1 if scope_unpriced else 0)
            activity_unpriced.labels(slot=slot, scope=scope).set(float(unpriced_count))


def update_terminal_metrics(stats):
    """A snapshot of recent transfers, not a last-event or cumulative gauge."""
    global _previous_terminal_routes
    current = {}
    for transfer in stats.get("terminalNetwork", {}).get("transfers", []):
        amount = transfer.get("amount", 0)
        if isinstance(amount, bool) or not isinstance(amount, (int, float)) or not math.isfinite(amount) or amount < 0:
            continue
        route = (transfer.get("from", "?"), transfer.get("to", "?"), transfer.get("resourceType", "?"))
        current[route] = current.get(route, 0) + amount
    terminal_transfer_energy.clear()
    # A zero sample closes each expired route before its series disappears.
    for route in _previous_terminal_routes | current.keys():
        terminal_transfer_energy.labels(from_room=route[0], to_room=route[1], resource=route[2]).set(current.get(route, 0))
    _previous_terminal_routes = set(current)


def update_metrics():
    stats = fetch_stats()
    if not stats:
        return

    update_generic_metrics(stats)
    update_asset_metrics(stats)
    update_sparse_metrics(stats)
    update_collection_coverage(stats)
    update_cpu_sankey(stats)
    update_energy_sankey(stats)
    update_activities(stats)

    # --- GCL ---
    gcl = stats.get("gcl", {})
    gcl_level.set(gcl.get("level", 0))
    gcl_progress.set(gcl.get("progress", 0))
    gcl_progress_total.set(gcl.get("progressTotal", 0))

    # --- CPU ---
    cpu = stats.get("cpu", {})
    cpu_used.set(cpu.get("used", 0))
    cpu_limit.set(cpu.get("limit", 0))
    cpu_bucket.set(cpu.get("bucket", 0))

    # cpu.tick is written with cpu.bucket every tick; stats.time only moves on a full publish
    # (every 60 ticks), which skewed deriv(bucket)/deriv(game_time) in the CPU panels
    game_time.set(cpu.get("tick", stats.get("time", 0)))

    # --- Memória / Heap ---
    memory = stats.get("memory", {})
    if "used" in memory:
        memory_used_bytes.set(memory["used"])

    heap = cpu.get("heap", {})
    if heap:
        heap_used_bytes.set(heap.get("used_heap_size", 0))
        heap_total_bytes.set(heap.get("total_heap_size", 0))
        heap_limit_bytes.set(heap.get("heap_size_limit", 0))

    # --- Resets ---
    persistent = stats.get("persistent", {})
    if "lastGlobalReset" in persistent:
        last_global_reset_tick.set(persistent["lastGlobalReset"])
    if "lastMemoryReset" in persistent:
        last_memory_reset_tick.set(persistent["lastMemoryReset"])

    # --- Salas ---
    for room, r in stats.get("rooms", {}).items():
        room_energy.labels(room=room).set(r.get("energyAvailable", 0))
        room_energy_capacity.labels(room=room).set(r.get("energyCapacityAvailable", 0))
        room_storage_energy.labels(room=room).set(r.get("storageEnergy", 0))
        room_terminal_energy.labels(room=room).set(r.get("terminalEnergy", 0))
        room_controller_level.labels(room=room).set(r.get("controllerLevel", 0))
        room_controller_progress.labels(room=room).set(r.get("controllerProgress", 0))
        room_controller_progress_total.labels(room=room).set(r.get("controllerProgressTotal", 0))

        if "totalEnergyAssets" in r:
            room_total_energy_assets.labels(room=room).set(r["totalEnergyAssets"])
        if "hatcheryUptime" in r:
            room_hatchery_uptime.labels(room=room).set(r["hatcheryUptime"])
        if "avgBarrierHits" in r:
            room_avg_barrier_hits.labels(room=room).set(r["avgBarrierHits"])
        if "defcon" in r:
            room_defcon.labels(room=room).set(r["defcon"])

        # energySpent: spawn, renew, build, repairNormal, repairRampart, repairWall,
        # upgrade, towerAttack, towerHeal, towerRepair
        for category, amount in r.get("energySpent", {}).items():
            room_energy_spent.labels(room=room, category=category).set(amount)

    # --- Mercado ---
    market = stats.get("market", {})
    if "credits" in market:
        market_credits.set(market["credits"])

    # --- Terminal Network ---
    update_terminal_metrics(stats)


if __name__ == "__main__":
    start_http_server(9101)
    while True:
        try:
            update_metrics()
        except Exception as e:
            print("Erro ao atualizar métricas:", e)
        time.sleep(POLL_INTERVAL)
