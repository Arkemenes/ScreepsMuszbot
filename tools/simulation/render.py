#!/usr/bin/env python3
"""Render the self-contained replay without loading the engine, bot or database."""
import argparse
import json
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont


def render(replay_path, output_path, fps=5):
    if not 1 <= fps <= 30:
        raise ValueError("fps must be 1..30")
    replay = json.loads(Path(replay_path).read_text(encoding="utf-8"))
    if replay.get("schemaVersion") != 1:
        raise ValueError("Unsupported replay schema")
    rooms, states = replay["rooms"], replay["frames"]
    if not 1 <= len(rooms) <= 4 or not 1 <= len(states) <= 500:
        raise ValueError("Renderer supports 1..4 rooms and 1..500 frames")
    if any(len(room["terrain"]) != 2500 for room in rooms):
        raise ValueError("Invalid room terrain")
    cell, pad, top, panel = 10, 24, 112, 524
    cols = min(2, len(rooms))
    rows = (len(rooms) + cols - 1) // cols
    width, height = cols * panel + pad, rows * 548 + top + 64
    if width * height * len(states) > 120_000_000:
        raise ValueError("Replay exceeds the P0 in-memory GIF budget; export a shorter run")
    font = ImageFont.load_default(size=18)
    small = ImageFont.load_default(size=14)
    frames = []
    for state in states:
        canvas = Image.new("RGB", (width, height), "#0c1523")
        draw = ImageDraw.Draw(canvas)
        cmd_name = (replay.get("command") or {}).get("name")
        if not cmd_name and replay.get("commands"):
            cmd_name = f"console: {replay['commands'][0]['expression'][:25]}"
        elif not cmd_name:
            cmd_name = replay.get("botKind", "simulation")

        draw.text((pad, 16), "SCREEPS  /  OFFICIAL ENGINE LAB", font=font, fill="#eaf0f8")
        draw.text((pad, 44), f"Tick {state['tick']}  |  {cmd_name}  |  {replay.get('botKind', 'lab')}", font=small, fill="#9bb0c9")
        for index, room in enumerate(rooms):
            x0 = pad + (index % cols) * panel
            y0 = top + (index // cols) * 548
            draw.text((x0, y0 - 28), room["room"], font=font, fill="#65dbb4")
            for tile, code in enumerate(room["terrain"]):
                x, y = x0 + tile % 50 * cell, y0 + tile // 50 * cell
                if code == "1":
                    color = "#3d4d64"
                elif code == "2":
                    color = "#243825"
                else:
                    color = "#182a3a"
                draw.rectangle((x, y, x + cell - 1, y + cell - 1), fill=color)

            # Draw static / background structures first
            for obj in state["objects"]:
                if obj.get("room") != room["room"]:
                    continue
                otype = obj.get("type")
                x = x0 + obj["x"] * cell + cell // 2
                y = y0 + obj["y"] * cell + cell // 2

                if otype == "road":
                    draw.rectangle((x - 1, y - 1, x + 1, y + 1), fill="#4a5b6d")
                elif otype == "rampart":
                    draw.rectangle((x - 4, y - 4, x + 4, y + 4), outline="#40c040", width=1)
                elif otype == "constructedWall":
                    draw.rectangle((x - 4, y - 4, x + 4, y + 4), fill="#505a66", outline="#303840")
                elif otype == "extension":
                    draw.ellipse((x - 3, y - 3, x + 3, y + 3), fill="#ffe650")
                elif otype == "link":
                    draw.polygon([(x, y - 4), (x + 4, y), (x, y + 4), (x - 4, y)], fill="#ffee77", outline="#ffffff")
                elif otype == "tower":
                    draw.rectangle((x - 5, y - 5, x + 5, y + 5), fill="#ff7040", outline="#ffffff")
                elif otype in ("storage", "terminal"):
                    draw.rectangle((x - 6, y - 6, x + 6, y + 6), fill="#40a0ff", outline="#ffffff")
                    store_energy = (obj.get("store") or {}).get("energy", 0)
                    if store_energy > 0:
                        draw.text((x + 8, y - 8), f"{store_energy//1000}k", font=small, fill="#40a0ff")
                elif otype == "ruin":
                    draw.rectangle((x - 6, y - 6, x + 6, y + 6), fill="#803020", outline="#ff5030")
                    store_energy = (obj.get("store") or {}).get("energy", 0)
                    draw.text((x + 8, y - 8), f"Ruin:{store_energy//1000}k", font=small, fill="#ff5030")
                elif otype == "constructionSite":
                    st = obj.get("structureType", "site")
                    draw.rectangle((x - 5, y - 5, x + 5, y + 5), outline="#ffff50", width=1)
                    draw.text((x + 8, y - 8), f"site:{st[:4]}", font=small, fill="#ffff50")
                elif otype in ("energy", "resource"):
                    amount = obj.get("energy") or obj.get("amount") or 0
                    draw.ellipse((x - 4, y - 4, x + 4, y + 4), fill="#ffe650", outline="#ffffff")
                    if amount >= 1000:
                        draw.text((x + 6, y - 6), f"{amount//1000}k", font=small, fill="#ffe650")
                elif otype == "spawn":
                    draw.ellipse((x - 7, y - 7, x + 7, y + 7), fill="#ffe650", outline="#ffffff", width=2)
                    draw.text((x - 4, y - 6), "S", font=small, fill="#182a3a")
                elif otype == "controller":
                    lvl = obj.get("level", 0)
                    draw.ellipse((x - 6, y - 6, x + 6, y + 6), fill="#50d0ff", outline="#ffffff")
                    draw.text((x + 8, y - 8), f"RCL{lvl}", font=small, fill="#50d0ff")
                elif otype == "source":
                    draw.ellipse((x - 6, y - 6, x + 6, y + 6), fill="#fff050", outline="#ffffff")
                    draw.text((x + 8, y - 8), "Source", font=small, fill="#fff050")
                elif otype == "mineral":
                    draw.ellipse((x - 5, y - 5, x + 5, y + 5), fill="#60e0d0", outline="#ffffff")
                    draw.text((x + 8, y - 8), obj.get("mineralType", "Mineral"), font=small, fill="#60e0d0")

            # Draw creeps and dynamic objects on top
            for obj in state["objects"]:
                if obj.get("room") != room["room"]:
                    continue
                otype = obj.get("type")
                x = x0 + obj["x"] * cell + cell // 2
                y = y0 + obj["y"] * cell + cell // 2

                if otype in ("creep", "powerCreep"):
                    is_pc = otype == "powerCreep"
                    fill_col = "#ff4040" if is_pc else "#f4cd76"
                    draw.ellipse((x - 5, y - 5, x + 5, y + 5), fill=fill_col, outline="white")
                    name = obj.get("name", otype)
                    draw.text((x + 8, y - 14), name[:12], font=small, fill=fill_col)

        memory = state.get("memory", {})
        runtime = state.get("runtime", {})
        console_info = runtime.get("console") or {}
        results = console_info.get("results") or []
        res_str = f" | Console: {', '.join(results[:2])}" if results else ""
        draw.text((pad, height - 48), f"Tick: {state['tick']}{res_str}", font=small, fill="#c1cedf")
        draw.text((pad, height - 26), "Official Engine Standalone Simulation. No public-shard actions.", font=small, fill="#8c9fb8")
        frames.append(canvas)
    output = Path(output_path)
    if output.suffix.lower() != ".gif":
        raise ValueError("P0 renderer exports GIF; MP4 is a later adapter")
    output.parent.mkdir(parents=True, exist_ok=True)
    frames[0].save(output, save_all=True, append_images=frames[1:], duration=round(1000/fps), loop=0, optimize=False, disposal=2)
    print(json.dumps({"gif": str(output), "frames": len(frames), "fps": fps, "rooms": len(rooms)}))


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("replay")
    parser.add_argument("output")
    parser.add_argument("--fps", type=int, default=5)
    args = parser.parse_args()
    render(args.replay, args.output, args.fps)
