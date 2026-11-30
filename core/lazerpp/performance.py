# Translated from osu! (OsuPerformanceCalculator), release 2026.1117.0-lazer.
# Copyright (c) ppy Pty Ltd. MIT licence: see NOTICE.md.
"""osu!'s pp formula for osu!standard."""
import math

from .beatmap import PREEMPT_MAX, PREEMPT_MID, PREEMPT_MIN, difficulty_range, inverse_difficulty_range
from .difficulty import (PERFORMANCE_BASE_MULTIPLIER, PERFORMANCE_NORM_EXPONENT, clamp, difficulty_to_performance, erf, erf_inv, lerp,
                         flashlight_to_performance, logistic, norm, power, reverse_lerp, smoothstep, sum_cognition)

SQRT2 = 1.4142135623730950

# Mods this translation covers. Some change the difficulty (EZ, HR, HD, DT / NC, HT / DC, DA, FL), some the pp
# formula (NF, SO), and the rest change neither. A play with any other mod gets no pp from this code:
# either the mod changes the map in a way not translated here (Random, Target Practice, ...)
# or it has its own rules in the formula (Relax, Autopilot, Touch Device, Blinds, Traceable, ...).
SUPPORTED = {"EZ", "HR", "HD", "DT", "NC", "HT", "DC", "DA", "FL", "NF", "SO", "SD", "PF", "CL", "MR", "AC", "MU", "NS", "SG", "AL"}


def calculate(attrs, playable, score):
    """pp for a score.

    attrs: from difficulty.calculate; playable: the beatmap.Playable they came from.
    score: accuracy (0..1), max_combo, great, ok, meh, miss, slider_tail_hit, large_tick_miss,
           mods ({acronym: settings}), classic (True for a Classic-mod score without slider head accuracy).
    Returns a dict with 'pp' and its parts, or None when a mod isn't covered.
    """
    mods = score.get("mods") or {}
    if any(m not in SUPPORTED for m in mods):
        return None
    classic = bool(score.get("classic"))
    accuracy = clamp(score["accuracy"], 0, 1)
    max_combo = int(clamp(score["max_combo"], 0, attrs["max_combo"]))
    great, ok, meh, miss = score["great"], score["ok"], score["meh"], score["miss"]
    slider_ends_dropped = attrs["slider_count"] - score.get("slider_tail_hit", 0)
    tick_miss = score.get("large_tick_miss", 0)
    total_hits = great + ok + meh + miss
    total_successful = great + ok + meh
    total_imperfect = ok + meh + miss

    rate = playable.rate
    great_window = playable.windows.great / rate
    ok_window = playable.windows.ok / rate
    meh_window = playable.windows.meh / rate
    preempt = difficulty_range(playable.ar, PREEMPT_MAX, PREEMPT_MID, PREEMPT_MIN) / rate
    approach_rate = inverse_difficulty_range(preempt, PREEMPT_MAX, PREEMPT_MID, PREEMPT_MIN)
    overall_difficulty = (79.5 - great_window) / 6

    # combo-based estimate of combo breaks
    def combo_based():
        if attrs["slider_count"] <= 0:
            return float(miss)
        m = float(miss)
        if classic:
            likely = 0.04 + 0.06 * power(min(attrs["aim_top_weighted_slider_factor"], 1), 2)
            threshold = attrs["max_combo"] - min(4 + likely * attrs["slider_count"], attrs["slider_count"])
            if max_combo < threshold:
                m = threshold / max(1.0, max_combo)
            m = min(m, total_imperfect)
            max_breaks = min(attrs["slider_count"], (attrs["max_combo"] - max_combo) // 2)
            if m - miss > max_breaks:
                m = miss + max_breaks
        else:
            threshold = attrs["max_combo"] - slider_ends_dropped
            if max_combo < threshold:
                m = threshold / max(1.0, max_combo)
            m = min(m, tick_miss + miss)
        return m

    effective_miss = combo_based()
    effective_miss = max(miss, effective_miss)
    effective_miss = min(total_hits, effective_miss)
    effective_miss = max(0, effective_miss)

    def slider_breaks(top_weighted_factor):
        mistakes = ok + meh
        if not classic or mistakes == 0:
            return 0.0
        missed_combo = 1.0 - max_combo / attrs["max_combo"]
        est = min(mistakes, effective_miss * top_weighted_factor)
        adjustment = (mistakes - est + 4.5) / (mistakes + 4)
        est *= smoothstep(effective_miss, 1, 2)
        return est * adjustment * logistic(missed_combo, 0.33, 15)

    aim_breaks = speed_breaks = 0.0
    if effective_miss > 0:
        aim_breaks = slider_breaks(attrs["aim_top_weighted_slider_factor"])
        speed_breaks = slider_breaks(attrs["speed_top_weighted_slider_factor"])

    multiplier = PERFORMANCE_BASE_MULTIPLIER
    if "NF" in mods:
        multiplier *= max(0.90, 1.0 - 0.02 * effective_miss)
    if "SO" in mods and total_hits > 0:
        multiplier *= 1.0 - power(attrs["spinner_count"] / total_hits, 0.85)

    # the player's timing spread on speed notes, assuming the worst case
    def deviation(n_great, n_ok, n_meh):
        if n_great + n_ok + n_meh <= 0:
            return None
        n = max(1, n_great + n_ok)
        p = n_great / n
        z = 2.32634787404
        p_low = min(p, (n * p + z * z / 2) / (n + z * z) - z / (n + z * z) * math.sqrt(n * p * (1 - p) + z * z / 4))
        if p_low > 0.01:
            dev = great_window / (SQRT2 * erf_inv(p_low))
            tail = math.sqrt(2 / math.pi) * ok_window * math.exp(-0.5 * power(ok_window / dev, 2)) / (dev * erf(ok_window / (SQRT2 * dev)))
            dev *= math.sqrt(1 - tail)
        else:
            dev = ok_window / math.sqrt(3)
        meh_variance = (meh_window * meh_window + ok_window * meh_window + ok_window * ok_window) / 3
        return math.sqrt(((n_great + n_ok) * power(dev, 2) + n_meh * meh_variance) / (n_great + n_ok + n_meh))

    speed_deviation = None
    if total_successful != 0:
        speed_notes = attrs["speed_note_count"]
        speed_notes += (total_hits - attrs["speed_note_count"]) * 0.1
        r_miss = min(miss, speed_notes)
        r_meh = min(meh, speed_notes - r_miss)
        r_ok = min(ok, speed_notes - r_miss - r_meh)
        r_great = max(0, speed_notes - r_miss - r_meh - r_ok)
        speed_deviation = deviation(r_great, r_ok, r_meh)

    # aim
    aim_difficulty = attrs["aim"]
    if attrs["slider_count"] > 0 and attrs["aim_difficult_slider_count"] > 0:
        if classic:
            improper = clamp(min(total_imperfect, attrs["max_combo"] - max_combo), 0, attrs["aim_difficult_slider_count"])
        else:
            improper = clamp(slider_ends_dropped + tick_miss, 0, attrs["aim_difficult_slider_count"])
        nerf = (1 - attrs["slider_factor"]) * power(1 - improper / attrs["aim_difficult_slider_count"], 3) + attrs["slider_factor"]
        aim_difficulty *= nerf
    aim_value = difficulty_to_performance(aim_difficulty)
    aim_value *= 0.95 + 0.35 * min(1.0, total_hits / 2000.0) + (math.log10(total_hits / 2000.0) * 0.5 if total_hits > 2000 else 0.0)
    if effective_miss > 0:
        relevant = min(effective_miss + aim_breaks, total_imperfect + tick_miss)
        aim_value *= _penalty(relevant, attrs["aim_difficult_strain_count"])
    aim_value *= accuracy

    # speed
    speed_value = 0.0
    if speed_deviation is not None:
        speed_value = difficulty_to_performance(attrs["speed"])
        if effective_miss > 0:
            relevant = min(effective_miss + speed_breaks, total_imperfect + tick_miss)
            speed_value *= _penalty(relevant, attrs["speed_difficult_strain_count"])
        # the high-deviation nerf
        base_speed = difficulty_to_performance(attrs["speed"])
        cutoff = 100 + 220 * power(22 / speed_deviation, 6.5)
        if base_speed > cutoff:
            scale = 50
            adjusted = scale * (math.log((base_speed - cutoff) / scale + 1) + cutoff / scale)
            adjusted = lerp(adjusted, base_speed, 1 - reverse_lerp(speed_deviation, 22.0, 27.0))
            speed_value *= adjusted / base_speed
        if attrs["speed"] > 0:
            effective_window = 20 * power(4 / attrs["speed"], 0.35)
            speed_value *= power(erf(effective_window / speed_deviation), 2)

    # accuracy
    with_accuracy = attrs["hit_circle_count"]
    if not classic:
        with_accuracy += attrs["slider_count"]
    if with_accuracy > 0:
        better = ((great - max(total_hits - with_accuracy, 0)) * 6 + ok * 2 + meh) / (with_accuracy * 6)
    else:
        better = 0
    better = max(0, better)
    accuracy_value = power(1.52163, overall_difficulty) * power(better, 24) * 2.83
    accuracy_value *= power(with_accuracy / 1000.0, 0.3) if with_accuracy < 1000 else power(with_accuracy / 1000.0, 0.1)

    # reading
    reading_value = difficulty_to_performance(attrs["reading"])
    if effective_miss > 0:
        reading_value *= _penalty(effective_miss + aim_breaks, attrs["reading_difficult_note_count"])
    reading_value *= power(accuracy, 3)

    # flashlight
    flashlight_value = 0.0
    if "FL" in mods:
        if attrs.get("flashlight") is None:
            return None  # the map was worked out without Flashlight: a caller's mistake, so no number rather than a wrong one
        flashlight_value = flashlight_to_performance(attrs["flashlight"])
        if effective_miss > 0:
            flashlight_value *= 0.97 * power(1 - power(effective_miss / total_hits, 0.775), power(effective_miss, 0.875))
        if attrs["max_combo"] > 0:
            flashlight_value *= min(power(max_combo, 0.8) / power(attrs["max_combo"], 0.8), 1.0)
        flashlight_value *= 0.5 + accuracy / 2.0

    cognition = sum_cognition(reading_value, flashlight_value)
    total = norm(PERFORMANCE_NORM_EXPONENT, aim_value, speed_value, accuracy_value, cognition) * multiplier
    return dict(pp=total, aim=aim_value, speed=speed_value, accuracy=accuracy_value, reading=reading_value, flashlight=flashlight_value,
                effective_miss_count=effective_miss, speed_deviation=speed_deviation, approach_rate=approach_rate)


def _penalty(miss_count, difficult_strain_count):
    """calculateMissPenalty. C# divides by 4 * log(max(1, count)); a count of 1 or less gives a division by zero there."""
    denominator = 4 * math.log(max(1, difficult_strain_count))
    if denominator == 0:
        return 0.0 if miss_count > 0 else 0.93
    return 0.93 / (miss_count / denominator + 1)
