// The glossary: what the words and numbers on the screens mean, in plain terms.
// One place for every definition, so a screen can stay short and link here.

export interface Term {
  /** used in links to the entry; never changes once given */
  id: string;
  name: string;
  /** other words a search should find it by */
  also?: string[];
  /** one paragraph each */
  text: string[];
  /** the section it is listed under; one of GROUPS */
  group: (typeof GROUPS)[number];
}

/** The Glossary's sections, in the order shown. Each opens and closes on its own. */
export const GROUPS = ["oO!ps numbers", "Skills", "Your plays", "Maps and mods", "Sessions and check-ins"] as const;

/**
 * What the skill entries below (ids "skill-...") were written against and approved by iyc for.
 * Each skill's meaning comes from the model release, and shifts a little with every core update.
 * app/tests/glossary.test.ts fails when the core's version or its release moves past these:
 * then redraft the skill entries from the new release, show iyc the drafts, and change these
 * two only after iyc approves them (iyc 2026-12-05: "everytime there is a core update i have
 * to re approve these entries").
 */
export const SKILLS_APPROVED = {
  /** the core's own version (CORE_VERSION in core/oops.py) */
  core_version: "1.0.25",
  /** the model release folder (core/release/<name>) */
  release: "fit-v16",
  /** who approved, and when */
  by: "iyc 2026-12-17 20:43 (entries unchanged: core 1.0.25 changes the prediction call only; release fit v16 is the same)",
};

/** The Glossary entry for a board's skill, by the board's id ("aim_control" -> "skill-aim-control"). */
export const skillTerm = (board: string) => `skill-${board.replace(/_/g, "-")}`;

/** One entry per skill: what it measures. Approved for the core in SKILLS_APPROVED. */
const SKILL_TERMS: Term[] = [
  {
    id: "skill-general",
    name: "General",
    group: "Skills",
    also: ["oO!ps", "overall"],
    text: ["The play as a whole: everything every note asks of you, whatever kind it is. It is the one number for how well you handled the map overall, and the level the other skills are compared against."],
  },
  {
    id: "skill-aim",
    name: "Aim",
    group: "Skills",
    also: ["oO!ps:aim", "jumps"],
    text: ["Getting the cursor to the next note in time on jumps. It grows with how fast the cursor has to travel between notes, and more when a move suddenly speeds up after the one before or comes in a long run of hard jumps. Close, stream-like moves count toward Spaced streams instead. Keeping time on jumps that come faster than your jump limit, the pace past which timing on jumps loosens, counts here too."],
  },
  {
    id: "skill-aim-control",
    name: "Cursor control",
    group: "Skills",
    also: ["oO!ps:cursor control"],
    text: ["Precise cursor moves when the speed of moving changes: slowing into a tight note after a fast move, or going from a still cursor into a quick one. It is about small moves and fades out beyond about two circle widths."],
  },
  {
    id: "skill-speed",
    name: "Speed",
    group: "Skills",
    also: ["oO!ps:speed", "tapping"],
    text: ["How fast you tap. It grows with taps per second, whatever the pattern, so a stream and a fast run of jumps at the same pace count the same here. Keeping time once a stream or a short burst goes past your limit for it counts here too."],
  },
  {
    id: "skill-streams",
    name: "Streams",
    group: "Skills",
    also: ["oO!ps:streams", "bursts"],
    text: ["Keeping a run of quick notes going. It grows with how fast you tap and how long the run is, up to about eight notes, and getting out cleanly at the end counts too. Uneven rhythm inside a run belongs to Finger control."],
  },
  {
    id: "skill-spaced-streams",
    name: "Spaced streams",
    group: "Skills",
    also: ["oO!ps:spaced streams"],
    text: ["Streams with the notes far apart, so the cursor has to travel while you keep tapping at pace. It grows with the spacing and the tapping speed, and with how soon the next note comes after the stream ends."],
  },
  {
    id: "skill-finger-control",
    name: "Finger control",
    group: "Skills",
    also: ["oO!ps:finger control", "rhythm", "triplets"],
    text: ["Tapping rhythms that are not plain and steady: triplets (1/3, 1/6), rhythms that mix those with straight ones, and notes where the rhythm switches onto an off-beat. Notes that sit off the beat grid, and single or double taps at a slow pace, where timing tends to loosen, count here too."],
  },
  {
    id: "skill-reading",
    name: "Reading",
    group: "Skills",
    also: ["oO!ps:reading", "approach rate", "AR"],
    text: ["Seeing what comes next in time. It grows with how crowded the screen is when a note appears, how far a note breaks from where the pattern seemed to be going, another note sitting where you would expect the real next one, and how early notes appear (approach rate). Hidden and Flashlight add their own parts."],
  },
  {
    id: "skill-slider-tech",
    name: "Slider tech",
    group: "Skills",
    also: ["oO!ps:slider tech", "sliders"],
    text: ["Following sliders: the cursor movement a slider's path asks for beyond what the follow circle lets you skip. Fast, long or twisty sliders score higher."],
  },
];

export const TERMS: Term[] = [
  {
    id: "pp",
    name: "pp",
    group: "Your plays",
    also: ["performance points"],
    text: [
      "Performance points: osu!'s own number for how good a play was. A harder map, higher accuracy, fewer misses and a longer combo all raise it.",
      "The pp shown here is worked out on your PC with the formula osu! publishes, from the map and the play's accuracy, combo, hit counts and mods. It is an estimate. In testing it matched osu!lazer's own pp to within 0.01 on all 438 plays tried, but only the number on the osu! website is official, and that one changes whenever osu! changes its formula. Settings shows which osu! release the app's copy follows.",
      "A play shows a dash instead of pp when it was failed, when it used a mod the app's copy of the formula doesn't cover (Relax, Autopilot and the fun mods that change the map), or when the map's file is no longer on this PC. Plays brought over from osu!stable can be a little off, and Flashlight plays are worked out by the same published formula but have not yet been checked against osu!lazer's own numbers. Maps that aren't ranked get a number here even though the website gives them none.",
      "pp is not part of oO!ps levels and is never used to check them.",
    ],
  },
  {
    id: "oops-sum",
    name: "oO!ps (the number on Top plays)",
    group: "oO!ps numbers",
    also: ["decaying sum", "top plays", "oO!ps:aim", "leaderboard", "total"],
    text: [
      "The big number on Top plays, written like \"14,590 oO!ps\" for General and \"12,030 oO!ps:speed\" for a skill. It is a decaying sum, built the way osu! builds a pp total.",
      "Take your best counted play on each beatmap, by its value on that skill. Rank them, best first. The best counts in full, and each one after counts 5% less than the one above it. Add them up.",
      "A beatmap counts once per mod combination: playing it again only matters if the new play is better than your best on it. The same beatmap under other mods (Hidden, Double Time and so on) is ranked as its own entry.",
      "It only goes up as you play. Because it is a sum of many plays it is far above the scale of levels and play values, and can't be compared with them.",
    ],
  },
  {
    id: "bpm-limit",
    name: "BPM limit (Speed page)",
    group: "oO!ps numbers",
    also: ["limit", "wall", "bpm wall", "timing limit", "miss limit", "single tapping", "key 1", "key 2"],
    text: [
      "The speed where your tapping falls off a cliff, measured against yourself. It is not a hard wall and not a comfort speed: it is where you are clearly worse than you are at slower speeds.",
      "Your notes are grouped by BPM as played (Double Time counted) in equal steps; steps with too few notes are left out. Your own level is how you do at the slow end. The timing limit is the BPM where the timing you keep on the notes you hit has dropped a set amount under that level. The miss limit is the BPM where your miss rate is a set multiple of your slow-speed rate; every miss counts, aim misses too. The amounts are the model release's and are printed under each graph.",
      "On the graphs, the dots are what you played in each step and the line is the same made to run one way, never better at a faster speed. A dashed upright marks a limit. \"Above 225 BPM\" means your plays stop before your limit, with 225 the fastest step that had enough notes. \"Too few notes\" means there were not enough steps to say anything.",
      "There is a graph for bursts (runs of 5 to 8 notes), streams (9 to 20), long streams (21 and more) and single tapping: jumps in a steady rhythm hit with the same key as the note before, where the BPM is the jumps' own, so 240 means notes 125 ms apart. Single tapping has no miss limit because a missed jump is an aim miss.",
      "Each graph shows both keys together and each key alone. Inside a run, a key's notes are counted only when the run was alternated, and a missed note belongs to the key whose turn it was.",
      "Short time ranges swing and often give no number, because a few weeks rarely hold enough notes near the limit. The numbers have so far been checked on one player's plays only.",
    ],
  },
  {
    id: "oops-level",
    name: "oO!ps level and points",
    group: "oO!ps numbers",
    also: ["level", "skills", "points", "board", "value"],
    text: [
      "The app's own measure of how good you are at each of nine skills (General, Aim, Cursor control, Speed, Streams, Spaced streams, Finger control, Reading, Slider tech), built from what happened on every single note of your plays. It is given in points; about 144 points is one step of the model's scale.",
      "Every play gets a value in points on each skill its map has enough of. A map has a level on each skill too: the value of a play that loses nothing on it. A play's value is never above its map's level.",
      "Your level on a skill moves a little with every counted play, up when you do better than the model expects of you on that map and down when you do worse. It needs 20 counted plays before it is treated as settled.",
      "Plays that don't count are still valued and kept: failed plays, plays that stop before the end, maps that aren't ranked, plays made while signed out, and plays with mods the model does not read.",
    ],
  },
  {
    id: "ur",
    name: "UR",
    group: "Your plays",
    also: ["unstable rate", "timing"],
    text: [
      "Unstable rate: how consistent your timing was in a play. It is the spread (standard deviation) of how early or late your hits were, in milliseconds, times 10. Lower is steadier. It says nothing about whether you were early or late on average, only how much the hits varied.",
      "The app measures it by judging the replay.",
    ],
  },
  {
    id: "judging",
    name: "Judging",
    group: "oO!ps numbers",
    also: ["judged"],
    text: [
      "Reading a replay note by note to see what happened on each one: how early or late the press was, where the cursor was, whether a slider was held to its end. UR, slider breaks and the Play inspector all come from it. It happens on this PC and nothing is sent anywhere.",
    ],
  },
  // the prediction words (iyc 2026-12-17)
  {
    id: "prediction",
    name: "Expected at these levels / Predicted for you",
    group: "oO!ps numbers",
    also: ["prediction", "predicted", "expected"],
    text: [
      "Two guesses at a play before it is made, shown side by side. \"Expected at these levels\" is what a player at your levels would get on the map. \"Predicted for you\" is the same, made with your own numbers from your plays: where you miss more or less than your levels say, and how your timing runs.",
      "A prediction is made before the play, so it knows nothing about how the play went. Counts are expected counts, so they are not whole numbers (9.7 misses). A prediction is not a score or a level and moves neither.",
      "Where a prediction shows pp, it is the pp of the score the model expects: osu!'s formula run once on the expected counts. It reads a little high against your average pp on the map, because a bad play loses more pp than a good one gains. Like all pp in the app, it is an estimate, not official pp.",
      "Predictions start once you have 50 complete plays. On a long history the app works through your older plays in the background, newest first, which can take an hour or more; the top bar shows how far it has got.",
    ],
  },
  {
    id: "played-less-predicted",
    name: "Played less predicted",
    group: "oO!ps numbers",
    also: ["against the prediction"],
    text: [
      "For one play: what you got, minus what was predicted for you. Green is better than predicted (fewer misses, higher accuracy, lower UR) and red is worse. A play you stopped early is not compared, since it covers only part of the map.",
    ],
  },
  {
    id: "accuracy-notes-only",
    name: "Accuracy (notes only)",
    group: "oO!ps numbers",
    also: ["note accuracy"],
    text: [
      "The accuracy in predictions counts the notes' 300s, 100s, 50s and misses only. Slider ends and ticks are counted apart, so it sits a little away from the accuracy on osu!lazer's score screen, most on maps with many sliders.",
    ],
  },
  {
    id: "your-shape",
    name: "Your shape",
    group: "oO!ps numbers",
    also: ["shape", "made over expected"],
    text: [
      "Per skill, the misses you made over the misses your level would expect, on the notes that skill claims. 1 is as your level says; over 1 is a weaker side, under 1 a stronger one. It shows how uneven your skills are, not whether you are getting better.",
      "It is used for predictions only: it is not a level or a score. A skill with few expected misses stays near 1 whatever happens, so read it with the counts beside it.",
    ],
  },
  {
    id: "repeat-worth",
    name: "What a repeat is worth to you",
    group: "oO!ps numbers",
    also: ["own learning", "repeat"],
    text: [
      "How much playing a map again helps you compared with the average player: 1× is the same, 2× twice as much. Given for accuracy, misses and UR, once your whole history has been worked through. It describes you; predictions do not use it.",
    ],
  },
  {
    id: "prediction-request",
    name: "Prediction request",
    group: "Sessions and check-ins",
    also: ["oops_prediction_request", "AI"],
    text: [
      "A list of up to 100 maps your AI would like real predictions on before it makes your session. Paste it where a session is pasted (Training, Pasted session), or let your AI send it through the Claude link folder (Settings). The app saves the answers where your AI can read them, or you can copy them to it.",
    ],
  },
  {
    id: "accuracy",
    name: "Accuracy",
    group: "Your plays",
    also: ["acc"],
    text: [
      "How close to perfect the hits were, as osu!lazer counted it: a 300 counts in full, a 100 as a third, a 50 as a sixth and a miss as nothing. In lazer, slider ends and slider ticks count towards it too.",
    ],
  },
  {
    id: "hits",
    name: "300 / 100 / 50 / miss",
    group: "Your plays",
    also: ["great", "ok", "meh", "hit windows", "hit window"],
    text: [
      "How many notes you hit with each result. A press close enough in time to the note is a 300 (blue), a bit further off a 100 (green), further still a 50 (orange), and outside that a miss (red).",
      "How close is close enough depends on the map's OD: about 80 ms minus 6 for each point of OD either side for a 300, 140 minus 8 for a 100, and 200 minus 10 for a 50. The coloured bands under the Play inspector's key strip show these for the play, with Double Time or Half Time taken into account.",
    ],
  },
  {
    id: "grade",
    name: "Grade",
    group: "Your plays",
    also: ["rank", "SS", "S", "A", "B", "C", "D", "F"],
    text: [
      "The letter osu!lazer gave the play. SS is 100% accuracy; S is 95% or more with no misses; A is 90% or more; B 80%; C 70%; D below that. F is a failed play.",
    ],
  },
  {
    id: "combo",
    name: "Combo",
    group: "Your plays",
    also: ["max combo"],
    text: ["The longest run of hits in a row without a miss or a slider break in the play."],
  },
  {
    id: "slider-break",
    name: "Slider break",
    group: "Your plays",
    also: ["sliderbreak"],
    text: [
      "Losing your combo on a slider without it counting as a miss: missing the slider's start, or letting go or drifting off so a tick or repeat is missed. The accuracy barely moves but the combo starts again.",
    ],
  },
  {
    id: "slider-end",
    name: "Slider end dropped, slider tick missed",
    group: "Your plays",
    also: ["slider tail", "tails", "ticks"],
    text: [
      "A slider end is dropped when you weren't holding the slider at its last moment; it costs a little accuracy but not the combo. A slider tick is one of the small dots along a slider; missing one breaks the combo.",
    ],
  },
  {
    id: "wrong-note",
    name: "Wrong-note miss",
    group: "Your plays",
    also: ["notelock", "misread"],
    text: [
      "A miss where you did press, but the press landed on another note that was on screen: usually reading the notes in the wrong order, or pressing a later note early.",
    ],
  },
  {
    id: "extra-press",
    name: "Extra press",
    group: "Your plays",
    text: ["A key press that hit nothing: no note was there to take it."],
  },
  {
    id: "mods",
    name: "Mods",
    group: "Maps and mods",
    also: ["HD", "HR", "DT", "NC", "HT", "DC", "EZ", "NF", "DA", "CL", "FL"],
    text: [
      "Changes to how a map plays, chosen before starting. The common ones: HD Hidden (notes fade out), HR Hard Rock (smaller circles, stricter timing, map flipped), DT Double Time and NC Nightcore (faster), HT Half Time and DC Daycore (slower), EZ Easy, NF No Fail, FL Flashlight, DA Difficulty Adjust (the map's settings set by hand), CL Classic (osu!stable's rules).",
    ],
  },
  {
    id: "bpm-length",
    name: "BPM and length",
    group: "Maps and mods",
    text: [
      "The map's main tempo in beats per minute, and how long it lasts from first note to last. Both are shown as played: a Double Time play shows the faster tempo and the shorter length.",
    ],
  },
  {
    id: "map-settings",
    name: "AR, CS, OD",
    group: "Maps and mods",
    also: ["approach rate", "circle size", "overall difficulty"],
    text: [
      "A map's settings. AR (approach rate) is how early a note appears before it must be hit; higher is later. CS (circle size) is how small the circles are; higher is smaller. OD (overall difficulty) is how strict the timing is; higher is stricter.",
    ],
  },
  {
    id: "session",
    name: "Session",
    group: "Sessions and check-ins",
    text: [
      "A run of plays with no gap of two hours or more between them. Current session shows the one in progress, which is the latest one if its last play was within the past two hours.",
    ],
  },
  {
    id: "attempt",
    name: "Attempt",
    group: "Sessions and check-ins",
    text: [
      "A play you started in osu!lazer that left no saved replay, usually because you restarted or quit it. oO!ps reads them from osu!lazer's own log files, so it knows when each one started, how long it stayed on the play screen (pauses and the lead-in included), and which map it was on when it can tell. It knows nothing about how the attempt went: no accuracy, no misses, no how far it got.",
      "Ticking Display attempts in Plays or Current session puts them in the list at the time they were played. Click the O! to open the map in osu!.",
      "They are only recorded from the day oO!ps first read the logs (osu!lazer keeps about a week of them), and only with osu!lazer, not osu!stable. osu!lazer's logs don't say who was playing, so on a shared PC they include everyone's.",
    ],
  },
  {
    id: "check-in",
    name: "Check-in",
    group: "Sessions and check-ins",
    text: [
      "A minute of scoring how your hands, arms and the rest of you feel before playing: body areas from 0 (nothing) to 10 (worst), general questions from 0 to 10 with 5 as ordinary. It stays on this PC and is never uploaded.",
    ],
  },
  {
    id: "map-status",
    name: "Map status",
    group: "Maps and mods",
    also: ["ranked", "loved", "graveyard", "qualified", "pending"],
    text: [
      "Where a map stands on the osu! website, as osu!lazer last knew it: Ranked and Approved maps give official pp there, Loved, Qualified, Pending and Graveyard maps don't. The Plays list marks the maps that aren't ranked.",
    ],
  },
  {
    id: "not-counted",
    name: "Not counted",
    group: "oO!ps numbers",
    also: ["off the boards"],
    text: [
      "A play that is kept and shown but will stay out of levels and boards, for instance one made while signed out or under another name, so that every counted play is known to be yours.",
    ],
  },
  ...SKILL_TERMS,
];

/** The entries a search finds: every word of the search must be in the name, the other names, or the text. */
export function searchTerms(search: string): Term[] {
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return TERMS;
  return TERMS.filter((t) => {
    const hay = [t.name, ...(t.also ?? []), ...t.text].join(" ").toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

/** Open the Glossary at an entry (the app's main script listens for this). */
export function openTerm(id: string) {
  document.dispatchEvent(new CustomEvent("oops:glossary", { detail: id }));
}

/** A word on a screen that opens its glossary entry when clicked. */
export function termLink(id: string, text: string): HTMLButtonElement {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "term";
  b.textContent = text;
  b.title = "What this means (opens the Glossary)";
  b.addEventListener("click", (e) => {
    e.stopPropagation();
    openTerm(id);
  });
  return b;
}
