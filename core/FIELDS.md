# oO!ps core: every field the three calls return

Model `fit v13`, core version `1.0.12`, format version 1. Written 2026-11-29 from the code; where a field is internal to the model it says so.

Units used below
- **points**: the scale shown to players. points = 144.27 x (level - (-4.1414)). About 144 points per model level.
- **level**: the model's own scale, the grid -5.5 ... 12 in steps of 0.25 (71 values, `levels_grid`): about -196 to 2,330 points.
- **real ms**: milliseconds with the rate mod taken out (a DT play's times are divided by its rate). **map ms** is the .osu file's own time.
- **radii**: distance divided by the circle's radius under the mods played.
- **marks**: what a board counts. A miss is 1 mark; a 100 is 2/3, a 50 is 5/6 of a mark on timing; a dropped slider tail 0.5, a missed tick or repeat 0.1.
- Per-note data comes as **one list per field** (all lists equally long, one entry per note, in map order). `null` = does not apply.

## Stamp on every output
| field | meaning |
|---|---|
| `format_version` | shape of the output (1) |
| `model` | the release the numbers come from (`fit v13`) |
| `core_version` | version of the code; cache under (model, core_version, key) |

## Reason codes
A play or map with any reason does not count. `reasons` is always a list.

| code | set by | meaning |
|---|---|---|
| `mode` | score_play, score_map | not osu!standard |
| `auto_mod` | score_play | Relax, Autopilot, Auto or Cinema |
| `wrong_map` | score_play | the .osu file is not the one the replay was played on (md5 differs): usually the map was updated since |
| `too_few_hits` | score_play | fewer than 10 notes were hit |
| `unreadable` | both | the file could not be read or judged; `error` says why |
| `bad_mods` | score_map | the mods or a setting passed in are not in an accepted form |
| `no_notes` | both | the map has no circles or sliders |
| `failed` | score_play | the replay is marked failed (lazer rank F) |
| `incomplete` | score_play | the play did not reach the end of the map; no board values |
| `fun_mod` | score_play | a mod or setting the model does not read (`unmodelled_mods` names them) |
| `too_short` | score_play | the map has fewer than 20 circles and sliders |
| `map_status` | levels | the map's status passed in is not a counting one (ranked, approved). Pass the word or lazer's own number: -4 `edited_locally`, -3 `not_submitted`, -2 `graveyard`, -1 `wip`, 0 `pending`, 1 `ranked`, 2 `approved`, 3 `qualified`, 4 `loved`. |
| `map_status_unknown` | levels | facts were passed and this play's map status is `None` or missing: the play does not count until the status is known **(iyc)**. It comes back by itself on the next call once the app passes a status |
| `signed_out` | levels | the app says the play was made signed out |
| `no_table` | levels | the play's map table was not passed to levels |

## The key, without scoring
- `map_key(osu_bytes, mods, mod_settings='')` gives the cache key of a map under mods (text or lazer's list) in a few thousandths of a second.
- `replay_key(osr_bytes, osu_bytes)` gives the same key for the map a replay was played on, from the replay's own mods, without judging it; `None` when the replay cannot be read.
- `score_play(..., keep_map_entry=True)` hands back, as `map_entry`, the entry it had to make when none was passed.

## score_map: the map entry
| field | meaning |
|---|---|
| `key` | [sha256 of the .osu bytes, key mods in the order EZ HD HR DT HT FL DA, their settings]. NC is DT, DC is HT. Only settings the model reads are kept (DT / HT `speed_change`; DA `approach_rate`, `circle_size`, `overall_difficulty`), numbers written one way, defaults left out |
| `scored` | true when the entry holds numbers; false comes with `reasons` |
| `map.rate` | speed of the map under the mods (1.5 for DT) |
| `map.od_eff`, `ar_eff`, `cs_eff` | OD, AR, CS as played (mods and rate applied) |
| `map.radius_px` | circle radius in osu! pixels |
| `map.notes`, `map.sliders` | objects in the file (spinners included); sliders |
| `levels_grid` | the 71 levels the tables are given at |
| `expected.<board>` | 71 numbers: the marks a player of each grid level is expected to lose on this board. This is the table `levels` needs |
| `map_level.<board>` | points, never below 0. The value of a play that loses nothing: the level at which a full combo with perfect timing is a coin flip. 0 = the board has next to nothing on this map |
| `map_level_low_confidence.<board>` | true when the map's level is above the highest value any player of the fit has played on that board (`boards.json`, `operating_range_top`: about 1,000 to 1,200 points). The number is still the level the model expects; nothing has tested it. Show it with a "low confidence" mark |
| `claimed.<board>`, `counts.<board>` | how much of the map the board claims, and whether a full play of this map would count on the board (the same rule as for a play). Use `counts` to decide whether a board has anything to say about the map |
| `notes_detail` | `scoring` or `all` |

Boards (ids): `general`, `aim`, `aim_control`, `speed`, `streams`, `spaced_streams`, `finger_control`, `reading`, `slider_tech`.

### Per note, `notes='scoring'` (36 fields; circles and sliders only)
| field | unit | meaning |
|---|---|---|
| `note_idx` | | index of the object in the .osu file's object list, spinners counted |
| `obj_type` | | 0 circle, 1 slider |
| `t_real_ms` | real ms | the note's time |
| `od_eff` | | OD as played (same for every note) |
| `st_member` | 0 / 1 | the note is part of a stream |
| `split_share` | 0..1 | how much of the note's tapping goes to Streams rather than Speed |
| `hard_aim`, `hard_ssaim`, `hard_tap`, `hard_stream`, `hard_read` | level | how hard the note is for each kind of miss (aim, spaced-stream aim, tapping, stream, reading): the level at which that miss is a coin flip, read clean |
| `timing_reading` | level | the same for the note's timing |
| `knee_u`, `knee_r10`, `knee_tapped`, `knee_cf`, `knee_cd` | internal | the pieces of the speed knee for the note (`knee_r10` = its tap rate in BPM / 10) |
| `speed_bpm_held` | BPM | the fastest rate the note holds over a run of 3 notes |
| `speed_claim_factor` | | what Speed's claim on the note is multiplied by (the wall curve) |
| `claim_miss_<board>`, `claim_timing_<board>` | 0..1 | the share of the note's miss / timing evidence each of the seven skill boards claims |
| `tail_reading`, `tick_reading` | internal | sliders only: the slider rulers' readings for a dropped tail and a missed tick |
| `ticks_and_repeats` | count | sliders only |

### Per note, `notes='all'` (172 fields)
The 36 above, plus the 54 measured fields of the map (times, the move in and out, tap gaps and rates, spacing, slider shape and checkpoints, what is on screen, overlaps, visible time, rhythm) and the 78 skill fields (score, run and memory numbers, pieces `p_*`, and each note's rank inside its map for every skill). Their definitions are in `notes\skill-model.md` and in `mapnotes.py` / `skills.py`; they are not repeated here. Spinners are not in the per-note lists in either form.

## score_play
### `header`
| field | unit | meaning |
|---|---|---|
| `replay_sha256`, `map_sha256` | | hashes of the two files' bytes |
| `judged` | | false = the play could not be judged; `reasons` has one code and `error` the text |
| `reasons` | | list of reason codes; empty = nothing in the two files stands against the play |
| `mode` | | 0 |
| `client` | | `lazer` or `stable` |
| `game_version` | | as stored in the replay |
| `player_name` | | as stored in the replay |
| `played_at_unix` | seconds, UTC | when the play was made |
| `map_md5`, `map_md5_matches` | | the map hash stored in the replay, and whether the .osu file passed in has it |
| `mods_played`, `mod_settings_played` | | every mod of the replay, with settings, as text |
| `key_mods`, `key_settings` | | the part that goes into the map key |
| `unmodelled_mods` | | mods and settings the model does not read (the cause of `fun_mod`) |
| `failed` | | the replay is marked failed |
| `counts_300`, `counts_100`, `counts_50`, `counts_miss` | | as stored in the replay (lazer's own count; spinners included) |
| `notes`, `notes_reached` | | circles and sliders of the map; how many the play got to |
| `judged_300`, `judged_100`, `judged_50`, `judged_miss` | | as judged here, circles and slider heads, by lazer's rules. Equal to the replay's own miss count on about 80 to 90% of plays, within 1 on over 92% |
| `slider_breaks`, `tails_dropped`, `ticks_missed` | count | sliders where tracking broke; slider ends dropped; ticks and repeats missed |
| `wrong_note_misses` | count | misses where the press landed on another visible note (a misread) |
| `extra_presses` | count | presses that hit nothing, near a note (doubles and strays) |
| `unstable_rate` | | 10 x the spread of the hit errors in real ms (null under 10 hits) |
| `offset_ms` | real ms | mean hit error; minus = early |
| `share_early` | 0..1 | share of hits that were early |
| `press_dist_mean_radii` | radii | mean distance of the hits from the note's centre |
| `rate` | | speed of the play (1.5 for DT) |

### `boards.<board>`
Empty when the play is incomplete or could not be judged. A board is missing when the map has nothing for it.

| field | unit | meaning |
|---|---|---|
| `marks_lost` | marks | what the play lost on the board |
| `claimed` | | how much of the map the board claims (General: the notes) |
| `misses` | | misses counted for the 1% rule (Slider tech: dropped tails and ticks) |
| `value` | points | the play's value. Never below 0. **From core 1.0.16 (iyc 2026-12-04) the 1% per miss rule is not in it**: show this wherever a play's value is shown |
| `value_before_rule` | points | the same number as `value` from core 1.0.16; kept because records scored by core 1.0.15 and before hold the value before the rule here and the value after it in `value`. A reader that must work on old and new records alike reads this field |
| `value_with_miss_rule` | points | from core 1.0.16: the value less 1% per miss past three. Only what the play enters the leaderboard list with; `levels` works it out again itself, so old records need not be scored again |
| `counts` | | the board has enough of the map to count the play (20 claimed notes; Slider tech 10 slider marks) |
| `bpm_of_claims` | BPM | Speed only: the rate its claims sit at |
| `slider_marks` | marks | General only: slider marks in the map |

### `notes` (28 fields, one entry per circle and slider)
| field | unit | meaning |
|---|---|---|
| `note_idx` | | as in the map entry |
| `reached` | 0 / 1 | the play got to the note |
| `judgement` | | 300, 100, 50 or 0 (miss); null when not reached |
| `hit_err_ms` | real ms | timing of the hit; minus = early |
| `off_dist` | radii | how far from the centre the hit landed |
| `off_along`, `off_side` | radii | the same split along and across the move from the previous note |
| `key` | | 1 or 2 = which key; 3 = both at the same instant |
| `miss_type` | letter | how the note was missed. Aim: `n` near, `f` far (capital = overshot). `t` pressed just outside the 50 window. `d` cursor on the note, no press. `s` cursor not there, no press. `u` unclear. In a stream: `m` no press, `w` off to the side, `o` ahead, `b` behind |
| `wrong_note` | 0 / 1 | misses only: the press landed on another visible note |
| `press_err_ms`, `press_dist` | real ms, radii | misses only: the nearest unused press, its timing and distance; null = no press |
| `extra_presses`, `extra_double`, `extra_stray` | count | extra presses given to this note; doubles (right after a hit) and strays |
| `slider_break`, `sb_cause` | | sliders: tracking broke; `k` key let go, `a` cursor left |
| `ticks`, `ticks_missed`, `tail_dropped` | | sliders: ticks and repeats, how many were missed, the end dropped |
| `cur_min`, `cur_min_dt`, `cur_at` | radii, real ms, radii | misses only: the closest the cursor came inside the 50 window, when, and where it was at the note's own time |
| `kind_aim`, `kind_ssaim`, `kind_tap`, `kind_stream`, `kind_read` | 0..1 | misses only: the shares of the five miss kinds the miss is sorted into (they add up to 1) |

## estimate (for the trainer: a map not played yet, under any mods)
`estimate(map_entry, player_levels, release)`; `player_levels` = `{board id: display level in points}`. Score the map under the mods wanted first (`score_map` needs no play). Per board:

| field | unit | meaning |
|---|---|---|
| `counts` | | a full play would count on the board |
| `map_level`, `low_confidence` | points | as in the map entry |
| `player_level` | points | as passed in |
| `expected_marks_lost` | marks | what a player of that level is expected to lose on this map |
| `value_as_expected` | points | the value of a play that loses exactly that. A little under the player's level, further under the less the board has on the map |
| `value_half_the_marks` | points | a good run: half the expected marks lost |
| `value_clean` | points | nothing lost: the map's level |

These are estimates from the map alone. A play's real value comes from `score_play` once it is played.

## levels
| field | unit | meaning |
|---|---|---|
| `as_of` | seconds | the time passed in, or null |
| `boards.<board>.level` | points | the display level now; null with no counted play |
| `boards.<board>.plays_counted` | | plays that moved the level |
| `boards.<board>.enough` | | 20 or more plays counted |
| `boards.<board>.sureness` | | larger = the level moves less per play |
| `boards.<board>.series` | | one record per counted play in play order: `replay_sha256`, `played_at_unix`, `level` after it, `leaderboard` (the leaderboard total after it; absent when the release has no leaderboard block) |
| `boards.<board>.leaderboard.total` | points, summed | the leaderboard number now **(iyc 2026-11-29: a sum like pp)**: the best play per map and mod combination among the counted plays, ranked by the value with the miss rule (the play's value less 1% per miss past three: from core 1.0.16 the rule lives only in this list), each times decay^(rank - 1), added up. null with no counted play; the whole `leaderboard` is null when the release has no `leaderboard` block. Not on the level scale: at decay 0.95 it is at most 20 times the best play's value |
| `boards.<board>.leaderboard.entries` | | how many maps (map and mod combinations) are in the sum |
| `boards.<board>.leaderboard.decay`, `.best_play_per`, `.value_field` | | the settings used, from the release (`boards.json` `leaderboard`): 0.95, `map_and_mods` (or `map`, `play`), `value_with_miss_rule` (the miss rule applied here, from the play's `value_before_rule` and `misses`; or `value_before_rule` for no rule) |
| `boards.<board>.leaderboard.ranked` | | every entry, best first: `rank`, `replay_sha256`, `value` (with the miss rule: what the list ranks by), `value_before_rule` and `misses` (from core 1.0.16: the play's own value and the misses the rule counted), `weight` (decay^(rank - 1)), `adds` (value x weight). Two plays of one map: the higher value is in, a tie keeps the earlier play |
| `reasons` | | per replay hash, the reasons it was left out (the play's own and those from the facts passed in) |

## stats (in score_play's result) and skill_stats (core 1.0.7)
`stats`: one block per play with board values, made of counts and sums so that blocks add together; `v` is its format number. The app stores it and passes it to `skill_stats`; its inside is internal (records are `[notes, misses, accuracy points, timed hits, sum of timing error, sum of its square, misses of the board's own kinds]`, keyed by run length class and BPM, spacing, angle and so on).

`skill_stats(groups, release, levels=None)` returns the stamp, `settings`, and `groups`: per group `id`, `plays`, and `boards.<board>` with the numbers of each graph. Every field and definition is listed in `notes\skill-stats-answer.md` (project doc `claude/oO!ps skill stats, the model session's answer to round 3.md`). Per note the map entry now also holds `gap_prev_ms` (real ms), `jump_r` (radii from the note before), `angle_prev` (degrees), `speed_ratio` (the move's speed against the move before), `on_screen` (other notes on screen when it appears), `overlap_prev` (0..1), `stack_depth`.

## Added in core 1.0.9 (2026-11-30)
Per note of a play (`score_play` `notes`, now 35 fields):

| field | unit | meaning |
|---|---|---|
| `on_circle_ms` | real ms | hits: how long the cursor had been on the circle when the key went down (back to its last entry; at most 1000 ms of map time) |
| `cur_top`, `cur_press` | radii per second | hits: the cursor's top speed on the move into the note (from the note before, at most 500 ms), and its speed when the key went down |
| `cur_brake` | radii per second squared | hits: the hardest braking on that move |
| `cur_jerk` | radii per second cubed | hits: root mean square of the jerk on that move. Rough: it is three differences deep on a track of about 60 to 120 positions a second |
| `press_along`, `press_side` | radii | misses with a press: where the cursor was when that press came, from the note's centre, along and across the line from the note before to the note after (plus = ahead) |

`oops.cursor_trace(osr_bytes, osu_bytes, release)`: the whole cursor track on demand (not stored): `traced`, `frames`, `radius_px`, `rate`, and lists of equal length `t_real_ms`, `x`, `y` (osu! pixels), `speed` (radii per second), `accel` (radii per second squared), `jerk` (radii per second cubed); null at the start. About 0.03 s and 0.7 MB as JSON for a three-minute play. `traced` false with `error` when the files cannot be read.

The `stats` block is format 3. New in `skill_stats`: `aim.on_circle_ms`; `aim_control.cursor` (`top_speed`, `press_speed`, `press_share_of_top`, `hardest_braking`, `jerk_rms`); `spaced_streams.miss_zone` with `miss_zone_misses`; `spaced_streams.hit_landing` with `hit_landing_hits` and `hit_grid`. Gone: `spaced_streams.landing`, `landing_notes`.

## Added in core 1.0.10 (2026-11-30)
Per note of a map entry: `gap_beats` = the gap before the note in beats of the map's own tempo (0.25 = a quarter note; null for the first note). The `stats` block is format 4.

## Core 1.0.11 (2026-11-30)
No field added. `finger_control.funky` / `.plain`: a funky note is one whose `gap_beats` is not a whole number of quarter beats (more than 0.12 of a quarter beat off). The `stats` block is format 5.

## Core 1.0.12 (2026-11-30)
Header: `no_fail` (the play was made with No Fail). A failed play or a No Fail play has no `stats`. Map entry notes: `rd_clutter_appear`. `skill_stats`: `aim.by_difficulty` gone; `reading.by_notes_on_screen` replaced by `reading.by_clutter`; new `reading.by_difficulty`. The `stats` block is format 6. Reference folder: `stats.json`, `trace.json`.

## Added 2026-11-30 (afternoon), still core 1.0.12: export_wanted and two release blocks
No output of an existing call changes.

`oops.export_wanted(header, facts, release)`: can the fit use a play. `header` = a stored `score_play` header; `facts` = that play's `{'map_status', 'signed_in'}` or None. Returns the stamp and:

| field | meaning |
|---|---|
| `wanted` | the fit can use the play |
| `map` | the beatmap file should travel with it (false for every play while `fit_wants.map_file_travels` is false) |
| `reasons` | why not: the header's own reasons, `map_status_unknown`, `map_status`, `signed_out`, and `no_fail`, `mod_left_out` (a mod the model reads but the fit leaves out: DA), `mod_settings` (a read mod at a setting other than its standard one) |
| `rule_version` | the number of the rule (`fit_wants.rule_version`) |

`boards.json` `fit_wants`: `map_statuses`, `signed_in_needed`, `header_reasons_allowed` (header reasons the fit takes anyway; none), `harmless_mods_left_out` (NF), `read_mods_left_out` (DA), `standard_mod_settings_only`, `map_file_travels`, `rule_version`.

`boards.json` `trainer`: `zone_distance` (words), `zone_target_points`, `zone_half_width_points`, `playable_points` (low and high end of "hard but playable", from the fit's players). Read by the app from the loaded release; no call.

## Core 1.0.13 (2026-11-30)
The `stats` block is format 7: it also holds `jumps` (hits on steady jumps outside runs, by the jump's BPM = 30000 / gap, and by whether the key was the same as on the note before).

`skill_stats`: new `speed.limit` (iyc 2026-11-30 18:13). Per kind (`bursts` = runs of 5 to 8, `streams` = 9 to 20, `long_streams` = 21 and more, `single_tap`, `single_tap_key_1`, `single_tap_key_2`):

| field | meaning |
|---|---|
| `curve` | rows per step of 10 BPM with at least 150 notes: `bpm` (the middle of the step), `notes`, `timing_marks` (marks kept on the notes that were hit), `timing_marks_one_way` (the same made to run one way: the line to draw); for runs also `miss_rate`, `miss_rate_one_way`; for `single_tap` also `single_tapped_share` |
| `own_timing_marks`, `own_miss_rate` | the player's own level: the slow end of the one-way lines |
| `timing_limit_bpm` | where the timing marks are 10 points under the own level; None unless `timing_status` is `found` |
| `miss_limit_bpm` | where the miss rate is twice the own rate (runs only) |
| `timing_status`, `miss_status` | `found`, `not_reached` (the data stops first), `too_few` (fewer than 4 steps with enough notes), `not_measured` (misses of jumps) |
| `fastest_bpm` | the last step with enough notes |

`speed.limit.rule` repeats the settings used; they live in `boards.json` `skill_stats`: `limit_step_bpm`, `limit_from_bpm`, `limit_min_notes`, `limit_min_steps`, `limit_timing_drop`, `limit_miss_factor`, `jump_gap_min_ms`, `jump_gap_max_ms`, `jump_gap_tol`.

## Core 1.0.14 (2026-11-30)
The `stats` block is format 8: it also holds `runs_key` (the notes of alternating runs by the key whose note it is; a run is alternating when at least `alternating_share` = 0.8 of its neighbouring hits change key; a missed note belongs to the key whose turn it was).

`skill_stats` `speed.limit` has six more kinds, same fields as `bursts`: `bursts_key_1`, `bursts_key_2`, `streams_key_1`, `streams_key_2`, `long_streams_key_1`, `long_streams_key_2` (iyc 2026-11-30 18:30).

## Core 1.0.15 and release fit v14 (2026-12-03)
No call changed its shape and no field was added or removed. What changed is what some numbers mean, by two new settings of the release's `boards.json` (fit v13's release has neither and gives its old numbers):

- `claims_added` (`{"Aim": ["Spaced streams"]}`): a board that also takes another board's claims. With fit v14, `claim_miss_aim` and `claim_timing_aim` in a map entry are still Aim's own share; the claims Aim counts (`claimed`, `counts`, `boards.aim` of a play) are its own plus Spaced streams', and a miss counts on Aim by both aim kinds (`kinds_of_board`). Spaced streams is unchanged.
- `slider_marks.head` (1.0): slider heads are marks of Slider tech. `expected.slider_tech`, `map_level.slider_tech`, and a play's `boards.slider_tech` (`marks_lost`, `claimed`, `misses`) include the heads: a missed head is one mark and one miss, a 100 on a head 2/3 of a mark, a 50 5/6. `boards.general.slider_marks` is unchanged (tails and ticks only).

Every map entry and play made with fit v13 or core 1.0.14 has to be made again (the stamp differs). New test for packaging: `test_mod_direction.py` (a harder mod or a faster rate must not lower a board's map level). The release tests take the release's name from the environment variable `OOPS_RELEASE` (default `fit-v13`).

### Also in core 1.0.15 (2026-12-03, the app session's rounds 7, 8 and 9)

**Reason code `not_modelled`** (score_map, and through it score_play): the map is outside what the model reads, so it has no levels and its plays no board values (a play is still judged). `error` says which note. The line (`oops.NOT_MODELLED`): a slider longer than 100,000 px, a slider with more than 5,000 ticks and repeats, a note or slider control point more than 10,000 px from the origin, or a number in a note that is not finite. None of the fit's 7,618 maps is near it (longest slider travel 8,617 px, 238 ticks and repeats, coordinates 512).

**Judging:** slider ticks are placed along at most 100,000 px of a slider, as lazer's `SliderEventGenerator` does (`max_length`). No play of a map inside the line above is judged differently.

**Cursor movement in osu! pixels** (new fields beside the old ones; the ones in radii are unchanged). Pixels are the 512 x 384 playfield's, as the map is played: Hard Rock and Easy change the circle, not the pixel.
- play `notes`: `cur_top_px`, `cur_press_px` (osu! px per second), `cur_brake_px` (osu! px per second squared), `cur_jerk_px` (osu! px per second cubed).
- `cursor_trace`: `speed_px`, `accel_px`, `jerk_px`, same units, beside `speed`, `accel`, `jerk` (radii).
- `skill_stats` `aim_control.cursor`: `top_speed_px`, `press_speed_px`, `hardest_braking_px`, `jerk_rms_px`, added up per play in pixels. `press_share_of_top` has no unit.
- The `stats` block is format 9 (`aim_control.cursor` holds ten sums in place of six).
- Still in radii, by iyc's word of 2026-12-01 02:01: where the press landed (`off_along`, `off_side`, `press_dist`, ...) and the spacing of stream notes.

**`oops.expected_timing(map_entry, levels, release)`** (new call): what the model expects of timing on a map at given levels. `levels`: one number of points for everything, or `{board id: points}`.
- `notes` (columns, one entry per scoring note): `note_idx`; `level_timing` (the level, in points, the note's timing is read at); `spread_ms` (the spread of the hit error among hits, real ms; the note's unstable rate is 10 x this); `p_300`, `p_100`, `p_50` (given the note is hit, at the OD as played); `marks` (timing marks expected lost on a hit: a 100 = 2/3, a 50 = 5/6); `p_miss` (read clean).
- `map`: `notes`, `expected_misses`, `expected_100s`, `expected_50s`, `expected_accuracy` (note results only: 300 = 1, 100 = 1/3, 50 = 1/6, miss = 0; slider ticks and tails are not in it), `expected_unstable_rate` (a player's steady early or late offset is not in it).
- Which level sets a note: with one number, that level. With a level per board, the average of the player's levels on the boards that claim the note's timing, weighed by their timing claims (Speed's with `speed_claim_factor`); a note no board claims takes General's. The miss chance uses the same rule with the miss claims.
- An entry that is not scored answers `scored: False` with the entry's reasons. A few thousandths of a second per call.

## Core 1.0.17 (2026-12-05, the app session's round 10: the Timing page)

Nothing a board, a level or a leaderboard shows changes. Three additions. Decided by iyc 2026-12-05 where marked.

**A. Timing by note type.** A play's `stats` block is now `v` 10 and holds `timing`: four records (`streams`, `jumps`, `slider_heads`, `other`), each the usual `[notes, misses, accuracy points, timed hits, sum of timing error, sum of its square, 0]`. Every reached circle and slider is in exactly one:
- `slider_heads`: a slider's head, also inside a stream;
- `streams`: any other note in a run of 3 or more by the skill pages' tempo rule (`stats._runs`);
- `jumps`: any other note at least `timing_jump_radii` (4 radii = two circle widths) from the note before;
- `other`: the rest.

`skill_stats` returns, per group, `timing` beside `boards`: `plays` (how many of the group's plays carry the timing block) and `streams`, `jumps`, `slider_heads`, `other`, `all`, each with `notes`, `miss_rate`, `accuracy`, `timing_marks_lost`, `unstable_rate`, `offset_ms` (minus = early; "average hit in streams" is `timing.streams.offset_ms`). `timing` is `None` when no play of the group has the block. Stored blocks of `v` 9 still count on every skill page (`stats.V_ACCEPTED`); they only lack `timing`, so a play judged before 1.0.17 is missing from the Timing page's note-type tiles until it is judged again.

**B. A play's unstable rate against expected.** `score_map`'s entry holds `expected_unstable_rate`, a small table: `levels` (points) and `by_level` (the expected unstable rate with every board at that level), `board_weights` (how much each board's level counts for this map's timing; `general` = notes no board claims), `weight_order`, `weight_spread`, `kappa_per_point` (the second-order part for uneven levels), `at_points`. Store it with the map summary (about 1.5 KB).

`levels(plays, tables, release, facts=None, as_of=None, timing_tables=None)`: with `timing_tables` (`{(map sha256, mods, settings): the entry's expected_unstable_rate}`) the result has `timing`, one record per play whose table was passed, in time order, counted or not (iyc: "give one anyway"): `replay_sha256`, `played_at_unix`, `unstable_rate` (the header's), `expected_unstable_rate`, `ratio` (rate / expected; 0.92 = 8% tighter than expected; iyc: "ratio"), `level_read_at` (points), `few_plays_before` (fewer counted General plays before this one than a display level needs), `not_compared`.
- The levels used are the display levels as they stood before the play (iyc: "before"); a board with no counted play yet falls back to General's; nothing counted before the play at all: `expected_unstable_rate` and `ratio` are `None`.
- `not_compared` is `failed` or `incomplete` for a play that did not go through the whole map; the expectation is for the whole map, so there is none (the model session's choice).
- The table against the exact `expected_timing` call: the same at equal levels (within 0.1%); with levels 80 points apart, typically 0.04% off, nine in ten within 0.4%.
- A player's own steady early or late offset is in neither number.

**C. Trend figures.** `trend(points, release, reference_time=None, lower_is_better=True)`: `points` is `[(unix seconds, value)]` in any order. Returns `points`, `days`, `enough`, `per_month` (the line's change over 30 days), `at_reference` (the line's value at `reference_time`; iyc: the start of the time range chosen on the page; left out: the first point's time), `latest` (the median of the last five points), `best` (the best median of five points in a row; iyc: "median of 5"), `best_time`, `settings`. `enough` needs at least 8 points over at least 14 days (iyc: "ok"); without it every figure is `None`. The line is the median of the slopes between all pairs of points, so one odd session does not tilt it. Settings can be overridden by a `trend` block in `boards.json`. For unstable rate lower is better; pass `lower_is_better=False` for a series where higher is better.

Tests: `test_round10.py <release folder> <maps folder>`. `check_reference.py` now passes the timing tables to `levels`; the reference files of fit v14 are rewritten (only the additions and `core_version` differ).

## Core 1.0.18 and release fit v15 (2026-12-09)

- Release `release\fit-v15`. With release fit v14 the core gives the numbers of 1.0.17.
- The board with id `aim_control` is named "Cursor control" in release fit v15 (the name comes from the release).
- `levels(plays, tables, release, timing_tables=None, also_statuses=None)`: `also_statuses` is a list of map status names out of the release's `boards.addable_map_statuses`; plays on maps of those statuses then count in that call for the display level, its history and the leaderboard. With the argument, every series record and ranked leaderboard entry carries `map_status` and `outside_ranked`, and the result carries `counted_map_statuses`. A name the release does not list raises ValueError. `export_wanted` never follows it.
- A map entry's notes carry `limit_stream`, `limit_jump`, `limit_burst`: how much timing widens per step of tap rate past each limit (0 where the limit does not apply).
- `boards.miss_timing_floor` (release): a miss that is not of a board's kinds still loses that share of the note's timing claim on the board.

## Core 1.0.19 (2026-12-09, the app session's round 5: the player's own approach-rate comfort)

Decided by iyc 2026-12-06 and 2026-12-07: measured against the player's own middle; misses and timing both decide the edges; a smooth curve that only rises going out from the middle; steps without enough play show nothing; a measurement for the player, it changes no value.

- A map entry's `map.ar_own`: per kind of miss, and for timing (`timing` for circles, `timing_head` for slider heads), what approach rate itself adds to the reading on this map under these mods (the low-AR term and the fast-side input; for timing the low-AR term and the visible-time input). **A cached map entry made before 1.0.19 lacks it; a play scored against such an entry gets no comfort record.**
- A play's stats block (`stats.v` is now 11; blocks of 9 and 10 are still read) carries `reading.comfort`: one record under `"<AR as played>|<0 or 1 for Hidden>"`, made of counts and sums only: notes reached, misses, timed hits, then for each level of `ar_comfort.levels` the misses expected with approach rate's own part taken out, then for each level the sum of the squared timing error over the expected spread. A failed or No Fail play has no stats block, as before.
- `skill_stats`: `boards.reading.ar_comfort`, per group of plays; `None` when no play of the group carries a comfort record. Otherwise `{'plain': curve, 'hidden': curve, 'miss_bar', 'timing_bar'}`: plays under Hidden have a curve of their own. A curve:

| field | meaning |
|---|---|
| `notes` | notes behind the curve; 0 means nothing to draw |
| `level` | the level at which these plays together are expected to hold the misses they made (the curve's own yardstick; not a board level to show) |
| `middle_low`, `middle_high` | the player's middle: the narrowest run of AR steps that holds half of the notes (`None` at an open end) |
| `comfort_low` | "starts to cost you below AR x": the upper end of the first step below the middle where the cost passes a bar; `None` when no step does |
| `comfort_high` | "starts to cost you above AR y": the lower end of the first such step above the middle; `None` when no step does |
| `low_decided_by`, `high_decided_by` | `'misses'` or `'timing'`: which bar was passed first going out |
| `enough_low`, `enough_high` | is there any step with enough play on that side of the middle. False: draw nothing for that side and say there is too little play |
| `by_ar` | one row per step with notes: `low`, `high` (AR; `None` at an open end), `notes`, `misses`, `expected_misses` (what the same notes cost at the player's middle), `hits`, `miss_cost` (misses over expected; 1.25 = 25% more than at the middle), `miss_cost_smooth`, `timing_cost` (timing spread over expected; 1.05 = 5% wider), `timing_cost_smooth`, `in_middle`. A cost is `None` where the step has too little play |

- The rule, with its settings in `skill_stats.ar_comfort` (the code's own unless the release's `boards.skill_stats` carries others): steps at AR 6, 7, 8, 8.4, 8.8, 9, 9.2, 9.4, 9.6, 9.8, 10, 10.3, 10.7; a step counts for misses when the middle would expect at least 10 misses on it (`min_expected_misses`) and for timing with at least 2,000 timed hits (`min_hits`); steps with less are passed over. The smooth curve: going out from the middle, steps that would make it fall are pooled, weighed by their play, and it is never below 1. An edge by misses: the smooth cost at or above 1.25 (`miss_bar`) and the step's own misses beyond chance (`beyond_chance`: 2 standard deviations over what the middle expects). An edge by timing: the smooth timing cost at or above 1.05 (`timing_bar`). The first of the two going out decides.
- Over time: call `skill_stats` with groups by time range, as for the other graphs; each group gets its own curve.
- What it is not: it is measured across plays (a play has one approach rate), so it needs plays at several approach rates; a player who plays one approach rate has a middle and no edges. The middle says where the player plays most, which for most players is where they are best.

## Core 1.0.20 (2026-12-09, the app session's round 12: the 1% per miss rule is cut from the lists)

Decided by iyc 2026-12-09 01:59 ("i dont need to see the numbers just cut it"). Release fit v15's `boards.leaderboard.value_field` is `value` (it was `value_with_miss_rule`): in `levels`, a play enters `leaderboard.ranked` with its value, and the total and the series follow. No code changed; the core's version is raised because an output changed. Names and meanings kept: a ranked entry's `value`, `value_before_rule` (now the same number) and `misses`; a play record's `value`, `value_before_rule` and `value_with_miss_rule` (still what the rule would give; nothing reads it); `boards.one_percent_per_miss_past` stays in the release file and feeds only that field. Play values, map levels and display levels do not change.

## Core 1.0.21, release fit v15 reduced (2026-12-09)

Decided by iyc 2026-12-09: "we will adopt one miss ruler" (10:58), named "v15 reduced, the unreduced" (11:01), "yes release build" (11:45), the sized boards "yes they stand" (20:32). The release folder is `release/fit-v15-reduced`. Release fit v15 stays in `release/fit-v15` and gives the values it gave (its reference plays were written again only for the core version they carry).

What a release can now say, and what the core does with it:

- **One ruler for all misses.** `rulers.json` `kinds` is `["any"]` and `miss` holds one ruler, `any` (fit v15's any-miss ruler; no input dropped). `boards.json` `kinds_of_board` gives every board `["any"]`, and `anchors` holds `any` and `timing`. With such a release a miss counts for a board by the board's claim on the note, whatever the miss looked like.
- **`carried_misses_read: true`** (boards.json). The expected misses read the ruler's own inputs "the note 1 / 2 / 3 back was missed". Before, the yes-or-no input for the note before and the inputs for the notes 2 and 3 back were left out of what the boards expect (found 2026-12-09). The three are not wiped after a break, as in the fit.
- **`map_alike`** (boards.json): the rule for how alike two maps are (the app's round 13), with its fixed spreads and weights. The app applies it itself (iyc 2026-12-09 20:22 "1. yes in the app"); `oops.alike_distance(a, b, release)` is the core's own working of it. `reference/alike-pairs.json` holds worked pairs: two maps' numbers and the distance, to test the app's arithmetic against.

Fields that change with release fit v15 reduced:

| Where | Field | What it is now |
|---|---|---|
| `score_map`, each note | `hard_any` | the level at which a miss on the note is a coin flip, read clean. It takes the place of `hard_aim`, `hard_ssaim`, `hard_tap`, `hard_stream`, `hard_read`, which this release does not give |
| `score_map` | `alike` | new, only when the release has `map_alike`: `levels` (the map's level per board id, null where the map has none), `shares` (per skill board id: the board's claims over the map's number of notes), `speed_tap_bpm` (the tap rate of the notes Speed claims, in BPM as 1/4 notes; null when Speed claims nothing), `speed_counts`, `notes`. Keep it with the map's rating |
| `score_play`, each note | `kind_aim` ... `kind_read` | unchanged: the five kinds of a miss as it looked in the replay. With this release they are a diagnosis only and are not used for any level |
| `score_play` `stats`, Reading | `by_hard` | grouped by `hard_any` |
| `score_play` `stats`, `reading.comfort` and `skill_stats` `reading.ar_comfort` | | worked out on the one ruler |

Values: every board value changes a little (the boards were sized again). A play with many misses can fall a lot on a skill board, because every miss on a note the board claims now counts there.

## Core 1.0.22 (2026-12-10): misses and timing by skill on a map (the app's round 14)

Nothing `score_map`, `score_play` or `levels` returns changes. One new call, which works from a stored map entry.

**`oops.expected_by_skill(map_entry, levels, release, play=None)`**: what each board expects to count on every note of a map, for misses and for timing, what no board holds, and what earlier misses add. `levels`: one number of points for every board, or `{board id: points}` (a player's own; a board left out or None falls back to General's). `play`: a `score_play` result of a play of this map, with its notes; without it the row "given the play" is empty. About 25 ms a call.

Decided by iyc 2026-12-10: the core returns finished numbers, the screen multiplies nothing (09:51); the skill rows stay clean and what earlier misses add is a row of its own, for the map and for the play (10:02); Slider tech is the whole slider (09:55).

`notes` (lists, one value per note, in the order of `note_idx`):

| Field | Meaning |
|---|---|
| `boards[<skill board id>].weight_miss`, `.weight_timing` | the weight the board puts on a miss on the note and on its timing, as the board uses them: the claim, plus the claims of the boards in `claims_added` (Aim takes Spaced streams'), times the speed factor on Speed; both 0 unless one of them is over `claim_floor` |
| `boards[...].level` | the level the row is read at, points: the player's level on that board |
| `boards[...].p_miss` | the chance of a miss on the note at that level, read clean (the note on its own, no miss before it) |
| `boards[...].misses` | `weight_miss` x `p_miss`: the misses the board expects to count on the note |
| `boards[...].timing` | `weight_timing` x (`p_miss` + the chance of a hit x the timing marks expected lost on a hit): a miss loses the whole timing weight. `misses` + `timing` = what the board expects to lose on the note, read clean |
| `slider_tech.*` | sliders only (null on circles), at the player's Slider tech level: `head_misses`, `head_timing` (the head's mark, read as General reads a note), `tail`, `ticks` (marks expected lost), `marks` (the four together), `ticks_and_repeats`, `p_miss`, and `share_of_the_head` (the share of the head's demand that is the slider's own). `weight_head`, `weight_tail`, `weight_tick` are the release's marks (1, 0.5, 0.1) |
| `leftover.*` | read at General's level: what neither a skill board nor Slider tech holds, with every claim counted once. `weight_miss` = `miss_part_tap_rate` + `miss_part_floor`; `weight_timing` = `timing_part_plain` + `timing_part_tap_rate` + `timing_part_floor`; `misses`, `timing` as for a board; `held_by_slider_tech_miss`; `aim_also_holds_miss`, `aim_also_holds_timing` (what Aim holds a second time). A weight can be negative on a fast note (Speed counts more than its claim there) |
| `earlier_misses.p_miss_clean` | the note on its own, at General's level |
| `earlier_misses.p_miss_carried`, `.added_map` | the standing chance for a player at that level playing the map from its start, with what earlier misses and earlier timing are expected to add (the boards' own totals are built from it), and its difference from clean |
| `earlier_misses.p_miss_given`, `.added_play` | only with `play`: the chance given what really happened before the note in that play, and its difference from clean |

`map`: per board id, `leftover` and `earlier_misses`, the sums over the map of the same fields.

What adds up. With every level equal, on every note: the seven skill rows' `misses` counted once (Aim's second copy taken off) + `held_by_slider_tech_miss` x the miss chance + the leftover's `misses` = the note's one miss chance. A board's own expected total (the map entry's `expected` table) is the sum over the notes of `weight_miss` x carried chance + `weight_timing` x (carried chance + (1 - carried chance) x timing marks): the clean rows sum to less, by what earlier misses add. The rows of different boards do not add up to one note: the boards are separate scales (a slider's head is counted by Slider tech in full and by the skill boards for their shares; Aim and Spaced streams both hold Spaced streams' claims).

A release with five miss rulers (fit v15 and before): the rows are returned, read with the any-miss chance; the sums above hold only for a release with one miss ruler. A release whose rulers read the state of the play apart returns `p_miss_carried` null.

Test: `test_by_skill.py <folder with the reference maps> [release]`.

## Core 1.0.23 and release fit v16 (2026-12-16)

### The hit windows, read from the game (`game_rules.py`)

Until core 1.0.22 the expected side read the 100 and the 50 window off `od_eff` (the OD whose 300 window is right at the rate of play). That is right for the 300 window only: under Double Time the 100 window was read 11.1 ms too wide and the 50 window 22.2 ms too wide, under Half Time the same amounts too narrow. From 1.0.23 all three windows are the map's own windows divided by the rate of play. Plays without a rate change are not touched. The judge was right all along: no judged result changes.

| Field | Where | Meaning |
|---|---|---|
| `rate` | every note of a map entry (both `notes='scoring'` and `notes='all'`) | The rate of play (1.5 with Double Time, 0.75 with Half Time, the set speed with a custom rate). The windows are worked from it. A map entry made by a core before 1.0.23 has none: the calls that need the windows raise `KeyError('rate: ... score the map again')` instead of assuming 1 |
| `od_eff` (unchanged) | every note, `map.od_eff` | The OD whose 300 window is right at the rate of play. NOT the OD for the 100 or 50 window |

What changes for a play or map with Double Time, Half Time or a custom rate: expected 300s, 100s and 50s, expected accuracy and unstable rate, map levels (a few points down under Double Time, a hair up under Half Time), and the sorting of a miss into its kinds ("a press within the 50 window of the missed note").

`game_rules.py` holds every number the core takes from the game, with the lazer release it was read at (`LAZER_RELEASE`). `test_game_rules.py` checks the core against it.

### Per note, added for the prediction call (fit v16 releases only)

| Field | Meaning |
|---|---|
| `run_ln` | Place in the run: log2(1 + notes before it in the run / 2); 0 for a note not in a run |
| `run_dist` | Distance from the note before, in circle diameters, as the limits read it (under 2 = close together) |
| `chain_length` | The stream chain reading of the note |
| `slider_head` | true for a slider's head |
| `reading_od` | The OD the reading was made with (the same as `od_eff`) |
| `own_acl`, `own_vis_ms`, `own_rho`, `own_hd_on`, `own_stamina`, `own_lowar`, `own_ov_far`, `own_ov_adj` | What a player's own numbers are sized on: the map side of each own term |

### The prediction call (five calls; player modelling feeds predictions only, never a score or a level)

| Call | Takes | Returns |
|---|---|---|
| `own_numbers(plays, release)` | `plays` = a list of `dict(map_entry=, judged=, played_ts=)`, complete plays only | The player's own numbers as plain numbers and lists; keep as JSON; make again as plays come in (not on every play). Recent plays count more (half every 150 plays) |
| `predict(map_entry, own, release, earlier_attempts=None, next_attempts=3, by_skill=False, all_stages=False)` | A map entry, the own numbers; optionally the player's earlier attempts at this map and mods, each `dict(accuracy=, misses=, ur=)` of played less predicted | `expected_at_these_levels` and `predicted_for_this_player`, each with `misses`, `n100`, `n50`, `accuracy`, `ur`, `tails_dropped`, `ticks_missed`; `notes_past_limits`; with `by_skill=True` the expected marks lost per skill board; with `earlier_attempts` given, `next_attempts`: accuracy, misses and unstable rate for the next attempts |
| `played_result(map_entry, judged, release)` | A map entry and a judged play | What was played in the prediction's own terms (accuracy from note results only, misses, 100s, 50s, unstable rate, dropped tails, missed ticks). Keep beside what `predict` said: the two make "played less predicted" |
| `player_shape(plays, release)` | As `own_numbers` | A description for a player's page: per skill board, misses made over misses expected on the notes the board claims, under the level that moves with time |
| `own_learning(history, release)` | The player's plays, each `dict(earlier_attempts=, accuracy=, misses=, ur=)` of played less predicted | A description for a player's page: how much a repeat of a map is worth to this player against the average (1 = as the average) |

Notes on the prediction call:

- `tails_dropped` and `ticks_missed` are always there in both parts of a prediction; on a map without sliders they are 0 (and with `by_skill=True` the Slider tech row is all zeros).
- The steps of "evolution over attempts" are in the release (`boards.json`, `attempts`); the code's own numbers are only the fallback for a release without them.
- A prediction is made before the play: nothing in it knows what was missed during the play. `played_result` gives the same quantities as played.
- The first prediction for a player needs own numbers; with few plays the own numbers stay near the levels, so the two parts of a prediction are close.

### Release fit v16 (`release/fit-v16`)

Three rulers on one input table (misses, timing, slider marks), 13 players, the tapping limits (stream, jump, burst), the boards' anchors sized on all 13 players. The boards keep the hand-built claims; the fit-built claims are not in the release (`claims16.py` is kept).

Known and accepted for this release (iyc 2026-12-16):

- Double Time on maps with notes at about 440 to 450 BPM reads at the top of the scale on Speed (3 of 240 calls in the many-maps test).
- Maps with fast doubles (two notes under 60 ms apart) read much harder than under release fit v15 reduced, because the second note of the double sits far past the tapping limits (about 2% of maps up by more than 300 points of General; https://osu.ppy.sh/b/1857321 General 1177 to 1720).
- Half Time can read a map as harder on Cursor control (spaced streams stop being streams when slowed).
- A map scored under the same mods costs about twice the time of release fit v15 reduced (the one input table).

A release made before fit v16 gives the same numbers under core 1.0.23 as under 1.0.22 for plays without a rate change; its outputs differ only by `core_version` and the new `rate` field (checked on the reference plays of fit v15 reduced).

## Core 1.0.24 (2026-12-16): three numbers taken from the game as lazer has them

iyc 2026-12-16 22:57: "change them on the core but do not refit the ruler". No field is added or removed; release fit v16 is the same four files. The rulers were NOT fitted again and the boards were NOT sized again.

| What | Until core 1.0.23 | From core 1.0.24 (lazer) | Size |
|---|---|---|---|
| The hit windows: whether a press is a hit at all, and the expected side's 300, 100 and 50 windows | 80 − 6 × OD, 140 − 8 × OD, 200 − 10 × OD, unrounded (the judge's 300/100/50 grades already used lazer's rounding) | Each rounded down to a whole ms, then 0.5 ms taken off; over the rate of play | 0.5 to 1.5 ms |
| Circle radius | 64 px × scale | 64 px × scale × 1.00041 | 0.04% (0.015 px at CS 4) |
| Time a note is on screen | From the approach rate, as it comes | The same, cut to a whole ms | Under 1 ms; none at most approach rates |

What this moves:

- **Judged results:** a press that lands in the last 0.5 to 1.5 ms of the old 50 window is now a miss. On the three reference plays no result changed.
- **Expected 300s, 100s and 50s:** a little fewer 300s expected, because the game's 300 window is 0.5 to 1.5 ms tighter than the unrounded one the expected side used. This brings the expected side in step with the judge's grades.
- **Map levels:** a few points up on every board (the three reference maps: General +4 to +13).
- **Ruler inputs:** the 300 window as an input, and timing errors measured against it, stay unrounded, as the rulers were fitted. Distances in circle radii shrink by 0.04%.

Every map entry and every play has to be worked out again with core 1.0.24 (the stamp `core_version` says which core made an output).

## Core 1.0.25 (2026-12-17): three additions to the prediction call. Release fit-v16 unchanged

iyc, 2026-12-17 19:04, on three points from the app session's open brief: "1. yes / 2. yes / 3. show it with a low confidence indicator"; 19:33: "Can you build these 3".
Only `predict.py` and `oops.py` changed. The rulers, the boards, the judge and the map reader are as in 1.0.24: every map entry, every judged play and every number a prediction gave under 1.0.24 is the same under 1.0.25 (checked on 120 predictions: no number differs). The own numbers carry the core's version, so they have to be made again once; they come out the same.

- **`game_accuracy`** in `expected_at_these_levels` and `predicted_for_this_player` (and in every stage), and in `played_result`: the game's own accuracy in %, from the 300s, 100s, 50s and misses with the slider ends and the slider ticks (ticks and repeats), by the game's weights (`game_rules.accuracy`). `accuracy` stays beside it as before (note results only). Spinners are in neither. `next_attempts` still moves `accuracy` only.
- **`confidence`** at the top of a prediction: `{"level": "normal" or "low", "reasons": [text]}`. Low when the rate of play is not one the model was fitted on: anything but the map's own speed and Double Time. So Half Time and every changed speed are low. The numbers are given all the same.
- **An earlier attempt with no prediction** is passed in `earlier_attempts` as `null` (or with one measure `null`, for a play with no unstable rate). It is counted as an earlier attempt, so the step for a repeat is right, and left out of the map's own offset; the trust in the offset goes by the attempts it rests on. The entries of `next_attempts` have the same fields as before. With every attempt given as before, the numbers are the same as under 1.0.24.
