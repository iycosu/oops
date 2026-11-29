# Translated from osu! (lazer). Copyright (c) ppy Pty Ltd. MIT licence: see NOTICE.md.
"""pp on the player's own PC, following osu!'s published code.

    from lazerpp import map_attributes, score_pp

    attrs, playable = map_attributes(osu_text, {"HD": {}, "DT": {"speed_change": 1.5}})
    result = score_pp(attrs, playable, {"accuracy": 0.97, "max_combo": 512, "great": 600, "ok": 20, "meh": 1, "miss": 2,
                                        "slider_tail_hit": 150, "large_tick_miss": 0, "mods": {"HD": {}}})

The numbers are an estimate, not official pp. LAZER_VERSION is the osu! release they follow.
"""
from . import difficulty, performance
from .beatmap import Beatmap, Playable

LAZER_VERSION = "2026.1117.0"


def map_attributes(osu_text, mods):
    playable = Playable(Beatmap(osu_text), mods or {})
    return difficulty.calculate(playable), playable


def score_pp(attrs, playable, score):
    return performance.calculate(attrs, playable, score)
