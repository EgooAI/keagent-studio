"""Rebuild the small bundled rule packs and, optionally, public ZIPs with previews.
Requires Python, PyYAML and the sibling FrameCraft examples. No network or publishing.
"""
import argparse
import copy
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import tempfile
import zipfile

import yaml

ROOT = Path(__file__).resolve().parents[1]
RULES = ROOT / "templates/tours"
POSITIONS = {"community": 330, "headline": 455, "subtitle": 570}


def upgrade(source):
    with zipfile.ZipFile(source) as archive:
        docs = {name: yaml.safe_load(archive.read(name)) for name in archive.namelist() if name.endswith(".yaml")}
    pack, body, cover = (docs[name + ".yaml"] for name in ("pack", "body", "cover"))
    portrait = pack["canvas"]["height_px"] > pack["canvas"]["width_px"]
    opening = docs.get("opening.yaml")
    for doc in docs.values():
        if doc is not cover or portrait:
            doc["version"] = "1.2.0"
        if portrait:
            for layer in doc.get("layers", []):
                if layer["id"] in POSITIONS:
                    layer["box"]["y_px"] = POSITIONS[layer["id"]]
    # The built-ins originally drew the titles only on the JPEG.
    target = opening or body
    if portrait and not any(layer["id"] == "community" for layer in target["layers"]):
        target["layers"] = [layer for layer in target["layers"] if layer["id"] != "hook"]
        for layer in cover["layers"]:
            if layer["id"] in POSITIONS:
                title = copy.deepcopy(layer)
                if not opening:
                    title["time"] = {"end_ms": 4000}
                target["layers"].append(title)
    body.setdefault("inputs", {})["vr_shots"] = {
        "type": "panorama_list", "label": "全景镜头", "semantic": "realestate.vr_shots",
        "min_items": 6, "max_items": 6, "recommended_items": 6,
    }
    body["sequence"].update(item_duration_ms=4000, repeat="until_scene_end", last_item="trim_to_scene_end")
    body.get("params", {}).pop("shot_duration_ms", None)
    body["audio_tracks"][0]["rate"] = 1.1
    body["name"] = body["name"].replace("1.4×", "1.1×")
    for part in (docs["copy.yaml"], body.get("copy")):
        if not part:
            continue
        field = part["outputs"]["body"]
        field["chars"] = {"min": 100, "target": 110, "max": 120}
        field["instruction"] = field["instruction"].replace("总字数控制在 80-120 字，", "") + (
            "正文含标点 100–120 字，目标 110 字，约 24 秒。真人开场另计。优先讲两三个已核实的卖点，不凑字数。"
        )
    out = RULES / (pack["id"] + ".zip")
    with zipfile.ZipFile(out, "w") as archive:
        for name, doc in sorted(docs.items()):
            info = zipfile.ZipInfo(name)
            info.create_system = 3
            archive.writestr(info, yaml.safe_dump(doc, sort_keys=False, allow_unicode=True).encode(), zipfile.ZIP_DEFLATED)
    return out


def with_previews(examples, rules, output, work, agent, floorplan):
    host = ROOT / "output"
    suffix = ".exe" if os.name == "nt" else ""
    tool = host / "framecraft-engine" / ("framecraft-engine" + suffix)
    env = dict(os.environ)
    for binary in ("ffmpeg", "ffprobe"):
        env[binary.upper() + "_PATH"] = str(host / "desktop-media-tools" / (binary + suffix))
    task = examples.example_task(work, agent, floorplan)
    task.pop("complete_panorama_shots", None)
    task["input"]["shots"] *= 3
    payload = work / "task.json"
    payload.write_text(json.dumps(task, ensure_ascii=False), "utf-8")
    assets = ["--cover", work / "cover.jpg"]
    result = json.loads(subprocess.check_output(
        [tool, "render-template", "--package", rules, "--payload", payload, "--out", work / "sample.mp4",
         *assets, "--out-caption-frame", work / "caption.jpg"], env=env))
    body = [row for row in result["layout"] if row["role"] == "body"]
    assert 0 < len(body) < 6 and sum(row["role"] == "opening" for row in result["layout"]) == int(agent)
    subprocess.run([tool, "attach-previews", "--package", rules, "--out", output, *assets,
                    "--caption", work / "caption.jpg", "--sample", work / "sample.mp4"],
                   check=True, env=env, stdout=subprocess.DEVNULL)
    print(output.name, result["frames"], flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--engine", type=Path, default=ROOT.parent / "wendujia-template-engine")
    parser.add_argument("--public", type=Path, help="Generate five uploadable templates including preview media")
    args = parser.parse_args()
    examples = args.engine.resolve() / "examples"
    spec = importlib.util.spec_from_file_location("tours", examples / "wendujia-tours/build.py")
    tours = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(tours)
    RULES.mkdir(parents=True, exist_ok=True)
    for key in ("wendujia-agent-opening", "wendujia-short-tour"):
        upgrade(examples / "rules-v01/timeline-cover" / (key + ".zip"))
    for filename, key, agent, floorplan, wide in tours.TOURS:
        with tempfile.TemporaryDirectory() as folder:
            work = Path(folder)
            source = work / "rules.zip"
            tours.bundle(source, filename.split(" ", 1)[1], key, agent, floorplan, wide)
            rules = upgrade(source)
            if args.public:
                args.public.mkdir(parents=True, exist_ok=True)
                with_previews(tours, rules, args.public.resolve() / (filename + ".zip"), work, agent, floorplan)


if __name__ == "__main__":
    main()
