"""The model's own test of the game's numbers, run on the app's copy of the core.

`core/test_game_rules.py` comes with the core (core 1.0.24) and is the model session's: it checks the map
reader and the judge against `game_rules.py`, and that no script in the core folder writes one of the game's
numbers by hand. The app's own files live in that folder too (`cli.py`, `inspect_play.py`, `strain.py`,
`osu.py`, `osr.py`), so running it here holds them to the same rule (iyc 2026-12-16: "so that every new script
respects them")."""
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def test_the_cores_game_numbers_test_passes_on_the_apps_copy():
    p = subprocess.run([sys.executable, str(ROOT / "core" / "test_game_rules.py")], capture_output=True, text=True, timeout=600)
    assert p.returncode == 0 and "ALL OK" in p.stdout, p.stdout[-3000:] + p.stderr[-2000:]
