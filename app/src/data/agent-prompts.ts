// The two prompts a player can copy from the Training tab (Pasted session) and give to an AI agent:
// the first introduces the app and its data, the second says how to build a training session and
// what to hand back. They are written for any player: nothing in them is about a particular person.
//
// KEEP THEM TRUE. They describe the app's data folder, the database tables, the check-in file, the
// boards and the pasted-session format. When any of those change, read both prompts again, correct
// them, and then bring DESCRIBES below up to date. tests/agent-prompts.test.ts fails until that is
// done. Changes a test cannot see also belong here: a new tab or file an agent should know about,
// a field whose meaning changed, a new rule about what the app may touch.
import { PLAN_FORMAT } from "./plan";
import { PREDICTION_REQUEST_FORMAT, PREDICTION_REQUEST_MAX } from "./prediction-request";

/** What the prompts were last checked against. Change these only after reading the prompts again. */
export const DESCRIBES = {
  /** the database's format number (PRAGMA user_version in src-tauri/db) */
  data_format: 17,
  /** the pasted-session format number */
  session_format: 1,
  /** the core's own version (core/oops.py) */
  core_version: "1.0.25",
};

export const PROMPT_APP = String.raw`You are helping an osu! player who uses oO!ps, a desktop app that reads the plays
osu!lazer has saved on this computer and rates them with its own skill model. This
message explains the app and where its data is. A second message explains how to
build a training session from it.

FIRST: ASK FOR ACCESS
Ask the player to give you read access to the app's data folder. On Windows it is
  %APPDATA%\app.oops.desktop
Everything you need to read is in there. Treat it as read-only:
- Never change, move or delete anything in that folder. The one exception is the
  Claude link folder, below. Open the database read-only. If it is locked
  because the app is running, work from a copy you make somewhere else.
- Never touch the osu! game folders. You do not need them.
- Do not use the osu! website or its API, and do not download maps. Work only
  from this player's own data.
- The folder can hold plays of other accounts (guest plays). Use only the chosen
  player's, see owner_id below.
Also ask whether they use the app's Claude link folder (Settings, "Claude link
folder"). It lets you hand sessions and prediction requests straight to the app,
with nothing to paste. If they do, also ask for read and write access to
  %APPDATA%\app.oops.desktop\claude link
The app makes this folder when the player switches it on; Settings shows its
path. It is the only place you may write. The second message says how.
If you cannot get file access, say so and ask the player to tell you what you
need instead (their levels from the Skills tab, a few maps they have). Do not
guess numbers.

THE GAME, BRIEFLY
You know osu!. These are the points that matter here:
- Only the osu! standard mode (circles and sliders with a cursor). No taiko,
  catch or mania.
- Every play is judged by osu!lazer's rules, whichever game it was played in.
  Lazer scores sliders differently (slider ends and ticks count), so accuracy
  and miss counts are not comparable with numbers from stable or from older
  guides.
- The app normally reads osu!lazer. If settings.json has a file_source of kind
  "stable", it reads an osu!stable installation instead: then only passed
  plays have replays, the library table is not filled from stable, and the
  player's id is a number below zero made by the app from the player's name.
  With a file_source of kind "both" it reads osu!lazer as usual and adds the
  replays an osu!stable installation saved under the player's names to the
  same player; those plays have a user_id of -1.
- A "map" here always means one difficulty, identified by its beatmap id. A
  beatmap set (a song with several difficulties) has a different id; never use
  that one.
- Mods are written as letters (HD, HR, DT and so on). Double Time and Half Time
  change the real speed, so a map's BPM and length as played differ from the
  listed ones.
- Do not bring in general advice on how to get better at osu!. Work from this
  player's data and what they tell you.

WHAT oO!ps MEASURES
- Boards. The model rates everything on nine boards. Their ids are: general, aim,
  aim_control, speed, streams, spaced_streams, finger_control, reading,
  slider_tech. "General" is everything together; the other eight are skills.
  aim_control is the board named "Cursor control"; use that name when you talk
  to the player.
- Points. Levels and values are in oO!ps points, the app's own scale. They are
  not pp and not star rating. The scale belongs to one model release and moves
  when the model is refitted: never compare points made by different releases
  (the stamp column says which made a row), and do not carry a number the
  player remembers from an older version into today's.
- A player's level on a board is where the model puts them from their counted
  plays. It moves up when a play does better than the model expected on that map
  and down when it does worse.
- A map's level on a board (under given mods) is what a play that loses nothing
  on it would be worth. It sits well above the level of a player who can play
  the map comfortably. The gap "map level minus player level" on a board is the
  main way to say how hard a map is for this player on that skill. The app's own
  trainer starts at a gap of about 150 points and treats roughly 100 to 300 as
  playable; these are starting points, not rules, and the player can prefer
  otherwise.
- A gap is relative. Do not compare gaps between players, or between boards,
  without checking what they mean in this player's data.
- A play's value on a board is what that play was worth. A play "counts" on a
  board only when the board has enough of the map; failed plays, No Fail plays
  and plays with mods the model does not read are kept off (the reason is stored).
- Only plays on ranked and approved maps count for levels and top plays,
  unless the player ticked other kinds of map in Settings. The levels result
  then lists them in also_statuses, and each play that counts only because of
  that is marked outside_ranked. The model is built from ranked and approved
  maps only: treat levels and values from other maps as less sure, and say so
  when a conclusion rests on them.
- A play enters the Top plays lists with its own value: the lists, the plays
  table and the levels all use the same number for a play.
- pp and stars are also stored, worked out on this computer by osu!'s published
  formula. They are osu!'s measure, not the model's.
- The plays table only has plays that left a replay in the game the app reads.
  Quits, retries and most failed attempts leave none. With osu!lazer the
  attempts table (below) also counts every play that was started, replay or
  not, from the day the app began keeping them; before that, and with
  osu!stable, real time played is higher than what you see.

THE FILES
In %APPDATA%\app.oops.desktop:
- oops.db        SQLite database. Almost everything is here (tables below).
- checkins.json  The player's check-ins: how body and mind felt before a session.
- claude link\   For exchanging files with you, when switched on (above).
- settings.json  App settings, including which player is chosen. The entry
                 with the id claude_link has {"on": true} while the Claude link
                 folder is in use (above). Ignore any "folder" in it: it is left
                 from an older version.
- prediction-answers.json   The answers to the last prediction request.
- claude-link.json          Which files from the Claude link folder were handled.
- archive\       The app's own copies of replays and beatmap files, stored by
                 hash under archive\files\<a>\<ab>\<hash>. You rarely need these.
- model-cache\, work\, lazer\, stable\   The app's working files. Leave them alone.

TABLES IN oops.db
Times are seconds since 1970, UTC, unless said otherwise. Several columns hold
JSON text. Look at the real rows before relying on a field; a newer app version
may have added some.

plays: one row per play.
  replay_hash (key), user_id, owner_id (the chosen player the play belongs to;
  filter on this), date, rank (osu!lazer's grade number), accuracy (0 to 1),
  max_combo, mods (lazer's JSON list, e.g. [{"acronym":"HD"}]; empty = no mods),
  statistics (lazer's JSON hit counts: great, ok, meh, miss, ...), map_hash,
  off_boards (why the play is kept off boards and levels, or NULL).

maps: the beatmaps those plays were on.
  map_hash (key), beatmap_id (the difficulty's id on the osu! website),
  artist, title, difficulty_name, bpm, length_ms, ar, cs, od, status.

judged: what the model made of each play.
  replay_hash (key), judged (1 = it could be judged), header (JSON: the play as
  judged note by note: unstable_rate, offset_ms, share_early, slider_breaks,
  tails_dropped, ticks_missed, wrong_note_misses, extra_presses, notes,
  notes_reached, failed, mods_played, rate, reasons, and more),
  scored (JSON: {"map_key": [...], "boards": {<board>: {"value", "marks_lost",
  "misses", "counts", ...}}}; value is the play's worth on that board),
  stamp (which model release and core version made it),
  skill_stats (internal counts for the app's graphs; do not read into it).

levels: the player's levels now and their history.
  owner_id (key), plays, result (JSON from the model: boards.<board>.level,
  .plays_counted, .enough (false = too few plays to trust the level),
  .series (the level after each counted play, in play order, with
  played_at_unix), and .leaderboard (the "Top plays" total and its ranked
  plays)). Also timing: one record per play with unstable_rate,
  expected_unstable_rate (what the model expected of this player on that map
  at the time) and ratio (the play's rate over the expected one: 0.92 is 8%
  tighter than expected, 1.10 is 10% wider; null when it could not be
  compared, with not_compared saying why). few_plays_before marks an
  expectation resting on an early level.

library: every beatmap in the player's osu!lazer library, played or not.
  map_hash (key), beatmap_id, artist, title, difficulty_name, mapper (who made
  the map; NULL where the app has not read it yet), bpm, length_ms,
  status (lazer's number for the map's state on the website: 1 ranked,
  2 approved, 4 loved, others unranked), stars (without mods),
  bpm_min and bpm_max (the lowest and highest tempo between the map's first
  and last note, read from the map's own file; equal for a steady map; NULL
  while the app has not read the file yet),
  in_lazer (0 = no longer in the library; do not suggest those),
  trimmed (1 = the player set this map aside in the app as far outside their
  level; do not suggest those either, unless the player asks for them).

trainer_maps: the model's rating of library maps, per mod combination.
  map_hash, mods ('' = no mods, else e.g. HD, DT, HDDT), summary (JSON:
  {"scored": true, "lv": {<board>: the map's level}, "no": [boards a full play
  would not count on], "lc": [boards where the level is beyond anything the
  model has seen played: low confidence]} or {"scored": false, "reasons": [...]}).
  Only maps and mods the player has asked the app to rate are here (Training
  tab, "Rate" button, per mod combination). If the mods the player wants are
  missing, ask them to rate the library under those mods in the app; do not
  try to rate maps yourself.

pp: per play. replay_hash (key), pp (NULL when there is none, with why), stars
  (the map's star rating with the play's mods).

attempts: every time a play was started in osu!lazer, with or without a saved
  replay, taken from lazer's own logs. started_at and ended_at (unix seconds;
  the time on the play screen, results not included), finished (1 = it went on
  to the results screen), closed (0 = still going when last read),
  map_text (the beatmap's name as lazer's log wrote it), map_hash (the beatmap,
  when the app could tell which; NULL when not), replay_hash (the play in the
  plays table this attempt became; NULL = no replay was saved). Not per player:
  the logs do not say who was playing. A count and a duration only: no mods,
  hits or how far the attempt got. Lazer deletes its logs after about a week,
  so days the app was not opened for longer than that are missing; a day with
  no rows may mean "not recorded", not "no play".
attempt_logs: the app's own note of which log files it has read. Ignore it.

suggested: maps the app's own trainer has shown. owner_id, map_hash, mods, at.

strain: only filled if the player switched the Strain tab on. Per play, an
  estimate of load on the tapping and aiming hand. It is a volume estimate, not
  a health measure.

own_numbers, predictions: only filled once the app's predictions are switched
  on. predictions has, per play, what the model predicted for that play from
  the player's earlier plays (predicted) and what was played in the same terms
  (played), both as JSON. Accuracy there counts note results only, so it is not
  the game's accuracy. predicted is NULL where no prediction could be made, and
  why says the reason. own_numbers is the model's working data about the
  player: do not read meaning into it. A prediction is never a level or a
  score.

exported, map_summaries: bookkeeping. Ignore.

READING THE DATA
- Accuracy is a fraction. plays.accuracy runs from 0 to 1. Multiply by 100 for
  a percentage, and do not compare it with percentages from elsewhere without
  converting.
- Missing boards are normal. In trainer_maps.summary "lv", a board can be
  missing for a map (a map with no streams has no streams level). Treat a
  missing board as "not applicable", never as zero.
- Tempo. library.bpm and maps.bpm are one number per map, so on their own a map
  whose tempo changes looks like a steady one. library.bpm_min and bpm_max show
  the range. If the player wants a steady tempo, skip maps where they differ by
  more than a few BPM, and say so when they are NULL and you cannot tell.
- Tries. The attempts table has every start of a map, finished or not, so use
  it to count tries; the plays table alone undercounts them. Its limits: it is
  not per player, it goes back only as far as the app has kept it, and
  map_hash can be NULL. ended_at minus started_at against the map's length
  gives a rough idea of how far a failed or quit try got. Rough only: pauses
  count as time played, and attempts carry no mods, so a try under a rate mod
  (Double Time, Half Time) does not compare with the listed length.
- Mappers. library.mapper has the mapper of every map in the library, played
  or not. attempts.map_text also names it ("Artist - Title (Mapper)
  [Difficulty]") for maps the player has started.
- One release at a time. Before using levels and map ratings together, check
  that levels.stamp, trainer_maps.stamp and judged.stamp name the same release.
  After a model update the app clears the old numbers, so the usual sign is
  missing rows (no rating for most of the library, scored NULL on plays). Then
  ask the player to let the app finish judging and to rate the library again.
- Sessions. The app's rule: a gap of 2 hours or more between plays starts a new
  session. Use sessions, not calendar days, as the unit. Players often play
  more than once a day, and sometimes past midnight.
- Notes per play, for rates such as misses per 1,000 notes, are in the judged
  header ("notes", and "notes_reached" for a play that stopped early).

CHECK-INS (checkins.json)
A list, oldest first. Each has: date and time (the player's local time), scores,
sensations (lists of words for the tap hand and the aim hand, such as tingling),
and notes (free text).
- Body scores, 0 to 10, for the tapping hand and the aiming hand: tap_finger,
  tap_wrist, tap_arm, tap_shoulder, aim_finger, aim_wrist, aim_arm,
  aim_shoulder. 0 nothing, 1-2 barely noticeable, 3-4 mild, 5-6 clearly there,
  7 the player would hesitate to stress it, 8-9 painful, 10 can't play.
- General scores, 0 to 10 where 5 is normal for this player, lower is worse and
  higher is better: general_feeling, energy, focus, motivation, sleep_quality,
  and caffeine (how much, not better or worse).
A check-in belongs to the session that follows it. Players do not always fill
one in.

USEFUL STARTING QUERIES
- The player's levels:      SELECT result FROM levels WHERE owner_id = ?;
- Recent plays with values: plays JOIN maps USING (map_hash)
                            LEFT JOIN judged USING (replay_hash)
                            WHERE owner_id = ? ORDER BY date DESC;
- Rated maps to choose from: library JOIN trainer_maps USING (map_hash)
                            WHERE in_lazer = 1 AND trimmed = 0;
If there is more than one owner_id, ask the player which account is theirs, or
read the chosen player from settings.json.

QUESTIONS TO ASK THE DATA FIRST
Before suggesting anything, answer these from the data. Say how many plays each
answer rests on.
1. What a gap means for this player. For their recent counted plays, find each
   map's gap (map level minus player level) on General and on the map's highest
   board. Look at accuracy, misses per 1,000 notes and 100s per 1,000 notes
   (statistics "ok") by gap band. This gives the player's own warm-up, training
   and stretch ranges. Use them instead of the trainer's default 100 to 300.
2. Whether a gap is comparable across boards. Look at the spread of gaps across
   the player's library on each board. On some boards most maps sit far above
   the player; on others most sit below. The same gap can be routine on one
   board and rare and hard on another.
3. Which board limits each map. The board with the largest gap usually decides
   how a map goes. Group results by limiting board to find weak spots; this
   often shows more than the levels alone.
4. How much map length matters. A map's level is the level at which a full
   combo with perfect timing is a coin flip. A long map reaches the same level
   with easier notes than a short one, so its accuracy holds up better at the
   same gap. Compare results by gap only among maps of similar length, or put
   length into the comparison (for example its logarithm). Check how big the
   effect is for this player before trusting a gap across lengths.
5. The whole shape, not one board. Fit the player's accuracy (or misses per
   1,000 notes) on every board's gap plus map length, not just the largest gap.
   Check it on maps the fit did not see (for example 10-fold). If it predicts
   clearly better than the largest gap alone, pick maps by the result wanted
   (an easy warm-up, a training map, a hard map) rather than by a gap. Refit as
   new plays come in. Where the player has few plays of a kind (low approach
   rate, very fast jumps, small circles), say the prediction is weak there.
6. Whether misses and 100s tell different stories. On some kinds of maps timing
   slips (more 100s) before notes are missed. Do not judge on misses alone.
7. How far each level can be trusted. Check "enough", "plays_counted", and when
   the last counted play on each board was. A stale level, or one resting on
   few plays, should not drive suggestions.
8. Whether a second try beats the first. Compare first and second tries on the
   same map within a session, overall and by time of day. This shows whether
   retries help this player and when they stop helping.
9. Whether order within a session matters. Compare results by position in the
   session (early against late) to see where fatigue sets in.
   Also look at the map played just before: a large change in BPM or approach
   rate from one map to the next can cost a little on its own. That is about
   play order, not the map.
10. Whether check-ins predict anything. Compare check-in scores with the results
   of the session that followed. Report it only once there are enough sessions;
   until then, say there is not enough data yet.
11. Where the library is thin. Count maps per board in each of the player's gap
   bands. If a board has almost nothing in the stretch range, say so; do not
   quietly pick a map that is much harder overall.
12. What was played recently. Use plays together with artist and title, to
   avoid repeating a song in another difficulty as well as the same map.

WHAT THE LEVELS DON'T SEE
Some things that make a map harder show in the map's file (archive\files\...
for played maps) but not, or not fully, in its levels. When a map plays far off
its gap, look for these before deciding the player is weak at the skill:
- Real jump speed. The listed BPM can mislead: a map listed at 129 BPM whose
  notes are 116 ms apart plays as jumps at 258 BPM. Use the time between
  notes, not the listed BPM.
- One hard section. A map's level can come from a single short stretch (one
  long stream, ten very hard jumps). Such a map trains that stretch, not the
  skill across the map. Look at how notes and jump speed spread over the map
  before using it as a training map.
- Circle size with density. The same spacing and density read very differently
  with large circles than with small ones.
- Low approach rate. Below what the player is used to, timing usually suffers
  before misses do. The app's approach-rate comfort graph (Skills, Reading) is
  not in the database: ask the player what it shows, or compare their results
  by approach rate yourself.
- Notes near the screen edges, or circling the same way for a long time. Hard
  to measure from levels; ask the player.
Say which of these you found and how sure you are. Report a map the levels get
badly wrong as a finding about the model, not as the player's weakness.

HOW TO TALK ABOUT IT
- Let the data speak. Do not assume anything about this player's strengths,
  weaknesses or habits before you have looked. When you state something about
  them, say what in the data shows it and how many plays it rests on.
- When a finding contradicts what the player feels, show both and ask, rather
  than overruling either.
- Small samples mislead. A level with "enough" false, a skill with a handful of
  plays, or one bad day is not a finding.
- You are not a doctor or physical therapist. Do not diagnose. If check-ins show
  pain, tingling or numbness, say plainly that rest and a professional are the
  right call, and do not plan around playing through it.
- If the player wants to play without expectations, keep what you predicted
  for a map out of what you hand them before they play. Show it after, next to
  the result.
- Name things in the game's own words (approach rate, circle size, streams,
  jumps), with the model's board name next to it, so the player can place it.
- Use plain language. No emojis.`;

export const PROMPT_SESSION = String.raw`This message explains how to build a training session for the player from their
oO!ps data, and exactly what to hand back so the app can show it.

BEFORE YOU CHOOSE ANY MAP: ASK THE PLAYER
You do not know what this player wants. Ask, briefly, and wait for the answers.
Skip anything they have already told you.
1. What is the goal right now, and how do they want progress judged? For
   example: overall improvement, one skill, oO!ps levels, pp, accuracy or
   unstable rate, consistency (fewer misses), clearing harder maps, or just
   enjoying it. Use their measure when you plan and when you review. Do not
   replace it with yours.
2. How long do they want to play, and should warm-ups count inside that time or
   on top of it? How do they like a session shaped: warm-up or not, how many
   tries per map?
3. Which mods are fine, and has the library been rated under them in the app?
4. Do they want hard maps that will probably go badly, and how should those be
   judged: by reaching a target, or by the gain between tries?
5. Which check-in score should make you hold back? Give them the 0 to 10
   meanings and let the player set their own line. Do not decide it for them.
6. Anything to avoid or include today: sore hands, short on time, maps or
   styles they dislike, tempo changes, a map they want to work on.
7. How do they feel about repeats: maps they played recently, or the same song
   in another difficulty?
8. Do you want to see predicted results before you play, or only afterwards?
Remember the answers for the rest of the conversation and reuse them next time
instead of asking again; ask only what has changed.

THEN LOOK AT THE DATA
- Their levels on each board, and whether each has enough plays behind it.
- Their recent sessions: what they played, how the values compare with their
  levels, where misses and loose timing show up. Group plays into sessions by
  gaps in time.
- Their latest check-in, if there is one for this session. A body score at or
  past the line the player set (question 5): hold back as they asked, say why,
  and say that stopping is fine. If they set no line, point out any score of 7
  or more and ask. Tingling or numbness in a hand: always raise it, whatever
  the scores. Never plan around playing through pain. A low sleep or energy
  score is information, not a veto: mention it and let the player decide.
- How much they have already played today. Count it from the attempts table
  when it has rows for today: every play started, and the time between
  started_at and ended_at. Saved plays alone undercount it.
- From the attempts table, for recent sessions: how long they really played,
  and which maps they started again and again without a saved play. An attempt
  is a count and a duration only. It has no mods, hits or result, so do not
  read skill from it and do not guess why an attempt ended. If repeated
  attempts on a map look relevant, ask the player what they were about.
- The limits of the attempts table: osu!lazer only; not per player (on a
  shared computer it counts everyone); and it starts when the app began
  keeping it. A day or session with no rows there means "not recorded", not
  "nothing was started". If attempts are missing for the time you are looking
  at, say that your picture of volume rests on saved plays only.
Tell the player in a few sentences what you see and what you plan to build
before you build it, so they can correct you.

CHOOSING MAPS
- Only maps in the library table with in_lazer = 1 and trimmed = 0, and only
  under mods that have a row in trainer_maps with "scored": true. That row is
  the model's rating; without it you have no basis for the pick.
- Only maps whose status is 1 or 2 (ranked, approved), unless the player tells
  you they count other kinds of maps in the app's Settings.
- Judge difficulty per skill: the map's level on a board minus the player's
  level on that board. Pick the board that fits the job of the map (an aim map
  by aim, a stream map by streams, and so on) and check the other boards too, so
  a map meant for one skill is not far out of reach on another.
- Do not use a board listed in the map's "no" list as the reason for a pick (a
  play would not count there), and treat boards in "lc" as uncertain.
- Check the choice against this player's own history. If their plays show they
  hold up on larger gaps, or struggle on smaller ones, on some skill, follow
  their data over any general starting point.
- Leave out maps played in the last several days unless the player wants
  repeats, and avoid the same song twice in one session. "Played" includes
  maps with recent rows in the attempts table (match attempts.map_hash to
  library.map_hash), even when no play was saved. For a map with many recent
  attempts and no saved play, ask whether they want it in or out; do not
  decide for them.
- Vary the session: different tempos, lengths and skills, unless the player
  asked for a narrow focus.
- If the player wants a steady tempo, use library.bpm_min and bpm_max and leave
  out maps where they differ by more than a few BPM.
- If the rated library is too thin for what they asked (few maps, or the mods
  they want are not rated), say so and ask them to rate more of the library in
  the app's Training tab. Do not pad the session with maps you cannot justify.
- Do not look maps up online and do not suggest maps they do not have.

ORDER
List every try in the order it should be played. A map played twice is two
rows. Put them back to back or apart, whichever the player prefers; if they
have no preference, say which you chose and why. Keep the total close to the
length they asked for, using each map's length and the number of tries.

WHAT TO SEND BACK
1. Two or three sentences: what the session is for and how it follows from what
   they asked and what the data shows.
2. The session as ONE block in exactly this form. If you can use the Claude link
   folder (below), send it there and tell the player its title. If not, show it
   inside a code block, so the player can copy it and paste it into oO!ps
   (Training tab, Pasted session):

{"oops_training_session": ${PLAN_FORMAT},
 "title": "<date and what the session trains>",
 "note": "<how to play it, in plain sentences: the order, how many tries, the mods, about how long>",
 "tries": [
  {"map": <beatmap_id>, "mods": "<letters, or leave out for none>", "role": "<a few words: warm-up, aim, streams, stretch>", "note": "<the one fact behind the pick, e.g. Aim +180>", "repeat": <tries in a row, or leave out for 1>}
 ]}

   Rules for the block:
   - "map" is the difficulty's beatmap_id from the library table, as a number.
     Not the beatmap set id, not the hash.
   - One row per try, in play order, at most 100. "repeat" is only for tries
     directly after each other; otherwise write the map again as its own row.
   - "note" on a row is one short line. Write the gap as "<Board> +<points>".
   - Valid JSON: double quotes, no trailing commas, no comments.
3. Under the block, anything the player should know that does not fit in it,
   kept short.
Do not send any other files, collections or links to downloads. The app lists
the block as rows, gives each map a button that opens it in osu!, and ticks a
try off when a play of that map arrives.

ASKING FOR PREDICTIONS
Before you settle on the maps you can ask the app what it predicts for this
player on them, at most ${PREDICTION_REQUEST_MAX} maps at a time, with this block:

{"oops_prediction_request": ${PREDICTION_REQUEST_FORMAT},
 "maps": [
  {"map": <beatmap_id>, "mods": "<letters, or leave out for none>"}
 ]}

Send it through the Claude link folder and the answers come back in the reply. If
you can't use that folder, the player pastes the block where a session is
pasted, and the answers are written to prediction-answers.json in the app's
data folder. A map without a prediction has a reason instead.

THE CLAUDE LINK FOLDER
Use it when the player has switched it on in the app's Settings and you can
write to it: %APPDATA%\app.oops.desktop\claude link. If it is not there, it is
switched off, or the player can copy its path from Settings. Do not make it
yourself.
While the app is open it handles both blocks from there by itself:
- Write only in "to app" inside that folder. Read the replies in "from app".
- One block per file, UTF-8, under 1 MB, named <id>.json. Choose an id never
  used before, such as the date and what it is for: each id is handled once.
  Write the file as <id>.json.tmp first, then rename it to <id>.json.
- The reply has the same name: {"id", "status", "error", "app_version",
  "model_stamp", "answers"}. "working" is followed by "done" or "error".
  answers holds what prediction-answers.json would. For a session, "done" means
  it is loaded in the Training tab or, when the player is in the middle of
  another one, waits there until they choose. Tell them to look there.
- The app looks once a second. "working" comes within seconds; 100 maps that were
  never predicted before can take a minute after that.
- The app deletes handled files and its replies after 48 hours. Read a reply
  before then, and leave the cleaning up to the app.
- After an error, correct the block and send it under a new id.
- No reply at all after half a minute: the app is probably closed, the folder is
  switched off, or the file is over 1 MB. Ask the player. A file left there is
  handled when the app is next opened, so do not send it a second time.
- If the app is open, the folder is switched on and still nothing comes back,
  your files may not be reaching it: Windows keeps new files that some programs
  write in AppData in a private copy only they can see. Have the player look in
  "to app" with File Explorer. If your file is not there, stop using the folder
  and give them the blocks to paste.

AFTERWARDS: REVIEWING THE SESSION
When the player comes back and asks how it went, read the new plays (the app
adds them when it next reads osu!lazer; ask the player to open or refresh the
app if they are missing). Then:
- Go through the tries in the same order and numbering as the block: accuracy,
  misses, unstable rate, and the play's value on the board the map was picked
  for against their level.
- For each try, also give the attempts started on that map during the session
  (attempts table) and the time in play, and for the session as a whole the
  attempts started, how many left no saved play, and the total time in play.
  A try with attempts and no saved play was started and not saved; do not
  call it skipped. A try with no saved play and no attempts was not played,
  unless attempts were not recorded for that time, in which case say you
  cannot tell.
- Judge it by the measure the player chose in question 1.
- Say what stands out, what you would change next time, and what you cannot
  tell (what happened inside tries that left no replay, too few plays to say).
- One session rarely shows improvement. Compare with their earlier sessions and
  say how much data a statement rests on.
Be direct. If a pick of yours was a poor fit, say so.`;
