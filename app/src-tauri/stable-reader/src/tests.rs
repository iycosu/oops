//! The files here are made up, byte by byte, from osu!'s published layouts.
//! No real installation was at hand when this was written (2026-12-08).

use super::*;

fn s(out: &mut Vec<u8>, text: Option<&str>) {
    match text {
        None => out.push(0),
        Some(t) => {
            out.push(0x0b);
            let mut n = t.len();
            loop {
                let b = (n & 0x7f) as u8;
                n >>= 7;
                if n == 0 {
                    out.push(b);
                    break;
                }
                out.push(b | 0x80);
            }
            out.extend_from_slice(t.as_bytes());
        }
    }
}

struct Play<'a> {
    mode: u8,
    version: i32,
    map_md5: &'a str,
    player: &'a str,
    hits: (u16, u16, u16, u16),
    mods: u32,
    date: i64,
    online: i64,
    frames: &'a [u8],
}

fn osr(p: &Play) -> Vec<u8> {
    let mut o = vec![p.mode];
    o.extend(p.version.to_le_bytes());
    s(&mut o, Some(p.map_md5));
    s(&mut o, Some(p.player));
    s(&mut o, Some("0123456789abcdef0123456789abcdef"));
    for n in [p.hits.0, p.hits.1, p.hits.2, 7, 3, p.hits.3] {
        o.extend(n.to_le_bytes());
    }
    o.extend(1_234_567i32.to_le_bytes());
    o.extend(321u16.to_le_bytes());
    o.push(0);
    o.extend(p.mods.to_le_bytes());
    s(&mut o, Some(&"0|1,".repeat(300))); // a life bar long enough to need a two-byte length
    o.extend((p.date * 10_000_000 + UNIX_TICKS).to_le_bytes());
    o.extend((p.frames.len() as i32).to_le_bytes());
    o.extend_from_slice(p.frames);
    if p.version >= 20140721 {
        o.extend(p.online.to_le_bytes());
    } else if p.version >= 20121008 {
        o.extend((p.online as i32).to_le_bytes());
    }
    o
}

struct Map<'a> {
    md5: &'a str,
    folder: &'a str,
    file: &'a str,
    title: &'a str,
    status: u8,
    id: i32,
    mode: u8,
}

/// A beatmap list in the layout of the given version.
fn osu_db(version: u32, maps: &[Map]) -> Vec<u8> {
    let mut o = Vec::new();
    o.extend(version.to_le_bytes());
    o.extend(3u32.to_le_bytes());
    o.push(1);
    o.extend(0i64.to_le_bytes());
    s(&mut o, Some("someone"));
    o.extend((maps.len() as u32).to_le_bytes());
    let old = version < 20140609;
    for m in maps {
        let mut e = Vec::new();
        s(&mut e, Some("Artist"));
        s(&mut e, None);
        s(&mut e, Some(m.title));
        s(&mut e, Some("タイトル"));
        s(&mut e, Some("mapper"));
        s(&mut e, Some("Insane"));
        s(&mut e, Some("audio.mp3"));
        s(&mut e, Some(m.md5));
        s(&mut e, Some(m.file));
        e.push(m.status);
        e.extend([0u8; 6]);
        e.extend(0i64.to_le_bytes());
        if old {
            e.extend([9u8, 4, 6, 8]);
        } else {
            for v in [9.3f32, 4.2, 6.0, 8.5] {
                e.extend(v.to_le_bytes());
            }
        }
        e.extend(1.4f64.to_le_bytes());
        if !old {
            for list in 0..4u32 {
                let n = if list == 0 { 2u32 } else { 0 };
                e.extend(n.to_le_bytes());
                for k in 0..n {
                    e.push(0x08);
                    e.extend((k * 64).to_le_bytes());
                    if version >= 20250107 {
                        e.push(0x0c);
                        e.extend(5.5f32.to_le_bytes());
                    } else {
                        e.push(0x0d);
                        e.extend(5.5f64.to_le_bytes());
                    }
                }
            }
        }
        e.extend(100u32.to_le_bytes());
        e.extend(123_456u32.to_le_bytes());
        e.extend(0u32.to_le_bytes());
        e.extend(2u32.to_le_bytes());
        e.extend([0u8; 34]); // two timing points
        e.extend(m.id.to_le_bytes());
        e.extend(55i32.to_le_bytes());
        e.extend(0i32.to_le_bytes());
        e.extend([9u8; 4]);
        e.extend(0u16.to_le_bytes());
        e.extend(0.7f32.to_le_bytes());
        e.push(m.mode);
        s(&mut e, Some("source"));
        s(&mut e, Some("some tags here"));
        e.extend(0u16.to_le_bytes());
        s(&mut e, None);
        e.push(0);
        e.extend(0i64.to_le_bytes());
        e.push(0);
        s(&mut e, Some(m.folder));
        e.extend(0i64.to_le_bytes());
        e.extend([0u8; 5]);
        if old {
            e.extend(0u16.to_le_bytes());
        }
        e.extend(0u32.to_le_bytes());
        e.push(0);
        if version < 20191106 {
            o.extend((e.len() as u32).to_le_bytes());
        }
        o.extend(e);
    }
    o.extend(1u32.to_le_bytes());
    o
}

fn everything(folder: &Path) -> Vec<(String, Vec<u8>)> {
    let mut out = Vec::new();
    let mut todo = vec![folder.to_path_buf()];
    while let Some(dir) = todo.pop() {
        for e in fs::read_dir(&dir).unwrap().flatten() {
            if e.path().is_dir() {
                todo.push(e.path());
            } else {
                out.push((e.path().to_string_lossy().into_owned(), fs::read(e.path()).unwrap()));
            }
        }
    }
    out.sort();
    out
}

fn temp(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("oops-stable-{name}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    dir
}

#[test]
fn the_beatmap_list_is_read_in_every_layout() {
    let maps = [
        Map { md5: "AAAA", folder: "1 Artist - Song", file: "song [Insane].osu", title: "Song", status: 4, id: 111, mode: 0 },
        Map { md5: "bbbb", folder: "2 Other", file: "other.osu", title: "Other", status: 7, id: 0, mode: 3 },
    ];
    for version in [20130815u32, 20160408, 20210520, 20250108] {
        let list = map_list(&osu_db(version, &maps)).unwrap_or_else(|e| panic!("{version}: {e}"));
        assert_eq!(list.len(), 2, "{version}");
        assert_eq!(list[0].md5, "aaaa");
        assert_eq!((list[0].folder_name.as_str(), list[0].file_name.as_str()), ("1 Artist - Song", "song [Insane].osu"));
        assert_eq!((list[0].title.as_deref(), list[0].difficulty_name.as_deref(), list[0].beatmap_id), (Some("Song"), Some("Insane"), Some(111)));
        assert_eq!((list[0].status, list[0].mode, list[0].length_ms), (4, 0, 123_456.0));
        assert_eq!((list[1].status, list[1].mode, list[1].beatmap_id), (7, 3, None));
        if version >= 20140609 {
            assert!((list[0].ar - 9.3).abs() < 1e-5 && (list[0].od - 8.5).abs() < 1e-5 && (list[0].cs - 4.2).abs() < 1e-5);
        } else {
            assert_eq!((list[0].ar, list[0].cs, list[0].od), (9.0, 4.0, 8.0));
        }
    }
    // a list cut short is an error in plain words, not a crash
    let whole = osu_db(20210520, &maps);
    assert!(map_list(&whole[..whole.len() / 2]).unwrap_err().contains("ends early"));
    assert_eq!([lazer_status(4), lazer_status(5), lazer_status(6), lazer_status(7), lazer_status(2), lazer_status(1), lazer_status(0)], [Some(1), Some(2), Some(3), Some(4), Some(0), Some(-3), None]);
}

#[test]
fn a_replay_file_gives_its_own_facts() {
    let play = Play { mode: 0, version: 20210520, map_md5: "ABCD", player: "Some One", hits: (900, 40, 5, 2), mods: 8 | 64 | 512, date: 1_700_000_000, online: 4_000_000_000, frames: b"cursor data" };
    let head = replay_head(&osr(&play)).unwrap();
    assert_eq!((head.mode, head.map_md5.as_str(), head.player.as_str()), (0, "abcd", "Some One"));
    assert_eq!((head.n300, head.n100, head.n50, head.miss, head.max_combo, head.score), (900, 40, 5, 2, 321, 1_234_567));
    assert_eq!((head.mods, head.date, head.online_id), (8 | 64 | 512, 1_700_000_000, 4_000_000_000));
    // older files: a 4-byte online id, or none at all
    assert_eq!(replay_head(&osr(&Play { version: 20130101, online: 77, ..play })).unwrap().online_id, 77);
    assert_eq!(replay_head(&osr(&Play { version: 20110101, ..play })).unwrap().online_id, 0);
    assert!(replay_head(b"not a replay").is_err());
    // mods as lazer writes them: Classic first, Nightcore without Double Time, Perfect without Sudden Death
    assert_eq!(mods_json(8 | 64 | 512), r#"[{"acronym":"CL"},{"acronym":"HD"},{"acronym":"NC"}]"#);
    assert_eq!(mods_json(32 | 16384 | 16), r#"[{"acronym":"CL"},{"acronym":"HR"},{"acronym":"PF"}]"#);
    assert_eq!(mods_json(0), r#"[{"acronym":"CL"}]"#);
    // grades by stable's rule, numbered as lazer numbers them
    let g = |hits: (u16, u16, u16, u16), mods: u32| grade(&replay_head(&osr(&Play { hits, mods, ..play })).unwrap());
    assert_eq!([g((100, 0, 0, 0), 0), g((100, 0, 0, 0), 8), g((95, 5, 0, 0), 0), g((95, 5, 0, 0), 1024)], [6, 7, 4, 5]);
    assert_eq!([g((95, 4, 0, 1), 0), g((85, 15, 0, 0), 0), g((85, 14, 0, 1), 0), g((75, 25, 0, 0), 0), g((65, 30, 0, 5), 0), g((50, 40, 0, 10), 0)], [3, 3, 2, 2, 1, 0]);
    assert!((accuracy(&head) - (900.0 * 300.0 + 40.0 * 100.0 + 5.0 * 50.0) / (947.0 * 300.0)).abs() < 1e-12);
}

#[test]
fn a_player_id_is_made_from_the_name() {
    assert_eq!(player_id("Some One"), player_id("  some one "));
    assert_ne!(player_id("Some One"), player_id("Someone"));
    for name in ["a", "Some One", "ユーザー", ""] {
        let id = player_id(name);
        assert!(id < -1 && id > -(1i64 << 53), "{name}: {id}");
    }
}

#[test]
fn plays_are_listed_and_their_files_copied_without_touching_the_installation() {
    let root = temp("install");
    let (folder, work, store) = (root.join("osu!"), root.join("work"), root.join("archive"));
    let songs = root.join("elsewhere").join("My Songs");
    fs::create_dir_all(folder.join("Data").join("r")).unwrap();
    fs::create_dir_all(songs.join("1 Artist - Song")).unwrap();
    // the Songs folder was moved: stable's settings file says where
    fs::write(folder.join("osu!.me.cfg"), format!("Volume = 50\r\nBeatmapDirectory = {}\r\n", songs.display())).unwrap();
    fs::write(folder.join("osu!.cfg"), "BeatmapDirectory = nowhere").unwrap();
    let played = b"osu file format v14\n[HitObjects]\n1,2,3\n".to_vec();
    let changed = b"osu file format v14\n[HitObjects]\n9,9,9\n".to_vec();
    fs::write(songs.join("1 Artist - Song").join("played.osu"), &played).unwrap();
    fs::write(songs.join("1 Artist - Song").join("changed.osu"), &changed).unwrap();
    let (md5_played, md5_old) = (md5_hex(&played), md5_hex(b"the version that was played, since replaced"));
    assert_eq!(md5_hex(b""), "d41d8cd98f00b204e9800998ecf8427e");
    assert_eq!(sha256_hex(b""), "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    let maps = [
        Map { md5: &md5_played.to_uppercase(), folder: "1 Artist - Song", file: "played.osu", title: "Song", status: 4, id: 111, mode: 0 },
        Map { md5: &md5_old, folder: "1 Artist - Song", file: "changed.osu", title: "Changed", status: 2, id: 222, mode: 0 },
    ];
    fs::write(folder.join("osu!.db"), osu_db(20210520, &maps)).unwrap();
    let base = Play { mode: 0, version: 20210520, map_md5: &md5_played, player: "Some One", hits: (95, 5, 0, 0), mods: 8, date: 1_700_000_000, online: 0, frames: b"first" };
    let files = [
        ("a.osr", osr(&base)),
        ("b.osr", osr(&Play { date: 1_700_000_500, map_md5: &md5_old, frames: b"second", online: 99, ..base })),
        ("c.osr", osr(&Play { date: 1_600_000_000, map_md5: "0000000000000000000000000000dead", frames: b"third", ..base })),
        ("d.osr", osr(&Play { player: "Another", frames: b"fourth", ..base })),
        ("e.osr", osr(&Play { mode: 3, frames: b"mania", ..base })),
        ("f.osr", b"damaged".to_vec()),
        ("notes.txt", b"not a replay".to_vec()),
    ];
    for (name, bytes) in &files {
        fs::write(folder.join("Data").join("r").join(name), bytes).unwrap();
    }
    let before = everything(&root.join("osu!"));
    let songs_before = everything(&songs);

    let found = check(&folder);
    assert!(found.usable && found.problem.is_empty(), "{found:?}");
    assert_eq!((found.replay_files, found.songs_folder.as_str()), (6, songs.to_string_lossy().as_ref()));
    assert!(!check(&root.join("nowhere")).usable && check(&root.join("nowhere")).problem.contains("does not exist"));
    assert!(check(&root).problem.contains("osu!.db"));

    let players = users(&folder, &work).unwrap();
    assert_eq!(players.iter().map(|u| (u.username.as_deref().unwrap(), u.with_replay)).collect::<Vec<_>>(), [("Some One", 3), ("Another", 1)]);
    let me = player_id("some one");
    assert_eq!(players[0].user_id, me);

    let got = scores(&folder, &work, &store, me).unwrap();
    assert_eq!(got.iter().map(|s| s.date).collect::<Vec<_>>(), [1_600_000_000, 1_700_000_000, 1_700_000_500]);
    let (gone, good, replaced) = (&got[0], &got[1], &got[2]);
    // read beside osu!lazer, the plays are taken by the names the player ticked, capitals aside
    let named = |names: &[&str]| scores_named(&folder, &work, &store, &names.iter().map(|n| n.to_string()).collect::<Vec<_>>()).unwrap();
    assert_eq!(named(&[" SOME one "]).iter().map(|s| s.replay_hash.clone()).collect::<Vec<_>>(), got.iter().map(|s| s.replay_hash.clone()).collect::<Vec<_>>());
    assert_eq!((named(&["Some One", "another"]).len(), named(&["Another"]).len(), named(&[]).len(), named(&["Nobody"]).len()), (4, 1, 0, 0));
    // the play whose beatmap stable still has as played: everything is there, and both files are in the app's store
    assert_eq!(good.replay_hash, sha256_hex(&files[0].1));
    assert_eq!(good.map_hash.as_deref(), Some(sha256_hex(&played).as_str()));
    assert_eq!(fs::read(store.join(&good.replay_file)).unwrap(), files[0].1);
    assert_eq!(fs::read(store.join(good.map_file.as_ref().unwrap())).unwrap(), played);
    assert_eq!((good.title.as_deref(), good.beatmap_id, good.map_status, good.scoreable), (Some("Song"), Some(111), Some(1), Some(true)));
    assert_eq!((good.rank, good.online_id, good.max_combo), (5, -1, 321));
    assert_eq!(good.mods.as_deref(), Some(r#"[{"acronym":"CL"},{"acronym":"HD"}]"#));
    assert_eq!(good.statistics.as_deref(), Some(r#"{"great":95,"meh":0,"miss":0,"ok":5}"#));
    // a beatmap that was changed since the play: known by name, but its file is not taken for the one played
    assert_eq!((replaced.map_hash.as_deref(), replaced.scoreable, replaced.title.as_deref(), replaced.map_status, replaced.online_id), (None, Some(false), Some("Changed"), Some(0), 99));
    assert!(store.join(&replaced.replay_file).is_file());
    // a beatmap stable no longer lists at all
    assert_eq!((gone.map_hash.as_deref(), gone.beatmap_in_database, gone.title.as_deref()), (None, false, None));
    assert_eq!(scores(&folder, &work, &store, player_id("nobody")).unwrap().len(), 0);

    // nothing in the installation or the Songs folder was written, changed or removed
    assert_eq!(everything(&root.join("osu!")), before);
    assert_eq!(everything(&songs), songs_before);

    // the second look reads no replay again: with the files unreadable in place it still knows them
    let stamp_before = stamp(&folder).unwrap();
    let again = scores(&folder, &work, &store, me).unwrap();
    assert_eq!(again.iter().map(|s| &s.replay_hash).collect::<Vec<_>>(), got.iter().map(|s| &s.replay_hash).collect::<Vec<_>>());
    // a new replay shows up, and the fingerprint moves
    fs::write(folder.join("Data").join("r").join("g.osr"), osr(&Play { date: 1_700_009_999, frames: b"new", ..base })).unwrap();
    assert_ne!(stamp(&folder).unwrap(), stamp_before);
    assert_eq!(scores(&folder, &work, &store, me).unwrap().len(), 4);
    let _ = fs::remove_dir_all(&root);
}

/// Real replay files (the ones osu!lazer saved, in the private test data) use the same layout as stable's:
/// the reader must agree with what lazer's own database says about each of them.
#[test]
fn real_replay_files_read_the_same_as_lazer_recorded_them() {
    let Ok(data) = std::env::var("OOPS_TEST_DATA") else {
        eprintln!("OOPS_TEST_DATA is not set: skipped");
        return;
    };
    let data = PathBuf::from(data);
    let json = |name: &str| -> serde_json::Value { serde_json::from_slice(&fs::read(data.join(name)).unwrap()).unwrap() };
    let expected = json("expected-scores.json");
    let mut checked = 0;
    for pick in json("picks.json").as_array().unwrap() {
        let bytes = fs::read(data.join(pick["replay_file"].as_str().unwrap())).unwrap();
        assert_eq!(sha256_hex(&bytes), pick["replay_hash"].as_str().unwrap());
        let head = replay_head(&bytes).unwrap();
        let Some(score) = expected["scores"].as_array().unwrap().iter().find(|s| s["replay_hash"] == pick["replay_hash"]) else { continue };
        let stats: serde_json::Value = serde_json::from_str(score["statistics"].as_str().unwrap()).unwrap();
        assert_eq!(head.mode, 0);
        assert_eq!((head.n300 as i64, head.n100 as i64, head.n50 as i64, head.miss as i64), (stats["great"].as_i64().unwrap(), stats["ok"].as_i64().unwrap(), stats["meh"].as_i64().unwrap(), stats["miss"].as_i64().unwrap()));
        assert_eq!(head.max_combo as i64, score["max_combo"].as_i64().unwrap());
        assert!((head.date - score["date"].as_i64().unwrap()).abs() <= 1, "{} vs {}", head.date, score["date"]);
        if let Some(md5) = score["map_md5"].as_str() {
            assert_eq!(head.map_md5, md5);
            // and the beatmap file's md5 is that md5
            let map = fs::read(data.join(pick["map_file"].as_str().unwrap())).unwrap();
            assert_eq!(md5_hex(&map), md5);
        }
        assert!(!head.player.is_empty());
        checked += 1;
    }
    assert!(checked >= 5, "only {checked} replays could be compared");
}

#[test]
fn the_source_setting_is_lazer_unless_a_stable_folder_was_chosen() {
    let set = |v: serde_json::Value| vec![serde_json::json!({ "id": "text_size", "value": 1.2 }), serde_json::json!({ "id": SOURCE_SETTING, "value": v })];
    assert_eq!(chosen_folder(&[]), None);
    assert_eq!(chosen_folder(&set(serde_json::json!({ "kind": "lazer", "folder": "C:\\osu!" }))), None);
    assert_eq!(chosen_folder(&set(serde_json::json!({ "kind": "stable", "folder": "  " }))), None);
    assert_eq!(chosen_folder(&set(serde_json::json!({ "kind": "stable" }))), None);
    assert_eq!(chosen_folder(&set(serde_json::json!("stable"))), None);
    assert_eq!(chosen_folder(&set(serde_json::json!({ "kind": "stable", "folder": " D:\\Games\\osu! " }))), Some(PathBuf::from("D:\\Games\\osu!")));
    // "both": osu!lazer stays the main source, and the stable folder is read as well
    let both = set(serde_json::json!({ "kind": "both", "folder": " D:\\Games\\osu! ", "names": ["Some One", " old name ", "", 7] }));
    assert_eq!(chosen_folder(&both), None);
    assert_eq!(also_folder(&both), Some(Also { folder: PathBuf::from("D:\\Games\\osu!"), names: Some(vec!["Some One".into(), "old name".into()]) }));
    // no names chosen yet is not the same as none ticked
    assert_eq!(also_folder(&set(serde_json::json!({ "kind": "both", "folder": "D:\\osu!" }))).unwrap().names, None);
    assert_eq!(also_folder(&set(serde_json::json!({ "kind": "both", "folder": "D:\\osu!", "names": [] }))).unwrap().names, Some(vec![]));
    assert_eq!(also_folder(&set(serde_json::json!({ "kind": "both", "folder": " " }))), None);
    assert_eq!(also_folder(&set(serde_json::json!({ "kind": "stable", "folder": "D:\\osu!" }))), None);
    assert!(same_name(" Some One", "some one ") && !same_name("Some One", "SomeOne"));
}

#[test]
fn a_play_osu_lazer_also_has_is_not_kept_twice() {
    let play = |replay: &str, md5: Option<&str>, date: i64, combo: i64, stats: &str| Score {
        online_id: -1,
        date,
        rank: 4,
        accuracy: 0.98,
        max_combo: combo,
        mods: None,
        statistics: Some(stats.to_string()),
        replay_hash: replay.to_string(),
        replay_file: String::new(),
        map_hash: None,
        map_file: None,
        beatmap_in_database: true,
        beatmap_id: None,
        difficulty_name: None,
        map_md5: md5.map(str::to_string),
        map_status: Some(1),
        bpm: None,
        length_ms: None,
        artist: None,
        title: None,
        ar: None,
        cs: None,
        od: None,
        replay_exists: None,
        map_exists: None,
        scoreable: None,
    };
    let stats = r#"{"great":95,"meh":0,"miss":1,"ok":5}"#;
    // lazer writes more into its statistics than the four counts, in its own order
    let lazer_stats = r#"{"miss":1,"ok":5,"great":95,"large_tick_hit":12,"slider_tail_hit":7}"#;
    let lazer = [
        play("same-file", Some("aa"), 100, 300, lazer_stats),
        play("lazer-copy", Some("BB"), 2000, 410, lazer_stats),
        play("lazer-only", Some("cc"), 3000, 500, lazer_stats),
    ];
    let stable = vec![
        play("same-file", Some("aa"), 100, 300, stats),                                // lazer kept the very file
        play("stable-copy", Some("bb"), 2001, 410, stats),                             // lazer wrote the play out again: same map, second, counts, combo
        play("later-try", Some("bb"), 2400, 410, stats),                               // the same map another time
        play("other-combo", Some("bb"), 2000, 409, stats),                             // the same second, not the same play
        play("other-counts", Some("bb"), 2000, 410, r#"{"great":96,"meh":0,"miss":0,"ok":5}"#),
        play("no-map", None, 2000, 410, stats),                                        // nothing to match it by: kept
        play("stable-only", Some("dd"), 5000, 100, stats),
    ];
    let (kept, repeats) = split_repeats(stable, &lazer);
    assert_eq!(kept.iter().map(|s| s.replay_hash.as_str()).collect::<Vec<_>>(), ["later-try", "other-combo", "other-counts", "no-map", "stable-only"]);
    assert_eq!(repeats.iter().map(|s| s.replay_hash.as_str()).collect::<Vec<_>>(), ["same-file", "stable-copy"]);
    // with nothing from lazer every play is kept
    assert_eq!(split_repeats(vec![play("x", Some("aa"), 1, 1, stats)], &[]).0.len(), 1);
}
