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
        draw.text((pad, 16), "SCREEPS  /  OFFICIAL ENGINE LAB", font=font, fill="#eaf0f8")
        draw.text((pad, 44), f"Tick {state['tick']}  |  {replay['command']['name']}  |  infrastructure fixture", font=small, fill="#9bb0c9")
        for index, room in enumerate(rooms):
            x0 = pad + (index % cols) * panel
            y0 = top + (index // cols) * 548
            draw.text((x0, y0 - 28), room["room"], font=font, fill="#65dbb4")
            for tile, code in enumerate(room["terrain"]):
                x, y = x0 + tile % 50 * cell, y0 + tile // 50 * cell
                color = "#3d4d64" if code == "1" else "#182a3a"
                draw.rectangle((x, y, x + cell - 1, y + cell - 1), fill=color)
            for obj in state["objects"]:
                if obj.get("room") != room["room"]:
                    continue
                x = x0 + obj["x"] * cell + cell // 2
                y = y0 + obj["y"] * cell + cell // 2
                draw.ellipse((x-5, y-5, x+5, y+5), fill="#f4cd76", outline="white")
                draw.text((x + 10, y - 18), obj.get("name", obj.get("type", "?")), font=small, fill="#f4cd76")
        memory = state.get("memory", {})
        draw.text((pad, height - 48), f"Command executions: {memory.get('commandCount', 0)}  |  Same-world, synchronized rooms", font=small, fill="#c1cedf")
        draw.text((pad, height - 26), "Synthetic scenario. No public-shard actions. Not a Muszbot behavior validation.", font=small, fill="#8c9fb8")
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
