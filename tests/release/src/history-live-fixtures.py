"""Prepare synthetic speech input; no Know Meet process participates."""
import array
import hashlib
import json
import math
import pathlib
import shutil
import subprocess
import sys
import tempfile
import wave

RATE = 16000
OUT = pathlib.Path(sys.argv[1])
OUT.mkdir(exist_ok=True, parents=True)
ledger = {"rate": RATE, "phrases": {}}
phrases = {"amber": "Amber ledger.", "return": "Return the amber ledger.",
           "ephemeral": "Silver compass.", "superseded": "Copper lantern."}
# A repair extends an already frozen set without resynthesizing its original inputs.
if len(sys.argv) == 3:
    previous = pathlib.Path(sys.argv[2])
    original = json.loads((previous / "ledger.json").read_text())
    if original["rate"] != RATE:
        raise ValueError("unexpected sample rate in the frozen ledger")
    for key in ("amber", "return", "ephemeral"):
        source = previous / (key + ".wav")
        entry = original["phrases"][key]
        if hashlib.sha256(source.read_bytes()).hexdigest() != entry["sha256"]:
            raise ValueError("original input hash mismatch for " + key)
        shutil.copyfile(source, OUT / source.name)
        ledger["phrases"][key] = entry
        del phrases[key]
for key, phrase in phrases.items():
    with tempfile.TemporaryDirectory() as tmp:
        voice = pathlib.Path(tmp) / "spoken.aiff"
        subprocess.run(["say", "-v", "Samantha", "-r", "144", "-o", str(voice), phrase], check=True)
        pcm = subprocess.check_output(["ffmpeg", "-v", "error", "-i", str(voice),
                                       "-f", "s16le", "-ac", "1", "-ar", str(RATE), "-"])
    speech = array.array("h", pcm)
    active = [i for i, value in enumerate(speech) if abs(value) > 90]
    speech = speech[max(0, min(active) - 160):max(active) + 160]
    start = int(3.25 * RATE)
    end = start + len(speech)
    guards = [[RATE // 4, 3 * RATE // 4], [end + 2 * RATE, end + 5 * RATE // 2]]
    signal = array.array("h", [0]) * (guards[1][1] + RATE // 2)
    for index, value in enumerate(speech):
        signal[start + index] = round(value * 0.8)
    intervals = [[*guards[0], 599], [start, end, 1301], [*guards[1], 2111]]
    for left, right, freq in intervals:
        for i in range(left, right):
            envelope = 1 if freq != 1301 or ((i-left) // (RATE//10)) % 2 == 0 else 0.25
            signal[i] += round(3400 * envelope * math.sin(2*math.pi*freq*(i-left)/RATE))
    path = OUT / (key + ".wav")
    with wave.open(str(path), "wb") as stream:
        stream.setparams((1, 2, RATE, len(signal), "NONE", "not compressed"))
        stream.writeframes(signal.tobytes())
    ledger["phrases"][key] = {"words": phrase, "samples": len(signal), "intervals": intervals,
                              "sha256": hashlib.sha256(path.read_bytes()).hexdigest()}
(OUT / "ledger.json").write_text(json.dumps(ledger, indent=2) + "\n")
