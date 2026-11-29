"""Discord bot that wraps the private Screeps server CLI.

Every slash command builds a JavaScript expression and sends it to the CLI port
(21026). The result comes back wrapped in a unique marker (@@nonce:...:nonce@@),
so we get structured JSON instead of depending on how the CLI prints values.
Large results are fetched in chunks over the same connection (each CLI
connection has its own sandbox).

Access (two profiles):
  * member - anyone in the Discord server: read-only queries plus sandbox actions
    (spawn bots, fill/empty storages, finish construction sites, manage their OWN
    linked Screeps account).
  * admin  - Discord user IDs listed in ADMIN_USER_IDS: everything else.
If ADMIN_USER_IDS is empty nobody is admin (admin commands stay locked).
DISCORD_GUILD_ID is required; interactions from other servers are refused and commands are
only registered in that server. Members have a per-user cooldown (COOLDOWN_SECONDS) and can
only change rooms owned by their linked Screeps account or by the one bot they spawned.
Bot ownership is recorded explicitly (BOTS_FILE) when a member spawns a bot, and it is
re-verified against the database (the account must exist and be a bot) every time it is used;
a username suffix is never treated as proof of ownership.

Discord <-> Screeps accounts are linked 1:1 by an admin (/link set); the links
are stored in LINKS_FILE (JSON).
"""
import asyncio
import io
import json
import logging
import os
import re
import secrets
import time
from contextlib import suppress
from typing import Literal, Optional

import discord
from discord import app_commands

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
log = logging.getLogger("screeps-bot")


# --------------------------------------------------------------------------- #
# Configuration
# --------------------------------------------------------------------------- #
def _ids(name: str) -> set[int]:
    return {int(x) for x in re.split(r"[,\s]+", os.environ.get(name, "")) if x.strip().isdigit()}


DISCORD_TOKEN = os.environ["DISCORD_TOKEN"]
ADMIN_USER_IDS = _ids("ADMIN_USER_IDS")
LINKS_FILE = os.environ.get("LINKS_FILE", "/app/links.json")
BOTS_FILE = os.environ.get("BOTS_FILE", "/app/bots.json")
GUILD_ID = int(os.environ["DISCORD_GUILD_ID"])  # required: the bot only serves this one Discord server
COOLDOWN_SECONDS = float(os.environ.get("COOLDOWN_SECONDS", "3"))  # per-member delay between commands
CLI_HOST = os.environ.get("CLI_HOST", "127.0.0.1")
CLI_PORT = int(os.environ.get("CLI_PORT", "21026"))
AUDIT_CHANNEL_ID = int(os.environ["AUDIT_CHANNEL_ID"]) if os.environ.get("AUDIT_CHANNEL_ID") else None
ENABLE_RAW_CLI = os.environ.get("ENABLE_RAW_CLI", "false").lower() == "true"

# Shown by /server info (what players type into the Screeps client to connect).
SERVER_HOST = os.environ.get("SERVER_HOST", "").strip()
SERVER_PORT = os.environ.get("SERVER_PORT", "").strip()
SERVER_PASSWORD = os.environ.get("SERVER_PASSWORD", "").strip()

BIG = 6000        # results above this size are returned in chunks
CHUNK = 2000      # size of each chunk
MAX_CHUNKS = 400  # ~800 KB


class CliError(Exception):
    """Failure talking to the CLI, or an error raised by the executed JS."""


class InvalidInput(Exception):
    """User input rejected before reaching the CLI."""


class NotAdmin(app_commands.CheckFailure):
    """Raised when a non-admin tries to use an admin-only command."""


# --------------------------------------------------------------------------- #
# Validation and escaping (everything that goes into a JS command passes here)
# --------------------------------------------------------------------------- #
USERNAME_RE = re.compile(r"[A-Za-z0-9_.\-]{1,64}")
ROOM_RE = re.compile(r"[WE]\d{1,3}[NS]\d{1,3}")
AI_RE = re.compile(r"[A-Za-z0-9_.\-@/]{1,100}")
USER_FIELDS_ALLOWED = ("gcl", "power", "money", "cpu")


def q(value) -> str:
    """Safe JS literal (ASCII-only JSON is a valid JS literal)."""
    return json.dumps(value, ensure_ascii=True)


def valid_user(v: str) -> str:
    v = v.strip()
    if not USERNAME_RE.fullmatch(v):
        raise InvalidInput("Invalid username (use letters, numbers, `_`, `-`, `.`).")
    return v


def valid_room(v: str) -> str:
    v = v.strip().upper()
    if not ROOM_RE.fullmatch(v):
        raise InvalidInput("Invalid room name (expected format: `W7N49`).")
    return v


def valid_ai(v: str) -> str:
    v = v.strip()
    if not AI_RE.fullmatch(v):
        raise InvalidInput("Invalid bot AI name.")
    return v


# --------------------------------------------------------------------------- #
# JS expression builders (pure functions)
# --------------------------------------------------------------------------- #
def js_set_password(user: str, password: str) -> str:
    # screepsmod-auth exposes auth.setPassword (newer) or a global setPassword (older).
    return (
        "storage.db.users.findOne({username:%s}).then(function(u){"
        "if(!u)throw new Error('User not found');"
        "var r=(typeof auth!=='undefined'&&auth&&auth.setPassword)?auth.setPassword(%s,%s)"
        ":(typeof setPassword!=='undefined'?setPassword(%s,%s):null);"
        "if(r===null)throw new Error('screepsmod-auth not found');"
        "return Promise.resolve(r).then(function(){return 'ok'})})"
    ) % (q(user), q(user), q(password), q(user), q(password))


def js_create_token(user: str) -> str:
    return (
        "(typeof auth!=='undefined'&&auth&&auth.createAuthToken)"
        "?auth.createAuthToken(%s,'discord-bot')"
        ":Promise.reject(new Error('auth.createAuthToken is not available in this screepsmod-auth version'))"
    ) % q(user)


def js_user_info(user: str) -> str:
    return (
        "storage.db.users.findOne({username:%s}).then(function(u){"
        "if(!u)throw new Error('User not found');var o={};"
        "['_id','username','badge','gcl','power','cpu','cpuAvailable','money','active','bot','rooms',"
        "'registeredDate','lastRespawnDate'].forEach(function(k){if(u[k]!==undefined)o[k]=u[k]});return o})"
    ) % q(user)


def js_user_memory(user: str) -> str:
    return (
        "storage.db.users.findOne({username:%s}).then(function(u){"
        "if(!u)throw new Error('User not found');"
        "return storage.env.get(storage.env.keys.MEMORY+u._id)})"
    ) % q(user)


def js_user_set(user: str, field: str, value: int) -> str:
    if field not in USER_FIELDS_ALLOWED:
        raise InvalidInput("Invalid field.")
    return (
        "storage.db.users.update({username:%s},{$set:{%s:%d}}).then(function(){return 'ok'})"
    ) % (q(user), field, int(value))


def js_room_info(room: str) -> str:
    return (
        "storage.db['rooms.objects'].find({room:%s}).then(function(o){"
        "var t={},c=null;o.forEach(function(x){t[x.type]=(t[x.type]||0)+1;if(x.type==='controller')c=x});"
        "var out={room:%s,objects:t,controller:c?{level:c.level,progress:c.progress,reservation:c.reservation||null}:null};"
        "if(c&&c.user)return storage.db.users.findOne({_id:c.user}).then(function(u){"
        "out.controller.owner=u?u.username:c.user;return out});return out})"
    ) % (q(room), q(room))


def js_status() -> str:
    return (
        "Promise.all([system.getTickDuration(),storage.db.users.find({}),storage.db.rooms.find({})])"
        ".then(function(a){return {tick_ms:a[0],users:a[1].length,rooms:a[2].length}})"
    )


def js_users_page(off: int, lim: int) -> str:
    return (
        "storage.db.users.find({}).then(function(u){"
        "return u.filter(function(x){return /^[A-Za-z0-9_.-]{1,64}$/.test(String(x.username))})"
        ".map(function(x){return [String(x.username),x.bot?1:0]}).sort().slice(%d,%d)})"
    ) % (off, off + lim)


def js_rooms_page(off: int, lim: int) -> str:
    return (
        "storage.db.rooms.find({}).then(function(r){return r.map(function(x){return String(x._id)})"
        ".sort().slice(%d,%d)})"
    ) % (off, off + lim)


def js_free_rooms_page(off: int, lim: int) -> str:
    return (
        "storage.db['rooms.objects'].find({type:'controller'}).then(function(c){"
        "return c.filter(function(x){return !x.user}).map(function(x){return String(x.room)})"
        ".sort().slice(%d,%d)})"
    ) % (off, off + lim)


def js_bot_help() -> str:
    return "String(bots._help)"


def js_bots_spawn(ai: str, room: str, x: Optional[int], y: Optional[int], username: Optional[str]) -> str:
    opts = {}
    if x is not None:
        opts["x"] = int(x)
    if y is not None:
        opts["y"] = int(y)
    if username:
        opts["username"] = username
    if opts:
        return "bots.spawn(%s,%s,%s)" % (q(ai), q(room), q(opts))
    return "bots.spawn(%s,%s)" % (q(ai), q(room))


def js_enable_gcl_to_cpu(max_cpu: Optional[int], base_cpu: Optional[int], step_cpu: Optional[int]) -> str:
    args = [max_cpu, base_cpu, step_cpu]
    while args and args[-1] is None:
        args.pop()
    return "utils.enableGCLToCPU(%s)" % ",".join("undefined" if a is None else str(int(a)) for a in args)


def js_update_all_images() -> str:
    return (
        "storage.db.rooms.find({}).then(function(r){"
        "return Promise.all(r.map(function(x){return map.updateRoomImageAssets(x._id)}))})"
        ".then(function(){return 'ok'})"
    )


STORE_STRUCTURES = ("storage", "terminal")
DEFAULT_CAPACITY = {"storage": 1000000, "terminal": 300000}
SITE_ID_RE = re.compile(r"[A-Za-z0-9]{1,40}")
RESOURCES = (
    "energy power ops H O U K L Z X G OH ZK UL UH UO KH KO LH LO ZH ZO GH GO "
    "UH2O UHO2 KH2O KHO2 LH2O LHO2 ZH2O ZHO2 GH2O GHO2 "
    "XUH2O XUHO2 XKH2O XKHO2 XLH2O XLHO2 XZH2O XZHO2 XGH2O XGHO2 "
    "silicon metal biomass mist utrium_bar lemergium_bar zynthium_bar keanium_bar "
    "ghodium_melt oxidant reductant purifier battery composite crystal liquid "
    "wire switch transistor microchip circuit device cell phlegm tissue muscle organoid organism "
    "alloy tube fixtures frame hydraulics machine condensate concentrate extract spirit emanation essence"
).split()


def valid_resource(v: str) -> str:
    v = v.strip()
    if v not in RESOURCES:
        raise InvalidInput("Unknown resource. Pick one from the autocomplete list (e.g. `energy`, `H`, `XGH2O`).")
    return v


def valid_site_id(v: str) -> str:
    v = v.strip()
    if not SITE_ID_RE.fullmatch(v):
        raise InvalidInput("Invalid construction site id. Pick one from the autocomplete list.")
    return v


def js_store_change(room: str, structure: str, resource: str, delta: int) -> str:
    """Add (delta > 0) or remove (delta < 0) a resource in a storage/terminal.

    The whole `store` object is rewritten ($set), so zeroed resources disappear and
    the change behaves the same on the Loki and Mongo backends. Adding is refused when
    it would exceed the structure's capacity.
    """
    if structure not in STORE_STRUCTURES:
        raise InvalidInput("Invalid structure.")
    return (
        "storage.db['rooms.objects'].findOne({room:%(room)s,type:%(st)s}).then(function(o){"
        "if(!o)throw new Error('No '+%(st)s+' found in room '+%(room)s);"
        "var s={},used=0;Object.keys(o.store||{}).forEach(function(k){"
        "if(o.store[k]>0){s[k]=o.store[k];used+=o.store[k]}});"
        "var R=%(res)s,d=%(delta)d,cap=o.storeCapacity||%(cap)d,cur=s[R]||0;"
        "if(d>0&&used+d>cap)throw new Error('Not enough space: '+(cap-used)+' free of '+cap);"
        "var nxt=Math.max(0,cur+d);if(nxt>0)s[R]=nxt;else delete s[R];"
        "return storage.db['rooms.objects'].update({_id:o._id},{$set:{store:s}}).then(function(){"
        "return {room:%(room)s,structure:%(st)s,resource:R,before:cur,after:nxt,"
        "changed:nxt-cur,free_space:cap-(used-cur+nxt)}})})"
    ) % {"room": q(room), "st": q(structure), "res": q(resource), "delta": int(delta),
         "cap": DEFAULT_CAPACITY[structure]}


def js_sites(room: str) -> str:
    return (
        "storage.db['rooms.objects'].find({room:%s,type:'constructionSite'}).then(function(s){"
        "return s.map(function(x){return [String(x._id),String(x.structureType),x.x,x.y,"
        "x.progress||0,x.progressTotal||0]})})"
    ) % q(room)


def js_finish_sites(room: str, site_id: Optional[str]) -> str:
    """Leave each site 1 progress short of done; the next build action by any creep completes it.

    The engine only turns a site into a structure inside a creep's `build` intent, so
    setting progress == progressTotal would not finish it.
    """
    query = {"room": room, "type": "constructionSite"}
    if site_id:
        query["_id"] = site_id
    return (
        "storage.db['rooms.objects'].find(%s).then(function(sites){"
        "if(!sites.length)throw new Error('No construction site found');"
        "return Promise.all(sites.map(function(x){"
        "var p=Math.max(x.progress||0,(x.progressTotal||1)-1);"
        "return storage.db['rooms.objects'].update({_id:x._id},{$set:{progress:p}}).then(function(){"
        "return {id:String(x._id),type:x.structureType,x:x.x,y:x.y,progress:p,total:x.progressTotal}})}))})"
    ) % q(query)


# --------------------------------------------------------------------------- #
# Invaders (same bodies/boosts as the game's own "create-invader" API)
# --------------------------------------------------------------------------- #
INVADER_BODIES = {
    "bigHealer": [("move", 24), ("heal", 25), ("move", 1)],
    "bigRanged": [("tough", 6), ("move", 24), ("ranged_attack", 18), ("work", 1), ("move", 1)],
    "bigMelee": [("tough", 16), ("move", 24), ("ranged_attack", 3), ("work", 4), ("attack", 2), ("move", 1)],
    "smallHealer": [("move", 4), ("heal", 5), ("move", 1)],
    "smallRanged": [("tough", 2), ("move", 4), ("ranged_attack", 3), ("move", 1)],
    "smallMelee": [("tough", 2), ("move", 4), ("ranged_attack", 1), ("work", 1), ("attack", 1), ("move", 1)],
}
INVADER_BOOSTS = {"heal": "LO", "ranged_attack": "KO", "work": "ZH", "attack": "UH"}
SQUAD_ORDER = ("Melee", "Ranged", "Healer", "Ranged", "Healer")
INVADER_LIMIT_MEMBER = 5   # same cap as the game ("too many invaders exist")
INVADER_LIMIT_ADMIN = 20
STRONGHOLD_LEVELS = (1, 2, 3, 4, 5)


def js_invader_spawn(room: str, size: str, role: str, count: int, boosted: bool, edge: str,
                     limit: int, check_hostiles: bool) -> str:
    """Insert `count` invader creeps (user '2') on free, non-wall tiles of one room edge.

    role 'squad' = Melee, Ranged, Healer, Ranged, Healer (first `count`). The new creeps stay
    together on the closest free edge tiles, like a real raid.
    """
    if size not in ("small", "big") or role not in ("melee", "ranged", "healer", "squad"):
        raise InvalidInput("Invalid invader size or role.")
    if edge not in ("random", "top", "bottom", "left", "right"):
        raise InvalidInput("Invalid edge.")
    roles = list(SQUAD_ORDER[:count]) if role == "squad" else [role.capitalize()] * count
    bodies = {size + r: INVADER_BODIES[size + r] for r in set(roles)}
    return (
        "Promise.all([storage.db['rooms.terrain'].findOne({room:%(room)s}),"
        "storage.db['rooms.objects'].find({room:%(room)s,type:'creep'}),"
        "storage.db['rooms.objects'].findOne({room:%(room)s,type:'controller'})]).then(function(r){"
        "var t=r[0],creeps=r[1],ctrl=r[2];if(!t||!t.terrain)throw new Error('Room not found');"
        "var inv=creeps.filter(function(c){return c.user==='2'}).length,N=%(n)d,MAX=%(limit)d;"
        "if(inv+N>MAX)throw new Error('Too many invaders: '+inv+' already in the room (limit '+MAX+').');"
        "if(%(chk)s){var owner=String(ctrl&&ctrl.user);if(creeps.some(function(c){return c.user!=='2'&&"
        "String(c.user)!==owner}))throw new Error('Other players have creeps in the room.')}"
        "var wall=function(x,y){return (parseInt(t.terrain.charAt(y*50+x))&1)!==0};"
        "var taken={};creeps.forEach(function(c){taken[c.x+','+c.y]=1});"
        "var sides={top:[],bottom:[],left:[],right:[]};"
        "for(var i=0;i<50;i++){if(!wall(i,0))sides.top.push([i,0]);if(!wall(i,49))sides.bottom.push([i,49]);"
        "if(!wall(0,i))sides.left.push([0,i]);if(!wall(49,i))sides.right.push([49,i])}"
        "var edge=%(edge)s;if(edge==='random'){var ks=Object.keys(sides).filter(function(k){return sides[k].length>=N});"
        "if(!ks.length)throw new Error('No room edge has enough free tiles.');"
        "edge=ks[Math.floor(Math.random()*ks.length)]}"
        "var free=sides[edge].filter(function(p){return !taken[p[0]+','+p[1]]});"
        "if(free.length<N)throw new Error('Not enough free tiles on the '+edge+' edge.');"
        "var picked=[],last=null;for(var k=0;k<N;k++){var p;if(!last)p=free[Math.floor(Math.random()*free.length)];"
        "else{p=free.slice().sort(function(a,b){return Math.max(Math.abs(a[0]-last[0]),Math.abs(a[1]-last[1]))-"
        "Math.max(Math.abs(b[0]-last[0]),Math.abs(b[1]-last[1]))})[0]}"
        "free.splice(free.indexOf(p),1);picked.push(p);last=p}"
        "var defs=%(bodies)s,roles=%(roles)s,boost=%(boost)s,B=%(boosts)s,rows=[];"
        "picked.forEach(function(p,j){var body=[];defs[%(size)s+roles[j]].forEach(function(e){"
        "for(var n=0;n<e[1];n++){var part={type:e[0],hits:100};if(boost&&B[e[0]])part.boost=B[e[0]];body.push(part)}});"
        "rows.push({type:'creep',user:'2',body:body,hits:body.length*100,hitsMax:body.length*100,ticksToLive:1500,"
        "x:p[0],y:p[1],room:%(room)s,fatigue:0,store:{},storeCapacity:0,"
        "name:'invader_'+%(room)s+'_'+Math.floor(Math.random()*100000)+'_'+j,userSummoned:%(who)s})});"
        "return Promise.all(rows.map(function(o){return storage.db['rooms.objects'].insert(o)}))"
        ".then(function(){return storage.env.sadd(storage.env.keys.ACTIVE_ROOMS,%(room)s)}).then(function(){"
        "return {room:%(room)s,edge:edge,size:%(size)s,boosted:boost,"
        "spawned:rows.map(function(o,j){return roles[j]+' at ('+o.x+','+o.y+') '+o.body.length+' parts'})}})})"
    ) % {"room": q(room), "n": int(count), "limit": int(limit), "chk": "true" if check_hostiles else "false",
         "edge": q(edge), "bodies": q({k: v for k, v in bodies.items()}), "roles": q(roles),
         "boost": "true" if boosted else "false", "boosts": q(INVADER_BOOSTS), "size": q(size), "who": q("discord-bot")}


def js_invader_list(room: str) -> str:
    return (
        "storage.db['rooms.objects'].find({room:%s,type:'creep',user:'2'}).then(function(c){"
        "return c.map(function(o){var n={};o.body.forEach(function(b){n[b.type]=(n[b.type]||0)+1});"
        "return {name:o.name,x:o.x,y:o.y,hits:o.hits+'/'+o.hitsMax,parts:n,boosted:o.body.some(function(b){return !!b.boost})}})})"
    ) % q(room)


def js_invader_clear(room: str) -> str:
    return (
        "storage.db['rooms.objects'].find({room:%s,type:'creep',user:'2'}).then(function(c){"
        "return Promise.all(c.map(function(o){return storage.db['rooms.objects'].removeWhere({_id:o._id})}))"
        ".then(function(){return {removed:c.length}})})"
    ) % q(room)


def js_stronghold_spawn(room: str, level: int, deploy_ticks: int) -> str:
    if level not in STRONGHOLD_LEVELS:
        raise InvalidInput("Stronghold level must be 1-5.")
    opts = {"templateName": "bunker%d" % level, "deployTime": int(deploy_ticks)}
    return (
        "strongholds.spawn(%s,%s).then(function(){return {room:%s,level:%d,"
        "note:'Invader Core placed; it deploys in %d ticks (invulnerable until then).'}})"
    ) % (q(room), q(opts), q(room), level, int(deploy_ticks))


def js_stronghold_remove(room: str) -> str:
    """Remove the core and every stronghold structure, then free the controller (like a destroyed core)."""
    return (
        "storage.db['rooms.objects'].find({room:%s}).then(function(all){"
        "var gone=all.filter(function(o){return o.type==='invaderCore'||o.strongholdId});"
        "if(!gone.length)throw new Error('No stronghold in this room');"
        "var ctrl=all.filter(function(o){return o.type==='controller'&&o.user==='2'})[0];"
        "return Promise.all(gone.map(function(o){return storage.db['rooms.objects'].removeWhere({_id:o._id})}))"
        ".then(function(){return ctrl?storage.db['rooms.objects'].update({_id:ctrl._id},{$set:{user:null,level:0,"
        "progress:0,downgradeTime:null,effects:null}}):0}).then(function(){return {removed:gone.length,"
        "controller_freed:!!ctrl}})})"
    ) % q(room)


# --------------------------------------------------------------------------- #
# CLI client
# --------------------------------------------------------------------------- #
def wrap(expr: str, nonce: str) -> str:
    """Wrap the expression: await promises and return JSON inside the marker.

    The marker is built with '@'+'@' so that an echo of the command itself never
    contains the contiguous sequence (no false positives). Results above BIG are
    stored in G.__sc[nonce] and read back in chunks by the client.
    """
    return (
        "(function(){var N=" + json.dumps(nonce) + ","
        "G=typeof globalThis!=='undefined'?globalThis:(function(){return this})();"
        "function M(t){return '@'+'@'+N+':'+t+':'+N+'@'+'@'}"
        "function S(o){var t;try{t=JSON.stringify(o)}catch(x){"
        "t=JSON.stringify({ok:false,error:'result is not serializable'})}"
        "if(t.length>" + str(BIG) + "){G.__sc=G.__sc||{};G.__sc[N]=t;"
        "return M(JSON.stringify({ok:true,result:{__chunks:Math.ceil(t.length/" + str(CHUNK) + ")}}))}"
        "return M(t)}"
        "return Promise.resolve().then(function(){return (" + expr + ")})"
        ".then(function(r){return S({ok:true,result:r===undefined?null:r})},"
        "function(e){return S({ok:false,error:String((e&&e.message)||e)})})})()"
    )


def _unescape(s: str) -> str:
    table = {"n": "\n", "r": "\r", "t": "\t"}
    return re.sub(r"\\(.)", lambda m: table.get(m.group(1), m.group(1)), s, flags=re.S)


def parse_payload(raw: str) -> dict:
    """The CLI may print strings via util.inspect (quotes, escapes, ' +\\n ' line breaks)."""
    joined = re.sub(r"'\s*\+\s*\r?\n\s*'", "", raw)
    for candidate in (joined, _unescape(joined)):
        try:
            data = json.loads(candidate)
        except json.JSONDecodeError:
            continue
        if isinstance(data, dict):
            return data
    raise CliError(f"Could not parse the CLI response: {raw[:300]}")


class ScreepsCli:
    def __init__(self, host: str, port: int, concurrency: int = 3):
        self.host, self.port = host, port
        self._sem = asyncio.Semaphore(concurrency)

    async def _open(self):
        try:
            reader, writer = await asyncio.wait_for(asyncio.open_connection(self.host, self.port), timeout=5)
        except (OSError, asyncio.TimeoutError) as e:
            raise CliError(f"Could not connect to the CLI at {self.host}:{self.port} ({e}).") from e
        await self._drain(reader, first_wait=2.0, idle=0.25)  # discard the greeting
        return reader, writer

    @staticmethod
    async def _drain(reader, first_wait: float, idle: float) -> str:
        buf, wait = b"", first_wait
        while True:
            try:
                chunk = await asyncio.wait_for(reader.read(65536), timeout=wait)
            except asyncio.TimeoutError:
                break
            if not chunk:
                break
            buf += chunk
            wait = idle
        return buf.decode(errors="replace")

    @staticmethod
    async def _close(writer):
        writer.close()
        with suppress(Exception):
            await writer.wait_closed()

    async def _run(self, reader, writer, expr: str, nonce: str, timeout: float) -> dict:
        pattern = re.compile(rf"@@{nonce}:(.*?):{nonce}@@", re.S)
        writer.write((wrap(expr, nonce) + "\n").encode())
        await writer.drain()
        loop = asyncio.get_running_loop()
        deadline = loop.time() + timeout
        buf, first_data_at = "", None
        while True:
            now = loop.time()
            remaining = deadline - now
            if first_data_at is not None:
                # Text without a marker = most likely a syntax/runtime error from the CLI itself.
                remaining = min(remaining, first_data_at + 2.5 - now)
            if remaining <= 0:
                stray = buf.strip(" <\r\n")
                if stray:
                    raise CliError(f"Unexpected CLI response: {stray[:500]}")
                raise CliError("Timed out waiting for the CLI.")
            try:
                chunk = await asyncio.wait_for(reader.read(65536), timeout=remaining)
            except asyncio.TimeoutError:
                continue
            if not chunk:
                raise CliError("The CLI closed the connection.")
            buf += chunk.decode(errors="replace")
            m = pattern.search(buf)
            if m:
                return parse_payload(m.group(1))
            if first_data_at is None and buf.strip(" <\r\n"):
                first_data_at = loop.time()

    async def call(self, expr: str, timeout: float = 30.0):
        """Run the expression and return its result (or raise CliError)."""
        async with self._sem:
            reader, writer = await self._open()
            try:
                nonce = secrets.token_hex(4)
                payload = await self._run(reader, writer, expr, nonce, timeout)
                res = payload.get("result")
                if payload.get("ok") and isinstance(res, dict) and set(res) == {"__chunks"}:
                    total = int(res["__chunks"])
                    if total > MAX_CHUNKS:
                        raise CliError("Result is too large to fetch through Discord.")
                    parts = []
                    for i in range(total):
                        piece = await self._run(
                            reader, writer,
                            f"String(G.__sc[{q(nonce)}]).slice({i * CHUNK},{(i + 1) * CHUNK})",
                            secrets.token_hex(4), timeout,
                        )
                        if not piece.get("ok"):
                            raise CliError(str(piece.get("error", "failed to read large result")))
                        parts.append(piece["result"])
                    try:
                        payload = json.loads("".join(parts))
                    except json.JSONDecodeError as e:
                        raise CliError("Large result was corrupted in transfer.") from e
                if not payload.get("ok"):
                    raise CliError(str(payload.get("error", "unknown error")))
                return payload.get("result")
            finally:
                await self._close(writer)

    async def raw(self, code: str, timeout: float = 30.0, idle: float = 1.0) -> str:
        """Send code without wrapping and return whatever the CLI prints."""
        code = " ".join(code.splitlines())
        async with self._sem:
            reader, writer = await self._open()
            try:
                writer.write((code + "\n").encode())
                await writer.drain()
                text = await asyncio.wait_for(self._drain(reader, first_wait=timeout, idle=idle), timeout=timeout + 5)
            finally:
                await self._close(writer)
        lines = [re.sub(r"^< ?", "", ln) for ln in text.replace("\r", "").split("\n")]
        return "\n".join(ln for ln in lines if ln.strip()).strip()


cli = ScreepsCli(CLI_HOST, CLI_PORT)


async def fetch_all(make_expr, page: int = 250, max_pages: int = 100) -> list:
    """Fetch large lists page by page."""
    out: list = []
    for i in range(max_pages):
        items = await cli.call(make_expr(i * page, page)) or []
        out.extend(items)
        if len(items) < page:
            break
    return out


# --------------------------------------------------------------------------- #
# Caches used by autocomplete (Discord only gives us 3s to answer)
# --------------------------------------------------------------------------- #
class ListCache:
    def __init__(self, name: str, loader, ttl: float):
        self.name, self.loader, self.ttl = name, loader, ttl
        self.value: list = []
        self.updated = float("-inf")
        self._task: Optional[asyncio.Task] = None

    def peek(self) -> list:
        """Return the last known value and schedule a refresh if it is stale."""
        if time.monotonic() - self.updated > self.ttl and (self._task is None or self._task.done()):
            self._task = asyncio.get_running_loop().create_task(self.refresh())
        return self.value

    async def refresh(self):
        try:
            self.value = await self.loader()
            self.updated = time.monotonic()
        except Exception as e:  # noqa: BLE001 - a cache must never take the bot down
            self.updated = time.monotonic() - self.ttl + 15  # retry in ~15s
            log.warning("cache %s: %s", self.name, e)

    def invalidate(self):
        self.updated = float("-inf")


def parse_ai_names(text: str) -> list[str]:
    names, in_ais = [], False
    for line in str(text).splitlines():
        if "Bot AIs" in line:
            in_ais = True
            continue
        m = re.match(r"\s*-\s+(\S+)\s+\[", line)
        if in_ais and m:
            names.append(m.group(1))
    return names


async def _load_ai_names() -> list:
    names: list[str] = []
    with suppress(CliError):
        names = parse_ai_names(await cli.call(js_bot_help()))
    if not names:
        names = parse_ai_names(await cli.raw("help(bots)"))
    return names


users_cache = ListCache("users", lambda: fetch_all(js_users_page), ttl=60)
rooms_cache = ListCache("rooms", lambda: fetch_all(js_rooms_page), ttl=300)
free_rooms_cache = ListCache("free_rooms", lambda: fetch_all(js_free_rooms_page), ttl=120)
ai_cache = ListCache("bot_ais", _load_ai_names, ttl=600)
ALL_CACHES = (users_cache, rooms_cache, free_rooms_cache, ai_cache)


# --------------------------------------------------------------------------- #
# Access: members of the configured Discord server only (see profiles above).
# --------------------------------------------------------------------------- #
def is_allowed(interaction: discord.Interaction) -> bool:
    return interaction.guild_id == GUILD_ID


async def check_allowed(interaction: discord.Interaction) -> bool:
    return is_allowed(interaction) and rate_ok(interaction)


def is_admin(interaction: discord.Interaction) -> bool:
    return is_allowed(interaction) and interaction.user.id in ADMIN_USER_IDS


async def _admin_check(interaction: discord.Interaction) -> bool:
    if not is_allowed(interaction):
        return False
    if not is_admin(interaction):
        raise NotAdmin()
    return True


admin_only = app_commands.check(_admin_check)  # decorator for single admin-only commands


class RateLimited(app_commands.CheckFailure):
    def __init__(self, wait: float):
        super().__init__(f"Slow down: wait {wait:.0f}s before the next command.")


_last_used: dict[int, float] = {}


def rate_ok(interaction: discord.Interaction) -> bool:
    """Per-member cooldown between commands. Admins are exempt."""
    if is_admin(interaction) or COOLDOWN_SECONDS <= 0:
        return True
    now = time.monotonic()
    wait = _last_used.get(interaction.user.id, float("-inf")) + COOLDOWN_SECONDS - now
    if wait > 0:
        raise RateLimited(wait)
    _last_used[interaction.user.id] = now
    return True


class BaseGroup(app_commands.Group):
    async def interaction_check(self, interaction: discord.Interaction) -> bool:
        return is_allowed(interaction) and rate_ok(interaction)


class AdminGroup(BaseGroup):
    """Every command in the group is admin-only."""

    async def interaction_check(self, interaction: discord.Interaction) -> bool:
        return await _admin_check(interaction)


# --------------------------------------------------------------------------- #
# Discord <-> Screeps account links (1:1), persisted as JSON
# --------------------------------------------------------------------------- #
class LinkStore:
    """discord user id (str) -> {"username": ..., "id": <Screeps database _id>}.

    The _id is what identifies the account; the username is only a lookup name. An old
    file that stored plain usernames is upgraded at startup (see migrate_legacy_ids)."""

    def __init__(self, path: str):
        self.path = path
        self.links: dict[str, dict] = {}
        self.load()

    def load(self):
        self.links = {}
        try:
            with open(self.path, encoding="utf-8") as f:
                data = json.load(f)
            for k, v in data.items():
                if isinstance(v, str):  # legacy format
                    self.links[str(k)] = {"username": v, "id": None}
                elif isinstance(v, dict) and v.get("username"):
                    self.links[str(k)] = {"username": str(v["username"]), "id": v.get("id")}
        except FileNotFoundError:
            pass
        except (OSError, ValueError, AttributeError) as e:
            log.error("Could not read %s: %s", self.path, e)

    def _save(self):
        tmp = self.path + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(self.links, f, indent=2, sort_keys=True)
        os.replace(tmp, self.path)

    def entry(self, discord_id: int) -> Optional[dict]:
        return self.links.get(str(discord_id))

    def get(self, discord_id: int) -> Optional[str]:
        e = self.entry(discord_id)
        return e["username"] if e else None

    def names(self) -> dict[str, str]:
        return {did: e["username"] for did, e in self.links.items()}

    def owner_of(self, screeps_user: str) -> Optional[int]:
        for did, name in self.names().items():
            if name.lower() == screeps_user.lower():
                return int(did)
        return None

    def set(self, discord_id: int, screeps_user: str, screeps_id: str):
        """Link 1:1. Refuses if either side is already linked to something else."""
        current = self.get(discord_id)
        if current and current.lower() != screeps_user.lower():
            raise InvalidInput(f"<@{discord_id}> is already linked to `{current}`. Remove that link first.")
        owner = self.owner_of(screeps_user)
        if owner and owner != discord_id:
            raise InvalidInput(f"`{screeps_user}` is already linked to <@{owner}>. Remove that link first.")
        self.links[str(discord_id)] = {"username": screeps_user, "id": str(screeps_id)}
        self._save()

    def remove(self, discord_id: int) -> Optional[str]:
        e = self.links.pop(str(discord_id), None)
        if e is not None:
            self._save()
        return e["username"] if e else None

    def clear(self):
        self.links = {}
        self._save()


links = LinkStore(LINKS_FILE)


class OwnedBots(LinkStore):
    """discord user id -> the bot that member spawned (username + database _id), at most one each."""

    def set(self, discord_id: int, bot_name: str, screeps_id: str):
        self.links[str(discord_id)] = {"username": bot_name, "id": str(screeps_id)}
        self._save()

    def drop_name(self, bot_name: str):
        for did, name in list(self.names().items()):
            if name.lower() == bot_name.lower():
                self.links.pop(did)
        self._save()


owned_bots = OwnedBots(BOTS_FILE)


async def migrate_legacy_ids():
    """Fill in the database _id for records written by older versions (trusted at upgrade time)."""
    for store in (links, owned_bots):
        changed = False
        for did, e in store.links.items():
            if e.get("id"):
                continue
            try:
                info = await cli.call(js_user_info(e["username"]))
                e["id"] = str(info["_id"])
                changed = True
            except (CliError, KeyError, TypeError) as err:
                log.warning("Could not upgrade record %s -> %s: %s", did, e["username"], err)
        if changed:
            with suppress(OSError):
                store._save()


def js_room_owner(room: str) -> str:
    return (
        "storage.db['rooms.objects'].findOne({room:%s,type:'controller'}).then(function(c){"
        "if(!c||!c.user)return null;"
        "return storage.db.users.findOne({_id:c.user}).then(function(u){return u?u.username:null})})"
    ) % q(room)


def own_bot_name(screeps_user: str) -> str:
    """Default name given to a member's bot. It is only a name: ownership comes from `owned_bots`."""
    return valid_user(f"{screeps_user[:55]}_bot")


async def linked_account_info(interaction: discord.Interaction) -> dict:
    """The member's linked Screeps account, verified: it must still be the same database account
    (same _id) that the admin linked. If not, the link is revoked."""
    entry = links.entry(interaction.user.id)
    if entry and not entry.get("id"):
        await migrate_legacy_ids()
        entry = links.entry(interaction.user.id)
    if not entry:
        raise InvalidInput("You are not linked to a Screeps user yet. Ask an admin to run `/link set`.")
    if not entry.get("id"):
        raise InvalidInput("Your link is outdated and could not be verified. Ask an admin to re-link you.")
    try:
        info = await cli.call(js_user_info(entry["username"]))
    except CliError as e:
        if "User not found" in str(e):
            raise InvalidInput(f"Your linked account `{entry['username']}` no longer exists. "
                               "Ask an admin to re-link you.") from e
        raise InvalidInput(f"Could not verify your linked account: {e}") from e
    if not entry.get("id") or str(info.get("_id")) != str(entry["id"]):
        with suppress(OSError):
            links.remove(interaction.user.id)
            owned_bots.remove(interaction.user.id)
        raise InvalidInput(f"`{entry['username']}` is no longer the account you were linked to (it was recreated). "
                           "Your link was revoked; ask an admin to re-link you.")
    return {**info, "username": str(info.get("username") or entry["username"])}


async def linked_account(interaction: discord.Interaction) -> str:
    return (await linked_account_info(interaction))["username"]


async def owned_bot(discord_id: int) -> Optional[str]:
    """The member's bot, verified against the database: it must exist and still be a bot.

    A stale record (bot deleted, or the name now belongs to a human account) is dropped
    and never trusted."""
    entry = owned_bots.entry(discord_id)
    if entry and not entry.get("id"):
        await migrate_legacy_ids()
        entry = owned_bots.entry(discord_id)
    if not entry:
        return None
    name = entry["username"]
    try:
        info = await cli.call(js_user_info(name))
    except CliError as e:
        if "User not found" in str(e):
            owned_bots.remove(discord_id)
            return None
        raise InvalidInput(f"Could not verify your bot: {e}") from e
    if not info or not info.get("bot") or not entry.get("id") or str(info.get("_id")) != str(entry["id"]):
        owned_bots.remove(discord_id)  # gone, not a bot anymore, or a different account with the same name
        return None
    return str(info.get("username") or name)


def js_room_free(room: str) -> str:
    return (
        "storage.db['rooms.objects'].findOne({room:%s,type:'controller'}).then(function(c){"
        "return !!(c&&!c.user)})"
    ) % q(room)


async def user_exists(name: str) -> bool:
    try:
        await cli.call(js_user_info(name))
        return True
    except CliError as e:
        if "User not found" in str(e):
            return False
        raise


async def ensure_room_access(interaction: discord.Interaction, room: str):
    """Admins: any room. Members: only rooms owned by their linked account or by their own bot."""
    if is_admin(interaction):
        return
    mine = await linked_account(interaction)
    try:
        owner = await cli.call(js_room_owner(room))
    except CliError as e:
        raise InvalidInput(f"Could not check room ownership: {e}") from e
    if owner and str(owner).lower() == mine.lower():
        return
    bot_name = await owned_bot(interaction.user.id)
    if owner and bot_name and str(owner).lower() == bot_name.lower():
        return
    raise InvalidInput(f"You can only change rooms owned by `{mine}`"
                       + (f" or by your bot (`{bot_name}`)" if bot_name else "") + ". "
                       f"`{room}` is owned by {('`' + str(owner) + '`') if owner else 'nobody'}.")


async def resolve_target(interaction: discord.Interaction, user: Optional[str]) -> str:
    """Screeps user a command acts on: members only get their own (verified) linked account."""
    if user:
        name = valid_user(user)
        if is_admin(interaction):
            return name
        mine = await linked_account(interaction)
        if mine.lower() != name.lower():
            raise InvalidInput("You can only use this on your own linked account (leave `user` empty).")
        return mine
    return await linked_account(interaction)


async def resolve_memory_target(interaction: discord.Interaction, user: Optional[str]) -> str:
    """Like resolve_target, but a member may also name the bot they spawned (verified)."""
    if user and not is_admin(interaction):
        await linked_account(interaction)
        bot_name = await owned_bot(interaction.user.id)
        if bot_name and valid_user(user).lower() == bot_name.lower():
            return bot_name
    return await resolve_target(interaction, user)


# --------------------------------------------------------------------------- #
# Autocomplete
# --------------------------------------------------------------------------- #
def _choices(options: list[str], current: str) -> list[app_commands.Choice[str]]:
    cur = current.lower()
    hits = [o for o in options if cur in o.lower()]
    hits.sort(key=lambda o: (not o.lower().startswith(cur), o.lower()))
    return [app_commands.Choice(name=o[:100], value=o[:100]) for o in hits[:25]]


async def ac_users(interaction: discord.Interaction, current: str):
    if not is_allowed(interaction):
        return []
    return _choices([n for n, _ in users_cache.peek()], current)


async def ac_bot_users(interaction: discord.Interaction, current: str):
    if not is_allowed(interaction):
        return []
    users = users_cache.peek()
    bots = [n for n, is_bot in users if is_bot]
    return _choices(bots or [n for n, _ in users], current)


async def ac_rooms(interaction: discord.Interaction, current: str):
    if not is_allowed(interaction):
        return []
    return _choices(rooms_cache.peek(), current)


async def ac_free_rooms(interaction: discord.Interaction, current: str):
    if not is_allowed(interaction):
        return []
    return _choices(free_rooms_cache.peek(), current)


async def ac_ais(interaction: discord.Interaction, current: str):
    if not is_allowed(interaction):
        return []
    return _choices(ai_cache.peek(), current)


async def ac_resources(interaction: discord.Interaction, current: str):
    if not is_allowed(interaction):
        return []
    return _choices(list(RESOURCES), current)


_sites_cache: dict = {}  # room -> (monotonic time, rows)


async def ac_sites(interaction: discord.Interaction, current: str):
    """Construction sites of the room already typed in the `room` option."""
    if not is_allowed(interaction):
        return []
    room = str(getattr(interaction.namespace, "room", "") or "").strip().upper()
    if not ROOM_RE.fullmatch(room):
        return []
    ts, rows = _sites_cache.get(room, (float("-inf"), []))
    if time.monotonic() - ts > 10:
        try:
            rows = await asyncio.wait_for(cli.call(js_sites(room)), timeout=2.2) or []
            _sites_cache[room] = (time.monotonic(), rows)
        except (CliError, asyncio.TimeoutError):
            pass  # fall back to the stale list
    cur = current.lower()
    out = []
    for sid, stype, x, y, prog, total in rows:
        pct = int(100 * prog / total) if total else 0
        label = f"{stype} ({x},{y}) {pct}% · id …{sid[-6:]}"
        if cur in label.lower() or cur in sid.lower():
            out.append(app_commands.Choice(name=label[:100], value=sid[:100]))
    return out[:25]


# --------------------------------------------------------------------------- #
# Output and confirmation
# --------------------------------------------------------------------------- #
def render(result) -> tuple[str, Optional[discord.File]]:
    if result is None:
        return "✅ Done (no return value).", None
    if isinstance(result, str):
        text, lang = result, ""
        stripped = result.strip()
        if stripped[:1] in ("{", "["):
            with suppress(json.JSONDecodeError):
                text, lang = json.dumps(json.loads(stripped), indent=2, ensure_ascii=False), "json"
    else:
        text, lang = json.dumps(result, indent=2, ensure_ascii=False, default=str), "json"
    if len(text) > 1800:
        return "📎 Large result, sent as a file.", discord.File(
            io.BytesIO(text.encode()), filename="result." + ("json" if lang else "txt")
        )
    return f"```{lang}\n{text.replace('```', chr(39) * 3)}\n```", None


async def audit(interaction: discord.Interaction, what: str, ok: bool):
    log.info("%s (%s) ran: %s [%s]", interaction.user, interaction.user.id, what, "ok" if ok else "error")
    if not AUDIT_CHANNEL_ID:
        return
    channel = interaction.client.get_channel(AUDIT_CHANNEL_ID)
    if channel:
        with suppress(discord.HTTPException):
            await channel.send(
                f"{'✅' if ok else '❌'} <@{interaction.user.id}> → **{what}**",
                allowed_mentions=discord.AllowedMentions.none(),
            )


async def reply(interaction: discord.Interaction, content: str, file: Optional[discord.File] = None):
    kwargs = {"ephemeral": True}
    if file is not None:
        kwargs["file"] = file
    await interaction.followup.send(content, **kwargs)


async def run(interaction, expr: str, *, what: str, timeout: float = 30.0, invalidate=(), post=None, on_success=None):
    """Run the expression and reply (ephemeral) with the formatted result."""
    if not interaction.response.is_done():
        await interaction.response.defer(ephemeral=True, thinking=True)
    try:
        result = await cli.call(expr, timeout=timeout)
    except CliError as e:
        await audit(interaction, what, ok=False)
        await reply(interaction, f"❌ {e}")
        return
    for cache in invalidate:
        cache.invalidate()
    warning = None
    if on_success:
        try:
            maybe = on_success(result)
            if asyncio.iscoroutine(maybe):
                await maybe
        except (OSError, CliError, KeyError, TypeError) as e:
            log.error("Could not save bot/link records after '%s': %s", what, e)
            warning = ("⚠️ The command worked, but the bot could not save its ownership records. "
                       "Tell an admin (check the bot's logs and the permissions of the discord-bot folder).")
    if post:
        result = post(result)
    await audit(interaction, what, ok=True)
    text, file = render(result)
    await reply(interaction, text + (f"\n{warning}" if warning else ""), file)


class ConfirmView(discord.ui.View):
    def __init__(self, user_id: int):
        super().__init__(timeout=45)
        self.user_id, self.value = user_id, None

    async def interaction_check(self, interaction: discord.Interaction) -> bool:
        return interaction.user.id == self.user_id

    @discord.ui.button(label="Confirm", style=discord.ButtonStyle.danger)
    async def yes(self, interaction: discord.Interaction, button: discord.ui.Button):
        self.value = True
        await interaction.response.edit_message(content="⏳ Running...", view=None)
        self.stop()

    @discord.ui.button(label="Cancel", style=discord.ButtonStyle.secondary)
    async def no(self, interaction: discord.Interaction, button: discord.ui.Button):
        self.value = False
        await interaction.response.edit_message(content="Cancelled.", view=None)
        self.stop()


async def confirm(interaction: discord.Interaction, text: str) -> bool:
    view = ConfirmView(interaction.user.id)
    await interaction.response.send_message(f"⚠️ {text}", view=view, ephemeral=True)
    await view.wait()
    if view.value is None:
        with suppress(discord.HTTPException):
            await interaction.edit_original_response(content="Timed out, nothing was executed.", view=None)
    return view.value is True


# --------------------------------------------------------------------------- #
# /server
# --------------------------------------------------------------------------- #
HELP_OBJECTS = Literal["system", "utils", "bots", "map", "strongholds", "auth"]


class Server(BaseGroup, name="server", description="General Screeps server control", guild_only=True):
    @app_commands.command(name="info", description="Show how to connect to the private server")
    async def info(self, interaction: discord.Interaction):
        missing = [n for n, v in (("SERVER_HOST", SERVER_HOST), ("SERVER_PORT", SERVER_PORT),
                                  ("SERVER_PASSWORD", SERVER_PASSWORD)) if not v]
        if missing:
            await interaction.response.send_message(
                f"Not configured: set {', '.join(f'`{m}`' for m in missing)} in the bot's environment.",
                ephemeral=True)
            return
        await interaction.response.send_message(
            f"**Screeps private server**\n"
            f"Server: `{SERVER_HOST}`\n"
            f"Port: `{SERVER_PORT}`\n"
            f"Password: `{SERVER_PASSWORD}`",
            ephemeral=True)
        await audit(interaction, "server info", ok=True)

    @app_commands.command(name="pause", description="Pause the simulation (system.pauseSimulation)")
    @admin_only
    async def pause(self, interaction: discord.Interaction):
        await run(interaction, "system.pauseSimulation()", what="server pause")

    @app_commands.command(name="resume", description="Resume the simulation (system.resumeSimulation)")
    @admin_only
    async def resume(self, interaction: discord.Interaction):
        await run(interaction, "system.resumeSimulation()", what="server resume")

    @app_commands.command(name="tick", description="Show or change the tick duration")
    @app_commands.describe(ms="New duration in ms (admin only; empty = just show the current one)")
    async def tick(self, interaction: discord.Interaction, ms: Optional[app_commands.Range[int, 10, 60000]] = None):
        if ms is None:
            await run(interaction, "system.getTickDuration()", what="server tick (query)")
        else:
            await _admin_check(interaction)
            await run(interaction, f"system.setTickDuration({int(ms)})", what=f"server tick = {ms}ms",
                      post=lambda r: f"Tick set to {ms} ms (does not survive a restart; use config.yml).")

    @app_commands.command(name="message", description="Send a message to all connected players")
    @admin_only
    @app_commands.describe(text="Message text")
    async def message(self, interaction: discord.Interaction, text: app_commands.Range[str, 1, 300]):
        await run(interaction, f"system.sendServerMessage({q(text)})", what="server message")

    @app_commands.command(name="reload-config", description="Reload config.yml (utils.reloadConfig)")
    @admin_only
    async def reload_config(self, interaction: discord.Interaction):
        await run(interaction, "utils.reloadConfig()", what="server reload-config")

    @app_commands.command(name="socket", description="Show or change the socket update rate")
    @app_commands.describe(ms="New value in ms (admin only; empty = just show it)")
    async def socket(self, interaction: discord.Interaction, ms: Optional[app_commands.Range[int, 10, 10000]] = None):
        if ms is not None:
            await _admin_check(interaction)
        expr = "utils.getSocketUpdateRate()" if ms is None else f"utils.setSocketUpdateRate({int(ms)})"
        await run(interaction, expr, what="server socket")

    @app_commands.command(name="shard", description="Set the shard name (utils.setShardName)")
    @admin_only
    @app_commands.describe(name="Shard name")
    async def shard(self, interaction: discord.Interaction, name: app_commands.Range[str, 1, 32]):
        if not re.fullmatch(r"[A-Za-z0-9_\-]+", name):
            raise InvalidInput("Invalid shard name.")
        await run(interaction, f"utils.setShardName({q(name)})", what=f"server shard {name}")

    @app_commands.command(name="gcl-cpu", description="Turn GCL-based CPU scaling on/off (not persistent)")
    @admin_only
    @app_commands.describe(enable="Enable GCL-based CPU scaling?", max_cpu="Maximum CPU", base_cpu="Base CPU",
                           step_cpu="CPU added per GCL level")
    async def gcl_cpu(self, interaction: discord.Interaction, enable: bool,
                      max_cpu: Optional[app_commands.Range[int, 1, 10000]] = None,
                      base_cpu: Optional[app_commands.Range[int, 0, 10000]] = None,
                      step_cpu: Optional[app_commands.Range[int, 0, 10000]] = None):
        expr = js_enable_gcl_to_cpu(max_cpu, base_cpu, step_cpu) if enable else "utils.disableGCLToCPU()"
        await run(interaction, expr, what=f"server gcl-cpu enable={enable}")

    @app_commands.command(name="reset-data", description="WIPES world, users and configs (system.resetAllData)")
    @admin_only
    @app_commands.describe(confirmation="Type RESET to confirm")
    async def reset_data(self, interaction: discord.Interaction, confirmation: str):
        if confirmation != "RESET":
            await interaction.response.send_message("Type exactly `RESET` in the confirmation field.", ephemeral=True)
            return
        if await confirm(interaction, "This deletes **all** server data. There is no undo."):
            def revoke_all(_result):
                links.clear()
                owned_bots.clear()

            await run(interaction, "system.resetAllData()", what="server reset-data", timeout=120,
                      invalidate=ALL_CACHES, on_success=revoke_all,
                      post=lambda r: "Data wiped. All Discord↔Screeps links and bot records were revoked because the "
                                     "user database was reset. Restart the Screeps container to recreate the database.")

    @app_commands.command(name="help", description="Show the CLI help()")
    @app_commands.describe(topic="CLI object (empty = general list)")
    async def help(self, interaction: discord.Interaction, topic: Optional[HELP_OBJECTS] = None):
        await interaction.response.defer(ephemeral=True, thinking=True)
        try:
            text = await cli.raw(f"help({topic})" if topic else "help()")
        except CliError as e:
            await reply(interaction, f"❌ {e}")
            return
        out, file = render(text or "(no output)")
        await reply(interaction, out, file)


# --------------------------------------------------------------------------- #
# /user
# --------------------------------------------------------------------------- #
USER_FIELDS = Literal["gcl", "power", "money", "cpu"]


TOKEN_VALUE_RE = re.compile(r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}", re.IGNORECASE)
MASKED_TOKEN_RE = re.compile(r"(?:[0-9a-f]{8}|[*]{8})-([*]{4}-){3}[*]{12}", re.IGNORECASE)


async def token_target_id(interaction: discord.Interaction, user: Optional[str]) -> str:
    if user is None:
        info = await linked_account_info(interaction)
    else:
        if not is_admin(interaction):
            raise NotAdmin()
        username = await resolve_target(interaction, user)
        try:
            info = await cli.call(js_user_info(username))
        except CliError:
            raise InvalidInput("Could not verify the requested Screeps account.") from None
    return str(info["_id"])


async def token_request(interaction: discord.Interaction, expression: str, action: str):
    try:
        return await cli.call(expression)
    except CliError:
        await audit(interaction, action, ok=False)
        raise InvalidInput("The token operation failed. Check your token list before retrying.") from None


async def issue_token_reply(interaction: discord.Interaction, token, action: str):
    if not isinstance(token, str) or not TOKEN_VALUE_RE.fullmatch(token):
        await audit(interaction, action, ok=False)
        raise InvalidInput("Could not confirm token creation. Check your token list before retrying.")
    try:
        await reply(interaction, f"Copy your new token now. The value is shown only once:\n`{token}`")
    except discord.HTTPException:
        await audit(interaction, action, ok=False)
        raise InvalidInput("The token was created, but the private response failed. "
                           "Find it in your token list, revoke it, and create a replacement.") from None
    await audit(interaction, action, ok=True)


class TokenCommands(BaseGroup, name="token", description="Manage Screeps API tokens"):
    @app_commands.command(name="create", description="Create a read or write API token")
    @app_commands.describe(profile="Token permissions", name="Optional token name",
                           user="Another player (admin only)")
    async def create(self, interaction: discord.Interaction, profile: Literal["read", "write"],
                     name: Optional[app_commands.Range[str, 1, 80]] = None, user: Optional[str] = None):
        await interaction.response.defer(ephemeral=True, thinking=True)
        account_id = await token_target_id(interaction, user)
        action = "user token create"
        result = await token_request(
            interaction, f"tokenHelper.create({q(account_id)},{q(profile)},{q(name)})", action
        )
        token = result.get("token") if isinstance(result, dict) and result.get("ok") is True else None
        await issue_token_reply(interaction, token, action)

    @app_commands.command(name="list", description="List tokens with masked values")
    @app_commands.describe(user="Another player (admin only)")
    async def list(self, interaction: discord.Interaction, user: Optional[str] = None):
        await interaction.response.defer(ephemeral=True, thinking=True)
        account_id = await token_target_id(interaction, user)
        action = "user token list"
        result = await token_request(interaction, f"tokenHelper.list({q(account_id)})", action)
        records = result.get("tokens") if isinstance(result, dict) and result.get("ok") is True else None
        rows = []
        if isinstance(records, list):
            for item in records:
                if not isinstance(item, dict) or not isinstance(item.get("id"), str):
                    break
                masked = item.get("token")
                if not isinstance(masked, str) or not MASKED_TOKEN_RE.fullmatch(masked):
                    break
                rows.append({
                    "id": item["id"], "token": masked, "profile": item.get("profile"), "name": item.get("name")
                })
        if not isinstance(records, list) or len(rows) != len(records):
            await audit(interaction, action, ok=False)
            raise InvalidInput("Could not retrieve your token list.")
        await audit(interaction, action, ok=True)
        text, file = render(rows) if rows else ("No tokens found.", None)
        await reply(interaction, text, file)

    @app_commands.command(name="revoke", description="Revoke one API token by its ID")
    @app_commands.describe(id="Token ID from the token list", user="Another player (admin only)")
    async def revoke(self, interaction: discord.Interaction, id: app_commands.Range[str, 1, 100],
                     user: Optional[str] = None):
        await interaction.response.defer(ephemeral=True, thinking=True)
        account_id = await token_target_id(interaction, user)
        action = "user token revoke"
        result = await token_request(interaction, f"tokenHelper.revoke({q(account_id)},{q(id)})", action)
        ok = isinstance(result, dict) and result.get("ok") is True
        await audit(interaction, action, ok=ok)
        if not ok:
            if isinstance(result, dict) and result.get("error") == "token_not_found":
                raise InvalidInput("No token with that ID belongs to the selected account.")
            raise InvalidInput("Could not confirm revocation. Check your token list before retrying.")
        await reply(interaction, "Token revoked.")

    @app_commands.command(name="full", description="Create a full-access API token (admin only)")
    @admin_only
    @app_commands.describe(user="Target username (empty = your linked account)")
    @app_commands.autocomplete(user=ac_users)
    async def full(self, interaction: discord.Interaction, user: Optional[str] = None):
        await interaction.response.defer(ephemeral=True, thinking=True)
        username = await resolve_target(interaction, user)
        action = "user token full"
        token = await token_request(interaction, js_create_token(username), action)
        await issue_token_reply(interaction, token, action)


class User(BaseGroup, name="user", description="Manage server players", guild_only=True):
    token = TokenCommands()

    @app_commands.command(name="list", description="List the server's users")
    async def list(self, interaction: discord.Interaction):
        await interaction.response.defer(ephemeral=True, thinking=True)
        users_cache.invalidate()
        await users_cache.refresh()
        users = users_cache.value
        lines = [f"{'🤖' if is_bot else '👤'} {name}" for name, is_bot in users]
        text, file = render("\n".join(lines) or "(no users)")
        await reply(interaction, f"**{len(users)} user(s)**\n{text}", file)

    @app_commands.command(name="info", description="Show a user's data (without password/hash)")
    @app_commands.describe(user="Username")
    @app_commands.autocomplete(user=ac_users)
    async def info(self, interaction: discord.Interaction, user: str):
        await run(interaction, js_user_info(valid_user(user)), what=f"user info {user}")

    @app_commands.command(name="password", description="Set the login password of your linked Screeps account")
    @app_commands.describe(password="New password (the reply is only visible to you)",
                           user="Another user (admin only; empty = your own linked account)")
    @app_commands.autocomplete(user=ac_users)
    async def password(self, interaction: discord.Interaction, password: app_commands.Range[str, 4, 128],
                       user: Optional[str] = None):
        name = await resolve_target(interaction, user)
        await run(interaction, js_set_password(name, password),
                  what=f"user password {name} (value hidden)",
                  post=lambda r: f"Password for `{name}` updated.")

    @app_commands.command(name="cpu", description="Show or change a user's CPU limit")
    @app_commands.describe(user="Username", value="New limit (admin only; empty = just show it)")
    @app_commands.autocomplete(user=ac_users)
    async def cpu(self, interaction: discord.Interaction, user: str,
                  value: Optional[app_commands.Range[int, 0, 10000]] = None):
        name = valid_user(user)
        if value is not None:
            await _admin_check(interaction)
        expr = f"utils.getCPULimit({q(name)})" if value is None else f"utils.setCPULimit({q(name)},{int(value)})"
        await run(interaction, expr, what=f"user cpu {user}")

    @app_commands.command(name="set", description="Change gcl, power, money or cpu directly in the database")
    @admin_only
    @app_commands.describe(user="Username", field="Field to change", value="New value")
    @app_commands.autocomplete(user=ac_users)
    async def set(self, interaction: discord.Interaction, user: str, field: USER_FIELDS,
                  value: app_commands.Range[int, 0, 9007199254740991]):
        await run(interaction, js_user_set(valid_user(user), field, value),
                  what=f"user set {user} {field}={value}")

    @app_commands.command(name="memory", description="Show the Memory of your linked Screeps account")
    @app_commands.describe(user="Your own bot, or any user if you are an admin (empty = your linked account)")
    @app_commands.autocomplete(user=ac_users)
    async def memory(self, interaction: discord.Interaction, user: Optional[str] = None):
        name = await resolve_memory_target(interaction, user)
        await run(interaction, js_user_memory(name), what=f"user memory {name}", timeout=60)



# --------------------------------------------------------------------------- #
# /bot
# --------------------------------------------------------------------------- #
_spawn_locks: dict[int, asyncio.Lock] = {}


class Bot(BaseGroup, name="bot", description="Server NPC bots", guild_only=True):
    @app_commands.command(name="list", description="List the available bot AIs and the bots in the world")
    async def list(self, interaction: discord.Interaction):
        await interaction.response.defer(ephemeral=True, thinking=True)
        for c in (ai_cache, users_cache):
            c.invalidate()
            await c.refresh()
        spawned = [n for n, is_bot in users_cache.value if is_bot]
        body = "Available AIs:\n" + ("\n".join(f"- {n}" for n in ai_cache.value) or "(none)")
        body += "\n\nBots in the world:\n" + ("\n".join(f"- {n}" for n in spawned) or "(none)")
        text, file = render(body)
        await reply(interaction, text, file)

    @app_commands.command(name="spawn", description="Spawn an NPC bot in a free room")
    @app_commands.describe(ai="Bot AI", room="Room with a free controller", x="Spawn X position (optional)",
                           y="Spawn Y position (optional)",
                           username="Bot player name (admin only; members always get <your user>_bot)")
    @app_commands.autocomplete(ai=ac_ais, room=ac_free_rooms)
    async def spawn(self, interaction: discord.Interaction, ai: str, room: str,
                    x: Optional[app_commands.Range[int, 1, 48]] = None,
                    y: Optional[app_commands.Range[int, 1, 48]] = None,
                    username: Optional[str] = None):
        ai_name, room_name = valid_ai(ai), valid_room(room)
        if is_admin(interaction):
            name = valid_user(username) if username else None
            await run(interaction, js_bots_spawn(ai_name, room_name, x, y, name),
                      what=f"bot spawn {ai} in {room}", timeout=60, invalidate=(users_cache, free_rooms_cache))
            return
        # Members: exactly one bot, always named <linked user>_bot, only in a free room.
        if username:
            raise InvalidInput("Members can't choose the bot name; it is always `<your user>_bot`.")
        discord_id = interaction.user.id
        bot_name = own_bot_name(await linked_account(interaction))
        await interaction.response.defer(ephemeral=True, thinking=True)
        lock = _spawn_locks.setdefault(discord_id, asyncio.Lock())
        async with lock:  # no double spawn from two quick commands
            async def record_bot(_result):  # remember the account's database _id, not just its name
                info = await cli.call(js_user_info(bot_name))
                owned_bots.set(discord_id, bot_name, info["_id"])

            existing = await owned_bot(discord_id)
            if existing:
                raise InvalidInput(f"You already have a bot (`{existing}`). Remove it with `/bot remove` first.")
            try:
                if await user_exists(bot_name):
                    raise InvalidInput(f"The name `{bot_name}` is already used by another account. Ask an admin.")
                if not await cli.call(js_room_free(room_name)):
                    raise InvalidInput(f"`{room_name}` is not a free room (no controller, or already owned).")
            except CliError as e:
                raise InvalidInput(f"Could not check the room/your bot: {e}") from e
            await run(interaction, js_bots_spawn(ai_name, room_name, x, y, bot_name),
                      what=f"bot spawn {ai} in {room} as {bot_name}", timeout=60,
                      invalidate=(users_cache, free_rooms_cache),
                      on_success=record_bot)

    @app_commands.command(name="reload", description="Reload a bot AI's code")
    @admin_only
    @app_commands.describe(ai="Bot AI")
    @app_commands.autocomplete(ai=ac_ais)
    async def reload(self, interaction: discord.Interaction, ai: str):
        await run(interaction, f"bots.reload({q(valid_ai(ai))})", what=f"bot reload {ai}")

    @app_commands.command(name="remove", description="Remove a bot (members: only their own bot)")
    @app_commands.describe(user="Bot to remove")
    @app_commands.autocomplete(user=ac_bot_users)
    async def remove(self, interaction: discord.Interaction, user: str):
        name = valid_user(user)
        if is_admin(interaction):
            try:
                info = await cli.call(js_user_info(name))
            except CliError as e:
                raise InvalidInput(f"{e}") from e
            if not info.get("bot"):
                raise InvalidInput(f"`{name}` is not a bot account.")
        else:
            await linked_account(interaction)
            mine = await owned_bot(interaction.user.id)
            if not mine:
                raise InvalidInput("You don't have a bot.")
            if name.lower() != mine.lower():
                raise InvalidInput(f"You can only remove your own bot (`{mine}`).")
            name = mine
        if await confirm(interaction, f"Remove user `{name}` and all of its code?"):
            await run(interaction, f"bots.removeUser({q(name)})", what=f"bot remove {name}",
                      invalidate=(users_cache, free_rooms_cache),
                      on_success=lambda r: owned_bots.drop_name(name))

    @app_commands.command(name="remove-all", description="Remove ALL bots (utils.removeBots)")
    @admin_only
    async def remove_all(self, interaction: discord.Interaction):
        if await confirm(interaction, "Remove **all** bots from the server?"):
            await run(interaction, "utils.removeBots()", what="bot remove-all",
                      invalidate=(users_cache, free_rooms_cache),
                      on_success=lambda r: owned_bots.clear())


# --------------------------------------------------------------------------- #
# /map
# --------------------------------------------------------------------------- #
class Map(AdminGroup, name="map", description="World map and rooms", guild_only=True):
    @app_commands.command(name="generate", description="Generate a room (map.generateRoom)")
    @app_commands.describe(room="Room name", sources="Number of sources", terrain="terrainType (optional)")
    @app_commands.autocomplete(room=ac_rooms)
    async def generate(self, interaction: discord.Interaction, room: str,
                       sources: app_commands.Range[int, 1, 4] = 2,
                       terrain: Optional[app_commands.Range[int, 0, 20]] = None):
        opts = {"sources": int(sources)}
        if terrain is not None:
            opts["terrainType"] = int(terrain)
        await run(interaction, f"map.generateRoom({q(valid_room(room))},{q(opts)})", what=f"map generate {room}",
                  invalidate=(rooms_cache, free_rooms_cache))

    @app_commands.command(name="open", description="Open a room (map.openRoom)")
    @app_commands.describe(room="Room name", minutes="Closes by itself after N minutes (optional)")
    @app_commands.autocomplete(room=ac_rooms)
    async def open(self, interaction: discord.Interaction, room: str,
                   minutes: Optional[app_commands.Range[int, 1, 100000]] = None):
        name = valid_room(room)
        expr = f"map.openRoom({q(name)})" if minutes is None else f"map.openRoom({q(name)},Date.now()+{int(minutes) * 60000})"
        await run(interaction, expr, what=f"map open {name}")

    @app_commands.command(name="close", description="Close a room (map.closeRoom)")
    @app_commands.describe(room="Room name")
    @app_commands.autocomplete(room=ac_rooms)
    async def close(self, interaction: discord.Interaction, room: str):
        await run(interaction, f"map.closeRoom({q(valid_room(room))})", what=f"map close {room}")

    @app_commands.command(name="remove", description="Remove a room from the map (map.removeRoom)")
    @app_commands.describe(room="Room name")
    @app_commands.autocomplete(room=ac_rooms)
    async def remove(self, interaction: discord.Interaction, room: str):
        name = valid_room(room)
        if await confirm(interaction, f"Remove room `{name}` from the map?"):
            await run(interaction, f"map.removeRoom({q(name)})", what=f"map remove {name}",
                      invalidate=(rooms_cache, free_rooms_cache))

    @app_commands.command(name="update-terrain", description="Recompute terrain data (map.updateTerrainData)")
    async def update_terrain(self, interaction: discord.Interaction):
        await run(interaction, "map.updateTerrainData()", what="map update-terrain", timeout=120)

    @app_commands.command(name="update-images", description="Regenerate map images (one room or all)")
    @app_commands.describe(room="Specific room (empty = all)")
    @app_commands.autocomplete(room=ac_rooms)
    async def update_images(self, interaction: discord.Interaction, room: Optional[str] = None):
        expr = js_update_all_images() if room is None else f"map.updateRoomImageAssets({q(valid_room(room))})"
        await run(interaction, expr, what=f"map update-images {room or 'all'}", timeout=180)

    @app_commands.command(name="import", description="Import a map by URL/ID (utils.importMap)")
    @app_commands.describe(source="URL, maps.screepspl.us ID or random_WxH")
    async def import_(self, interaction: discord.Interaction, source: app_commands.Range[str, 1, 300]):
        if await confirm(interaction, f"Import map `{source}`? This replaces the world and pauses the simulation."):
            await run(interaction, f"utils.importMap({q(source)})", what=f"map import {source}", timeout=300,
                      invalidate=ALL_CACHES)

    @app_commands.command(name="npc-terminals", description="Add or remove NPC terminals")
    @app_commands.describe(action="What to do", interval="Room interval (only when adding; default 10)")
    async def npc_terminals(self, interaction: discord.Interaction, action: Literal["add", "remove"],
                            interval: Optional[app_commands.Range[int, 1, 50]] = None):
        if action == "remove":
            expr = "utils.removeNPCTerminals()"
        else:
            expr = "utils.addNPCTerminals(%s)" % ("" if interval is None else int(interval))
        await run(interaction, expr, what=f"map npc-terminals {action}")

# --------------------------------------------------------------------------- #
# /link  (Discord user <-> Screeps user, 1:1)
# --------------------------------------------------------------------------- #
class Link(BaseGroup, name="link", description="Link Discord users to Screeps users (1:1)", guild_only=True):
    @app_commands.command(name="set", description="Link a Discord user to a Screeps user")
    @admin_only
    @app_commands.describe(discord_user="Discord user", screeps_user="Screeps username")
    @app_commands.autocomplete(screeps_user=ac_users)
    async def set(self, interaction: discord.Interaction, discord_user: discord.Member, screeps_user: str):
        await interaction.response.defer(ephemeral=True, thinking=True)
        try:
            info = await cli.call(js_user_info(valid_user(screeps_user)))
        except CliError as e:
            await reply(interaction, f"❌ {e}")
            return
        name = str((info or {}).get("username") or screeps_user)  # canonical spelling from the database
        if (info or {}).get("bot") or owned_bots.owner_of(name):
            raise InvalidInput(f"`{name}` is a bot account and can't be linked to a Discord user.")
        links.set(discord_user.id, name, (info or {})["_id"])
        await audit(interaction, f"link set <@{discord_user.id}> = {name}", ok=True)
        await reply(interaction, f"✅ Linked <@{discord_user.id}> ↔ `{name}`.")

    @app_commands.command(name="remove", description="Remove a link (give the Discord user or the Screeps user)")
    @admin_only
    @app_commands.describe(discord_user="Discord user", screeps_user="Screeps username (use this if the person left Discord)")
    @app_commands.autocomplete(screeps_user=ac_users)
    async def remove(self, interaction: discord.Interaction, discord_user: Optional[discord.Member] = None,
                     screeps_user: Optional[str] = None):
        if bool(discord_user) == bool(screeps_user):
            raise InvalidInput("Give exactly one of `discord_user` or `screeps_user`.")
        did = discord_user.id if discord_user else links.owner_of(valid_user(screeps_user))
        removed = links.remove(did) if did else None
        if not removed:
            raise InvalidInput("No such link.")
        orphan = owned_bots.get(did)
        owned_bots.remove(did)  # revoke bot ownership too; the bot account itself is NOT deleted
        await audit(interaction, f"link remove <@{did}> = {removed}", ok=True)
        note = (f"\nTheir bot `{orphan}` still exists but no longer has an owner; remove it with `/bot remove` if needed."
                if orphan else "")
        await interaction.response.send_message(f"✅ Removed link <@{did}> ↔ `{removed}`.{note}", ephemeral=True)

    @app_commands.command(name="list", description="Show all links and the Screeps users that have no link")
    @admin_only
    async def list(self, interaction: discord.Interaction):
        await interaction.response.defer(ephemeral=True, thinking=True)
        users_cache.invalidate()
        await users_cache.refresh()
        names = links.names()
        linked = {n.lower() for n in names.values()}
        pairs = [f"<@{d}> ↔ `{n}`" for d, n in sorted(names.items(), key=lambda kv: kv[1].lower())]
        free = [f"`{n}`" for n, is_bot in users_cache.value if not is_bot and n.lower() not in linked]
        text = (f"**Linked ({len(pairs)})**\n" + ("\n".join(pairs) or "(none)")
                + f"\n\n**Screeps users without a link ({len(free)})**\n" + (", ".join(free) or "(none)"))
        await reply(interaction, text if len(text) <= 1900 else text[:1900] + "…")

    @app_commands.command(name="me", description="Show which Screeps user you are linked to")
    async def me(self, interaction: discord.Interaction):
        name = links.get(interaction.user.id)
        msg = f"You are linked to `{name}`." if name else "You are not linked yet. Ask an admin to run `/link set`."
        await interaction.response.send_message(msg, ephemeral=True)


# --------------------------------------------------------------------------- #
# /room, /cli and /status
# --------------------------------------------------------------------------- #
class Room(BaseGroup, name="room", description="Room queries", guild_only=True):
    @app_commands.command(name="info", description="Summary of a room's objects and controller")
    @app_commands.describe(room="Room name")
    @app_commands.autocomplete(room=ac_rooms)
    async def info(self, interaction: discord.Interaction, room: str):
        await run(interaction, js_room_info(valid_room(room)), what=f"room info {room}")

    @app_commands.command(name="storage-add", description="Add a resource to a room's storage (or terminal)")
    @app_commands.describe(room="Room name", resource="Resource to add", amount="Amount to add",
                           structure="Where to add it (default: storage)")
    @app_commands.autocomplete(room=ac_rooms, resource=ac_resources)
    async def storage_add(self, interaction: discord.Interaction, room: str, resource: str,
                          amount: app_commands.Range[int, 1, 1000000],
                          structure: Literal["storage", "terminal"] = "storage"):
        name, res = valid_room(room), valid_resource(resource)
        await interaction.response.defer(ephemeral=True, thinking=True)
        await ensure_room_access(interaction, name)
        await run(interaction, js_store_change(name, structure, res, int(amount)),
                  what=f"room storage-add {name} {structure} +{amount} {res}")

    @app_commands.command(name="storage-remove", description="Remove a resource from a room's storage (or terminal)")
    @app_commands.describe(room="Room name", resource="Resource to remove",
                           amount="Amount to remove (more than available = remove it all)",
                           structure="Where to remove it from (default: storage)")
    @app_commands.autocomplete(room=ac_rooms, resource=ac_resources)
    async def storage_remove(self, interaction: discord.Interaction, room: str, resource: str,
                             amount: app_commands.Range[int, 1, 1000000],
                             structure: Literal["storage", "terminal"] = "storage"):
        name, res = valid_room(room), valid_resource(resource)
        await interaction.response.defer(ephemeral=True, thinking=True)
        await ensure_room_access(interaction, name)
        await run(interaction, js_store_change(name, structure, res, -int(amount)),
                  what=f"room storage-remove {name} {structure} -{amount} {res}")

    @app_commands.command(name="site-finish",
                          description="Leave construction sites 1 progress short of done (any builder finishes them)")
    @app_commands.describe(room="Room name", site="Construction site (empty = all sites in the room)")
    @app_commands.autocomplete(room=ac_rooms, site=ac_sites)
    async def site_finish(self, interaction: discord.Interaction, room: str, site: Optional[str] = None):
        name = valid_room(room)
        sid = valid_site_id(site) if site else None
        await interaction.response.defer(ephemeral=True, thinking=True)
        await ensure_room_access(interaction, name)
        _sites_cache.pop(name, None)
        await run(interaction, js_finish_sites(name, sid), what=f"room site-finish {name} {sid or 'all'}",
                  post=lambda r: {"note": "A creep with WORK and some energy within range 3 completes each site on its next build.",
                                  "sites": r})


class Invader(BaseGroup, name="invader", description="Spawn NPC invaders and strongholds for testing", guild_only=True):
    @app_commands.command(name="spawn", description="Spawn invaders at a room edge (members: only in their own rooms)")
    @app_commands.describe(room="Room to attack", role="melee, ranged, healer, or a mixed squad",
                           count="How many invaders (default 1)", size="small = early game, big = RCL 4+ (default small)",
                           boosted="Give them boosted body parts (default no)",
                           edge="Which room edge they appear on (default random)")
    @app_commands.autocomplete(room=ac_rooms)
    async def spawn(self, interaction: discord.Interaction, room: str,
                    role: Literal["melee", "ranged", "healer", "squad"] = "melee",
                    count: app_commands.Range[int, 1, 5] = 1,
                    size: Literal["small", "big"] = "small",
                    boosted: bool = False,
                    edge: Literal["random", "top", "bottom", "left", "right"] = "random"):
        name = valid_room(room)
        await interaction.response.defer(ephemeral=True, thinking=True)
        await ensure_room_access(interaction, name)
        admin = is_admin(interaction)
        expr = js_invader_spawn(name, size, role, int(count), bool(boosted), edge,
                                INVADER_LIMIT_ADMIN if admin else INVADER_LIMIT_MEMBER, check_hostiles=not admin)
        await run(interaction, expr, what=f"invader spawn {name} {size} {role} x{count}{' boosted' if boosted else ''} {edge}")

    @app_commands.command(name="list", description="List the invaders currently in a room")
    @app_commands.describe(room="Room name")
    @app_commands.autocomplete(room=ac_rooms)
    async def list_(self, interaction: discord.Interaction, room: str):
        await run(interaction, js_invader_list(valid_room(room)), what=f"invader list {room}")

    @app_commands.command(name="clear", description="Remove every invader from a room (members: only their own rooms)")
    @app_commands.describe(room="Room name")
    @app_commands.autocomplete(room=ac_rooms)
    async def clear(self, interaction: discord.Interaction, room: str):
        name = valid_room(room)
        await interaction.response.defer(ephemeral=True, thinking=True)
        await ensure_room_access(interaction, name)
        await run(interaction, js_invader_clear(name), what=f"invader clear {name}")

    @app_commands.command(name="raid", description="Trigger the server's natural invader raid generator now")
    @admin_only
    async def raid(self, interaction: discord.Interaction):
        await run(interaction, "system.runCronjob('genInvaders')", what="invader raid")

    @app_commands.command(name="stronghold", description="Place an NPC Stronghold (Invader Core) in a free room")
    @admin_only
    @app_commands.describe(room="Room without an owner", level="Stronghold level 1-5",
                           deploy_ticks="Ticks until it deploys and becomes attackable (default 100)")
    @app_commands.autocomplete(room=ac_free_rooms)
    async def stronghold(self, interaction: discord.Interaction, room: str,
                         level: app_commands.Range[int, 1, 5] = 1,
                         deploy_ticks: app_commands.Range[int, 1, 5000] = 100):
        name = valid_room(room)
        await run(interaction, js_stronghold_spawn(name, int(level), int(deploy_ticks)),
                  what=f"invader stronghold {name} L{level}", invalidate=(free_rooms_cache,))

    @app_commands.command(name="stronghold-remove", description="Remove a Stronghold and free its room")
    @admin_only
    @app_commands.describe(room="Room that has the Stronghold")
    @app_commands.autocomplete(room=ac_rooms)
    async def stronghold_remove(self, interaction: discord.Interaction, room: str):
        name = valid_room(room)
        await run(interaction, js_stronghold_remove(name), what=f"invader stronghold-remove {name}",
                  invalidate=(free_rooms_cache,))


class Cli(AdminGroup, name="cli", description="Direct CLI access (advanced)", guild_only=True):
    @app_commands.command(name="raw", description="Run arbitrary JavaScript in the CLI (dangerous)")
    @app_commands.describe(code="One-line JS code")
    async def raw(self, interaction: discord.Interaction, code: app_commands.Range[str, 1, 1000]):
        if not ENABLE_RAW_CLI:
            await interaction.response.send_message("Disabled. Set `ENABLE_RAW_CLI=true` to use it.", ephemeral=True)
            return
        if not await confirm(interaction, f"Run in the CLI:\n```js\n{code[:900]}\n```"):
            return
        try:
            text = await cli.raw(code)
        except CliError as e:
            await audit(interaction, "cli raw", ok=False)
            await reply(interaction, f"❌ {e}")
            return
        await audit(interaction, f"cli raw: {code[:150]}", ok=True)
        out, file = render(text or "(no output)")
        await reply(interaction, out, file)


@app_commands.command(name="status", description="Server summary (tick, users, rooms)")
@app_commands.guild_only()
@app_commands.check(check_allowed)
async def status_command(interaction: discord.Interaction):
    await run(interaction, js_status(), what="status")


# --------------------------------------------------------------------------- #
# Client
# --------------------------------------------------------------------------- #
class ScreepsBot(discord.Client):
    def __init__(self):
        super().__init__(intents=discord.Intents.default())
        self.tree = app_commands.CommandTree(self)

    async def setup_hook(self):
        register_commands(self.tree)
        guild = discord.Object(id=GUILD_ID)
        self.tree.copy_global_to(guild=guild)
        await self.tree.sync(guild=guild)
        asyncio.get_running_loop().create_task(self._warmup())

    async def _warmup(self):
        await migrate_legacy_ids()
        for cache in ALL_CACHES:
            await cache.refresh()
        log.info("Autocomplete caches loaded.")

    async def on_ready(self):
        log.info("Logged in as %s", self.user)


def register_commands(tree: app_commands.CommandTree):
    for group in (Server(), User(), Bot(), Map(), Room(), Invader(), Link(), Cli()):
        tree.add_command(group)
    tree.add_command(status_command)


client = ScreepsBot()


@client.tree.error
async def on_command_error(interaction: discord.Interaction, error: app_commands.AppCommandError):
    original = getattr(error, "original", error)
    if isinstance(error, RateLimited):
        msg = f"⏳ {error}"
    elif isinstance(error, NotAdmin):
        msg = ("⛔ Admin only." if ADMIN_USER_IDS
               else "⛔ Admin only. No admins are configured (set `ADMIN_USER_IDS`).")
    elif isinstance(error, app_commands.CheckFailure):
        msg = "⛔ This bot only works on its configured Discord server."
    elif isinstance(original, InvalidInput):
        msg = f"⚠️ {original}"
    else:
        log.exception("Command error", exc_info=error)
        msg = f"❌ Unexpected error: {original}"
    with suppress(discord.HTTPException):
        if interaction.response.is_done():
            await interaction.followup.send(msg, ephemeral=True)
        else:
            await interaction.response.send_message(msg, ephemeral=True)


if __name__ == "__main__":
    client.run(DISCORD_TOKEN, log_handler=None)
