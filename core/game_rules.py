"""oO!ps core: THE GAME'S OWN NUMBERS, in one place (iyc 2026-12-16 18:19: "Yes build the windows test with all the numbers. I only care about Lazer.").

Every number here was read from osu!lazer's public source (github.com/ppy/osu) at the release named in LAZER_RELEASE. When lazer changes one of these
rules: change the number here, set LAZER_RELEASE, and go through that rule's 'used by' list in RULES (which parts of oO!ps lean on it).
test_game_rules.py checks the rest of the core against this file, and fails when a script writes one of these numbers by hand in a place this file does not know.

Only osu!lazer's rules are kept (iyc: "I only care about Lazer"). Nothing here is fitted; nothing here is a choice of oO!ps."""
import math

LAZER_RELEASE = '2026.1215.0-lazer'
READ_ON = '2026-12-16'

# ---- difficulty settings -> the game's numbers (osu.Game/Beatmaps/IBeatmapDifficultyInfo.cs, DifficultyRange)
def difficulty_range(d, at0, at5, at10):
    """lazer's DifficultyRange: a value given at setting 0, 5 and 10, straight lines between"""
    d = float(d)
    return at5 + (at10 - at5) * ((d - 5) / 5) if d > 5 else at5 + (at5 - at0) * ((d - 5) / 5) if d < 5 else float(at5)   # the order of the arithmetic is lazer's

# ---- hit windows (osu.Game.Rulesets.Osu/Scoring/OsuHitWindows.cs)
GREAT_WINDOW = (80, 50, 20)      # the 300 window at OD 0, 5, 10 (ms): 80 - 6 x OD
OK_WINDOW = (140, 100, 60)       # the 100 window: 140 - 8 x OD
MEH_WINDOW = (200, 150, 100)     # the 50 window: 200 - 10 x OD
MISS_WINDOW = 400                # a press earlier than this before a note cannot touch it
WINDOW_ROUND_OFF = 0.5           # each window is rounded down to a whole ms, then 0.5 ms is taken off

def hit_windows_map(od):
    """the 300, 100 and 50 windows on the MAP'S OWN CLOCK (ms), od = the map's OD after Hard Rock or Easy. A hit counts when |error| <= window."""
    return tuple(math.floor(difficulty_range(od, *w)) - WINDOW_ROUND_OFF for w in (GREAT_WINDOW, OK_WINDOW, MEH_WINDOW))

def hit_windows(od, rate=1.0):
    """the 300, 100 and 50 windows in REAL ms at a rate of play: ALL THREE are the map's windows divided by the rate (Double Time 1.5, Half Time 0.75).
    There is no 'OD at the rate' that gives all three: an OD that matches the 300 window reads the 100 and 50 windows wrong (the fault found 2026-12-16)."""
    return tuple(w / float(rate) for w in hit_windows_map(od))

def hit_windows_plain(od, rate=1.0):
    """the same without the rounding (80 - 6 OD, 140 - 8 OD, 200 - 10 OD, over the rate): what the pieces of fit v16 carry; never more than 1.5 ms / rate wider than the game's"""
    return tuple(difficulty_range(od, *w) / float(rate) for w in (GREAT_WINDOW, OK_WINDOW, MEH_WINDOW))

def windows_at(od_at_rate, rate):
    """THE EXPECTED SIDE'S WINDOWS: for notes whose reading carries 'the OD at the rate' (the OD whose unrounded 300 window is right at the rate of play), returns
    (the reading's 300 window, the game's 100 window, the game's 50 window, the game's 300 window), all in real ms; arrays or numbers.
    The FIRST is 80 - 6 x that OD, unrounded: the rulers' inputs were fitted with it (the 300 window as an input, timing errors over the 300 window) and stay as fitted.
    The other three are the game's own (core 1.0.24, iyc 2026-12-16 22:57): the map's windows rounded down to a whole ms less 0.5 ms, over the rate. Use the LAST for
    'is this hit a 300', the first only where a ruler input is scaled."""
    import numpy as _np
    w3 = 80.0 - 6.0 * _np.asarray(od_at_rate, float); od_map = (80.0 - w3 * rate) / 6.0; g = lambda a, b: (_np.floor(a - b * od_map + 1e-9) - WINDOW_ROUND_OFF) / rate
    return w3, g(140.0, 8.0), g(200.0, 10.0), g(80.0, 6.0)

# ---- approach rate (osu.Game.Rulesets.Osu/Objects/OsuHitObject.cs)
PREEMPT = (1800, 1200, 450)      # ms a note is on screen before its time, at AR 0, 5, 10 (map clock)
FADE_IN = 400                    # ms of fade-in, shortened in proportion when the note is on screen for less than 450 ms

def preempt(ar):
    """ms on screen before the note's time, map clock; lazer cuts it to a whole ms"""
    return float(int(difficulty_range(ar, *PREEMPT)))

def fade_in(ar): return FADE_IN * min(1.0, preempt(ar) / PREEMPT[2])

# ---- circle size (osu.Game/Rulesets/Objects/Legacy/LegacyRulesetExtensions.cs, CalculateScaleFromCircleSize; OsuHitObject.OBJECT_RADIUS)
OBJECT_RADIUS = 64               # px at scale 1
CS_SCALE_SLOPE = 0.7
CS_FUDGE = 1.00041               # lazer's 'broken gamefield rounding allowance', applied in osu!standard

def circle_scale(cs): return (1.0 - CS_SCALE_SLOPE * (float(cs) - 5) / 5) / 2 * CS_FUDGE
def circle_radius(cs): return OBJECT_RADIUS * circle_scale(cs)

# ---- playfield (osu.Game.Rulesets.Osu/UI/OsuPlayfield.cs)
PLAYFIELD = (512, 384)           # osu! pixels; Hard Rock flips top to bottom: y -> 384 - y

# ---- mods (osu.Game/Rulesets/Mods/ModHardRock.cs, ModEasy.cs, ModDoubleTime.cs, ModHalfTime.cs; osu.Game.Rulesets.Osu/Mods/OsuModHardRock.cs)
HARD_ROCK = dict(od=1.4, ar=1.4, cs=1.3, cap=10.0)
EASY = dict(od=0.5, ar=0.5, cs=0.5)
DOUBLE_TIME_RATE = 1.5           # the default; lazer lets the player set 1.01 to 2
HALF_TIME_RATE = 0.75            # the default; lazer lets the player set 0.5 to 0.99

def apply_mods(od, ar, cs, mods, rate=None):
    """the map's OD, AR, CS after Hard Rock or Easy, and the rate of play. mods = a set or text of two-letter names."""
    m = set(mods[i:i + 2] for i in range(0, len(mods), 2)) if isinstance(mods, str) else set(mods)
    if 'HR' in m: od, ar, cs = min(HARD_ROCK['cap'], od * HARD_ROCK['od']), min(HARD_ROCK['cap'], ar * HARD_ROCK['ar']), min(HARD_ROCK['cap'], cs * HARD_ROCK['cs'])
    if 'EZ' in m: od, ar, cs = od * EASY['od'], ar * EASY['ar'], cs * EASY['cs']
    r = float(rate) if rate else DOUBLE_TIME_RATE if m & {'DT', 'NC'} else HALF_TIME_RATE if m & {'HT', 'DC'} else 1.0
    return od, ar, cs, r

# ---- sliders (Slider.cs, osu.Game/Rulesets/Objects/SliderEventGenerator.cs, Objects/Drawables/DrawableSliderBall.cs)
BASE_SCORING_DISTANCE = 100      # px per beat at slider multiplier 1; ticks every (100 x multiplier / tick rate) px
TAIL_LENIENCY = 36               # ms before the end at which the tail is judged (never before the slider's half-way time)
FOLLOW_AREA = 2.4                # the follow circle, in circle radii, once the slider is being held

# ---- stacking (osu.Game.Rulesets.Osu/Beatmaps/OsuBeatmapProcessor.cs; OsuHitObject.StackOffset)
STACK_DISTANCE = 3               # px: notes closer than this stack
STACK_OFFSET = -6.4              # px x circle scale per step of the stack, on both axes
def stack_threshold(ar, stack_leniency): return int(preempt(ar)) * float(stack_leniency)   # ms: notes further apart in time do not stack

# ---- Hidden (osu.Game.Rulesets.Osu/Mods/OsuModHidden.cs)
HIDDEN_FADE_IN = 0.4             # of the time on screen: fades in
HIDDEN_FADE_OUT = 0.3            # of the time on screen: then fades out

# ---- Flashlight (osu.Game/Rulesets/Mods/ModFlashlight.cs; osu.Game.Rulesets.Osu/Mods/OsuModFlashlight.cs)
FLASHLIGHT_SIZE = 125            # the lit circle
FLASHLIGHT_COMBO = ((200, 0.625), (100, 0.8125))   # at this combo or more the lit circle is this share of its size
FLASHLIGHT_FOLLOW_DELAY = 120    # ms the light trails the cursor

# ---- what each result is worth to accuracy (osu.Game/Rulesets/Scoring/ScoreProcessor.cs, GetBaseScoreForResult; SliderTailCircle.cs, SliderTick.cs)
MARKS = dict(great=300, ok=100, meh=50, miss=0, slider_tail=150, slider_tick=30, slider_repeat=30)
def accuracy(n300, n100, n50, nmiss, tails_hit=0, tails=0, ticks_hit=0, ticks=0):
    """lazer's accuracy in % (slider ticks and repeats count as large ticks, 30 each; a slider tail 150)"""
    got = 300 * n300 + 100 * n100 + 50 * n50 + 150 * tails_hit + 30 * ticks_hit; of = 300 * (n300 + n100 + n50 + nmiss) + 150 * tails + 30 * ticks
    return 100.0 * got / of if of else 100.0

# ---- the list: every rule, where it was read, and what in oO!ps leans on it (for the day lazer changes one)
RULES = [
    ('hit windows', 'osu.Game.Rulesets.Osu/Scoring/OsuHitWindows.cs', 'the judge (300/100/50/miss of every hit); the timing ruler (the cut at the 50 window, the bound on the spread, the 300 window input); the expected 300s/100s/50s, accuracy and unstable rate; the prediction call'),
    ('hit windows at a rate of play', 'osu.Game/Rulesets/Mods/ModDoubleTime.cs, ModHalfTime.cs (the clock runs at the rate; the windows are on the map clock)', 'the same, for Double Time, Half Time and custom rates; mapnotes "od_eff" (right for the 300 window only)'),
    ('miss window 400 ms', 'osu.Game.Rulesets.Osu/Scoring/OsuHitWindows.cs', 'the judge (which presses can touch a note; note lock)'),
    ('approach rate -> time on screen', 'osu.Game.Rulesets.Osu/Objects/OsuHitObject.cs', 'mapnotes (ar_eff, every reading and clutter input: what is on screen with a note); the approach-rate comfort curve; stacking'),
    ('circle size -> radius', 'osu.Game/Rulesets/Objects/Legacy/LegacyRulesetExtensions.cs', 'the judge (was the press on the circle); mapnotes (every distance in circle radii: aim, overlap, cursor control inputs); slider follow circle'),
    ('playfield 512 x 384', 'osu.Game.Rulesets.Osu/UI/OsuPlayfield.cs', 'Hard Rock flip; screen-edge and cm-per-pixel inputs'),
    ('Hard Rock, Easy', 'osu.Game/Rulesets/Mods/ModHardRock.cs, ModEasy.cs; osu.Game.Rulesets.Osu/Mods/OsuModHardRock.cs', 'mapnotes and the judge (OD, AR, CS of the play); everything downstream of those three'),
    ('Double Time 1.5, Half Time 0.75', 'osu.Game/Rulesets/Mods/ModDoubleTime.cs, ModHalfTime.cs', 'the rate of play everywhere: real-time gaps, BPM, windows, time on screen'),
    ('slider ticks, tail leniency 36 ms, follow circle 2.4', 'osu.Game.Rulesets.Osu/Objects/Slider.cs; osu.Game/Rulesets/Objects/SliderEventGenerator.cs; Objects/Drawables/DrawableSliderBall.cs, SliderInputManager.cs', 'the judge (slider tails and ticks); the slider marks ruler; the slider body inputs'),
    ('stacking', 'osu.Game.Rulesets.Osu/Beatmaps/OsuBeatmapProcessor.cs', 'mapnotes and the judge (where a stacked note really is)'),
    ('Hidden fade', 'osu.Game.Rulesets.Osu/Mods/OsuModHidden.cs', 'mapnotes (how long a note can be seen under Hidden: the visibility inputs)'),
    ('Flashlight', 'osu.Game/Rulesets/Mods/ModFlashlight.cs; osu.Game.Rulesets.Osu/Mods/OsuModFlashlight.cs', 'not used as a number: the rulers take Flashlight as a yes or no (iyc 2026-12-10)'),
    ('accuracy marks', 'osu.Game/Rulesets/Scoring/ScoreProcessor.cs', 'the expected and predicted accuracy; play value; the prediction test'),
]

# ---- where oO!ps is KNOWN to differ from the numbers above today (each one found by the check of 2026-12-16; none is a choice of iyc's yet)
KNOWN_DIFFERENCES = [
    ('the tapping limits', 'sized on 2026-12-15 with the 50 window read too wide under Double Time; not sized again after the fix', 'fit v17 item 14'),
    ('the rulers and the boards of release fit v16', 'fitted and sized with the judge and the map reader of core 1.0.23 (hit or miss at the unrounded edge of the 50 window, circle radius without lazer x 1.00041, time on screen not cut to a whole ms); core 1.0.24 uses the game numbers and the rulers were NOT fitted again (iyc 2026-12-16 22:57)', 'next fit'),
    ('the 300 window as a ruler input', 'unrounded (80 - 6 x OD at the rate), as the rulers were fitted; the game window is that rounded down less 0.5 ms', 'next fit'),
]

# ---- places where the core still writes these numbers by hand (file: {what: how many lines}). test_game_rules.py fails when a count here is not the count in the code,
# so a new script cannot write a game number by hand unseen. The aim is to bring every count to 0 by reading from this file.
KNOWN_SITES = {}
# 'the core' = this folder; 'code' = fit-runner\code (counted on the model session's copy of it, 2026-12-16)
KNOWN_SITES['the core'] = {
    'judge.py': {'300 window by hand (80 - 6 x OD)': 2, '100 window by hand (140 - 8 x OD)': 2, '50 window by hand (200 - 10 x OD)': 1, 'Hard Rock by hand': 1, 'Hard Rock flip by hand': 6, 'slider tail leniency by hand': 3, 'follow circle by hand': 1, 'stack offset by hand': 1},
    'judge_body.py': {'300 window by hand (80 - 6 x OD)': 4, '100 window by hand (140 - 8 x OD)': 4, '50 window by hand (200 - 10 x OD)': 3, 'time on screen by hand': 2, 'circle scale by hand': 2, 'circle radius by hand': 2, 'Hard Rock by hand': 1, 'Hard Rock flip by hand': 6, 'slider tail leniency by hand': 3, 'follow circle by hand': 1, 'stack offset by hand': 1, 'miss window by hand': 2},
    'judge_front.py': {'50 window by hand (200 - 10 x OD)': 1},
    'map_body.py': {'300 window by hand (80 - 6 x OD)': 1, 'time on screen by hand': 1, 'circle scale by hand': 1, 'circle radius by hand': 1, 'Hard Rock by hand': 1, 'Hard Rock flip by hand': 3, 'slider tail leniency by hand': 1, 'follow circle by hand': 1, 'stack offset by hand': 1},
    'mapnotes.py': {'300 window by hand (80 - 6 x OD)': 1, 'Hard Rock by hand': 1, 'Hard Rock flip by hand': 3, 'slider tail leniency by hand': 1, 'follow circle by hand': 2, 'stack offset by hand': 1},
    'rulers.py': {'300 window by hand (80 - 6 x OD)': 1},
    'table_read.py': {'300 window by hand (80 - 6 x OD)': 2},
}
KNOWN_SITES['code'] = {
    'board_size.py': {'50 window by hand (200 - 10 x OD)': 1},
    'build_table.py': {'300 window by hand (80 - 6 x OD)': 2},
    'check_tapping16.py': {'300 window by hand (80 - 6 x OD)': 1, '100 window by hand (140 - 8 x OD)': 1, '50 window by hand (200 - 10 x OD)': 1},
    'cursor_measure.py': {'50 window by hand (200 - 10 x OD)': 1},
    'look_board_timing.py': {'300 window by hand (80 - 6 x OD)': 1, '50 window by hand (200 - 10 x OD)': 1},
    'note_facts.py': {'300 window by hand (80 - 6 x OD)': 1, '50 window by hand (200 - 10 x OD)': 2},
    'play_test.py': {'300 window by hand (80 - 6 x OD)': 1, '100 window by hand (140 - 8 x OD)': 1},
    'screen_hit_window.py': {'50 window by hand (200 - 10 x OD)': 1},
    'screen_visible_curve.py': {'50 window by hand (200 - 10 x OD)': 1},
}
