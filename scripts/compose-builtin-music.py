"""Render the cloud catalog's six original instrumental scores without sampled audio."""

import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import wave

import numpy as np

ROOT = Path(__file__).resolve().parent.parent
DEST = ROOT / "services" / "cloud" / "public_music"
RATE = 32_000
SCALE = (0, 2, 4, 5, 7, 9, 11)

# Each score specifies its key, tempo, chord degrees and lead motif.
SCORES = [
    ("morning-keys", "晨窗微光", "温暖钢琴", "采光户型", 60, 84,
     [0, 5, 3, 4, 0, 2, 3, 4], [2, 4, 6, 4, 2, 1], "keys"),
    ("neighborhood-walk", "街角漫步", "原声吉他", "社区探访", 55, 104,
     [0, 3, 1, 4, 5, 3, 4, 0], [4, 2, 0, 1, 2, 4], "guitar"),
    ("city-lights", "城市脉动", "轻快电子", "城市区位", 57, 116,
     [5, 3, 0, 4, 5, 1, 3, 4], [0, 2, 4, 6, 4, 2], "synth"),
    ("weekend-room", "周末客厅", "轻爵士", "生活配套", 58, 92,
     [0, 5, 1, 4, 2, 5, 1, 4], [6, 4, 2, 1, 0, 2], "jazz"),
    ("tree-shadows", "树影之间", "Lo-fi", "园林绿化", 62, 78,
     [1, 4, 0, 5, 1, 3, 4, 0], [2, 1, 0, 4, 2, 0], "lofi"),
    ("open-horizon", "远山入画", "氛围弦乐", "景观展示", 53, 72,
     [0, 4, 5, 3, 2, 3, 4, 0], [0, 4, 6, 4, 2, 0], "strings"),
]


def render(score, index):
    slug, name, style, scene, key, bpm, chords, motif, voice = score
    rng = np.random.default_rng(80400 + index)
    beat = 60 / bpm
    duration = 64 * beat + 1.8
    mix = np.zeros((int(duration * RATE), 2), dtype=np.float64)

    def note(degree, octave):
        return key + SCALE[degree % 7] + 12 * (degree // 7 + octave)

    def sound(start, length, midi, gain, pan, kind):
        offset = round(start * RATE)
        t = np.arange(min(int(length * RATE), len(mix) - offset)) / RATE
        if len(t) < 2:
            return
        hz = 440 * 2 ** ((midi - 69) / 12)
        phase = 2 * np.pi * hz * t
        attack, decay = 0.012, 2.6
        if kind == "bass":
            signal = np.sin(phase) + 0.19 * np.sin(2 * phase)
            decay = 1.8
        elif kind == "strings":
            vibrato = 0.12 * np.sin(2 * np.pi * 4 * t)
            signal = sum(
                np.sin(h * phase * detune + vibrato) / (h ** 1.6)
                for h in range(1, 5) for detune in (0.998, 1.002)
            ) / 2
            attack, decay = 0.21, 0.45
        elif kind == "guitar":
            signal = sum(
                np.sin(h * phase + h * 0.22) * np.exp(-h * t * 1.1) / h
                for h in range(1, 7)
            )
            attack, decay = 0.006, 2.2
        elif kind == "synth":
            signal = np.sin(phase + 0.85 * np.exp(-5 * t) * np.sin(2 * phase))
            signal += 0.23 * np.sin(2.003 * phase)
        elif kind in ("jazz", "lofi"):
            signal = np.sin(phase + 0.55 * np.exp(-2 * t) * np.sin(phase * 2))
            signal += 0.19 * np.sin(phase * 3.003) * np.exp(-3 * t)
        else:
            signal = np.sin(phase) + 0.37 * np.sin(2 * phase) * np.exp(-2 * t)
            signal += 0.18 * np.sin(3.004 * phase) * np.exp(-3 * t)
        release = np.minimum(1, (length - t) / min(0.24, length / 3))
        envelope = np.minimum(1, t / attack) * np.exp(-decay * t) * release
        samples = gain * signal * envelope
        mix[offset:offset + len(t)] += samples[:, None] * np.array(
            [np.sqrt(1 - pan), np.sqrt(pan)]
        )

    def percussion(start, kind, gain):
        t = np.arange(int((0.22 if kind == "kick" else 0.13) * RATE)) / RATE
        noise = rng.normal(0, 1, len(t))
        if kind == "kick":
            pitch = 47 * t + 2.8 * (1 - np.exp(-28 * t))
            signal = np.sin(2 * np.pi * pitch) * np.exp(-20 * t)
        else:
            decay = 70 if kind == "hat" else 33
            signal = np.diff(noise, prepend=0) * np.exp(-decay * t) * 0.24
        offset = int(start * RATE)
        hit = gain * signal * np.minimum(1, t / 0.003)
        mix[offset:offset + len(hit)] += hit[:, None]

    for bar in range(16):
        degree = chords[bar % 8]
        base = bar * 4 * beat
        soft = 0.78 if bar in (0, 15) else 1
        bass_beats = (0, 2.5) if voice == "strings" else (0, 1.5, 3)
        for step, position in enumerate(bass_beats):
            pitch = note(degree + (4 if step == 1 else 0), -2)
            length = beat * (1.5 if step == 0 else 0.85)
            sound(base + position * beat, length, pitch, 0.21 * soft, 0.5, "bass")

        chord_beats = (0, 2) if voice in ("strings", "keys") else (0.5, 1.75, 3)
        for position in chord_beats:
            for j, interval in enumerate((0, 2, 4, 6)):
                start = base + position * beat + j * 0.014
                sound(start, min(2.3, 2 * beat), note(degree + interval, -1),
                      0.085 * soft, 0.23 + j * 0.16, voice)

        lead_beats = (0, 0.75, 1.5, 2.5, 3.25) if bar % 2 == 0 else (0.5, 1.5, 2.25, 3)
        for j, position in enumerate(lead_beats):
            if bar in (3, 7, 15) and j > 1:
                continue
            tone = motif[(j + bar // 2 + (2 if bar >= 8 else 0)) % len(motif)]
            length = min(1.45, beat * (1.45 if j == 0 else 0.9))
            sound(base + position * beat, length, note(degree + tone, 0),
                  0.19 * soft, 0.52 + 0.1 * np.sin(bar), voice)

        if voice not in ("strings", "keys") and bar not in (0, 15):
            for position in ((0, 2, 3.5) if voice == "synth" else (0, 2)):
                percussion(base + position * beat, "kick", 0.15)
            for position in (1, 3):
                percussion(base + position * beat, "snare", 0.085)
            for j in range(8):
                swing = 0.075 if voice in ("jazz", "lofi") and j % 2 else 0
                percussion(base + (j / 2 + swing) * beat, "hat", 0.048 if j % 2 else 0.034)

    # Short cross-channel room reflections and a clean tail for looping under narration.
    for lag, level in ((0.041, 0.13), (0.107, 0.08), (0.183, 0.045)):
        delay = round(lag * RATE)
        mix[delay:] += mix[:-delay, ::-1] * level
    mix[-RATE:] *= np.linspace(1, 0, RATE)[:, None]
    mix *= 0.78 / max(0.001, np.max(np.abs(mix)))

    DEST.mkdir(parents=True, exist_ok=True)
    ffmpeg = os.environ.get("FFMPEG_PATH") or shutil.which("ffmpeg")
    ffmpeg = ffmpeg or str(ROOT / "output" / "desktop-media-tools" / "ffmpeg.exe")
    target = DEST / (slug + ".mp3")
    with tempfile.TemporaryDirectory() as temp:
        wav = Path(temp) / "score.wav"
        with wave.open(str(wav), "wb") as output:
            output.setnchannels(2)
            output.setsampwidth(2)
            output.setframerate(RATE)
            output.writeframes((mix * 32767).astype("<i2").tobytes())
        subprocess.run(
            [ffmpeg, "-hide_banner", "-loglevel", "error", "-y", "-i", str(wav),
             "-map_metadata", "-1", "-codec:a", "libmp3lame", "-b:a", "128k", str(target)],
            check=True,
        )
    digest = hashlib.sha256(target.read_bytes()).hexdigest()
    return {
        "file": target.name, "id": f"cloud-{digest}.mp3", "name": name,
        "style": style, "scene": scene, "duration": round(duration, 3),
    }


if __name__ == "__main__":
    tracks = [render(score, i) for i, score in enumerate(SCORES)]
    (DEST / "catalog.json").write_text(
        json.dumps(tracks, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
