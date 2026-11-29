//! Read-only parser for the Realm database file osu!lazer keeps (client.realm).
//!
//! It works on the file's bytes held in memory and has no way to write, so it
//! cannot change the database. It understands only as much of the Realm file
//! format as is needed to walk lazer's tables. This is the same parser as the
//! Python one in `lazer_reader/realm.py`, and is tested against the same data.
//!
//! A file with an unexpected shape makes these functions panic (an index out
//! of range). Callers go through `crate::read`, which turns that into an error.

use std::collections::HashMap;
use std::rc::Rc;

pub struct Hdr {
    pub inner: bool,
    pub refs: bool,
    pub ctx: bool,
    pub wtype: u8,
    pub width: usize,
    pub size: usize,
}

pub struct Realm {
    b: Vec<u8>,
    top: usize,
}

fn u64_at(b: &[u8], i: usize) -> u64 {
    u64::from_le_bytes(b[i..i + 8].try_into().unwrap())
}

impl Realm {
    pub fn new(data: Vec<u8>) -> Result<Realm, String> {
        if data.len() < 24 || &data[16..20] != b"T-DB" {
            return Err("this is not an osu!lazer database file".to_string());
        }
        let (r0, r1) = (u64_at(&data, 0), u64_at(&data, 8));
        let mut top = if data[23] & 1 != 0 { r1 } else { r0 };
        if top == u64::MAX {
            top = u64_at(&data, data.len() - 16);
        }
        Ok(Realm {
            top: top as usize,
            b: data,
        })
    }

    pub fn hdr(&self, r: usize) -> Hdr {
        let h = &self.b[r..r + 8];
        assert!(&h[..4] == b"AAAA", "bad array header");
        let f = h[4];
        Hdr {
            inner: f & 0x80 != 0,
            refs: f & 0x40 != 0,
            ctx: f & 0x20 != 0,
            wtype: (f >> 3) & 3,
            width: (1usize << (f & 7)) >> 1,
            size: ((h[5] as usize) << 16) | ((h[6] as usize) << 8) | h[7] as usize,
        }
    }

    pub fn ints(&self, r: usize) -> Vec<i64> {
        let h = self.hdr(r);
        assert!(h.wtype == 0, "not an integer array");
        let (w, n) = (h.width, h.size);
        let d = &self.b[r + 8..];
        match w {
            0 => vec![0; n],
            8 => (0..n).map(|i| d[i] as i8 as i64).collect(),
            16 => (0..n)
                .map(|i| i16::from_le_bytes(d[i * 2..i * 2 + 2].try_into().unwrap()) as i64)
                .collect(),
            32 => (0..n)
                .map(|i| i32::from_le_bytes(d[i * 4..i * 4 + 4].try_into().unwrap()) as i64)
                .collect(),
            64 => (0..n)
                .map(|i| i64::from_le_bytes(d[i * 8..i * 8 + 8].try_into().unwrap()))
                .collect(),
            _ => {
                let mask = (1u8 << w) - 1;
                (0..n)
                    .map(|i| {
                        let bit = i * w;
                        ((d[bit / 8] >> (bit % 8)) & mask) as i64
                    })
                    .collect()
            }
        }
    }

    /// `ints`, with negative values of narrow arrays read as unsigned.
    pub fn uints(&self, r: usize) -> Vec<i64> {
        let w = self.hdr(r).width;
        self.ints(r)
            .into_iter()
            .map(|v| {
                if v < 0 && w < 64 {
                    v & ((1i64 << w) - 1)
                } else {
                    v
                }
            })
            .collect()
    }

    pub fn doubles(&self, r: usize) -> Vec<f64> {
        let h = self.hdr(r);
        assert!(h.wtype == 1, "not a float array");
        let d = &self.b[r + 8..];
        match h.width {
            4 => (0..h.size)
                .map(|i| f32::from_le_bytes(d[i * 4..i * 4 + 4].try_into().unwrap()) as f64)
                .collect(),
            8 => (0..h.size)
                .map(|i| f64::from_le_bytes(d[i * 8..i * 8 + 8].try_into().unwrap()))
                .collect(),
            _ => panic!("unexpected float width"),
        }
    }

    fn blob(&self, r: usize) -> &[u8] {
        let h = self.hdr(r);
        &self.b[r + 8..r + 8 + h.size]
    }

    fn text(bytes: &[u8]) -> String {
        String::from_utf8_lossy(bytes).into_owned()
    }

    pub fn short_strings(&self, r: usize) -> Vec<Option<String>> {
        let h = self.hdr(r);
        let (w, n) = (h.width, h.size);
        if w == 0 {
            return vec![Some(String::new()); n];
        }
        let d = &self.b[r + 8..r + 8 + w * n];
        (0..n)
            .map(|i| {
                let e = &d[i * w..(i + 1) * w];
                let pad = e[w - 1] as usize;
                if pad == w {
                    None
                } else {
                    Some(Self::text(&e[..w - 1 - pad]))
                }
            })
            .collect()
    }

    pub fn strings(&self, r: usize) -> Vec<Option<String>> {
        let h = self.hdr(r);
        if !h.refs {
            return self.short_strings(r);
        }
        let a = self.ints(r);
        if h.ctx {
            // big blobs: one blob per string, with a trailing 0
            return a
                .iter()
                .map(|&x| {
                    if x == 0 {
                        None
                    } else {
                        let bl = self.blob(x as usize);
                        Some(Self::text(&bl[..bl.len() - 1]))
                    }
                })
                .collect();
        }
        // long strings: [offsets, blob, nulls?]
        let offs = self.ints(a[0] as usize);
        let bl = self.blob(a[1] as usize);
        let nulls = if a.len() > 2 && a[2] != 0 {
            Some(self.ints(a[2] as usize))
        } else {
            None
        };
        let mut out = Vec::with_capacity(offs.len());
        let mut prev = 0usize;
        for (i, &o) in offs.iter().enumerate() {
            let s = &bl[prev..o as usize];
            prev = o as usize;
            let is_null = nulls.as_ref().is_some_and(|n| n[i] != 0);
            out.push(if is_null {
                None
            } else {
                Some(Self::text(&s[..s.len() - 1]))
            });
        }
        out
    }

    /// The object keys held in a list-of-links column value.
    pub fn link_list(&self, r: usize) -> Vec<i64> {
        let h = self.hdr(r);
        let a = self.ints(r);
        if h.inner {
            let mut out = Vec::new();
            for &x in &a[1..] {
                if x != 0 && x % 2 == 0 {
                    out.extend(self.link_list(x as usize));
                }
            }
            return out;
        }
        a
    }
}

/// One row: the leaf it sits in and its index there.
#[derive(Clone, Copy)]
pub struct Row {
    pub leaf: usize,
    pub i: usize,
}

/// One table of a Realm, with column values read on demand and remembered.
pub struct Table<'a> {
    rf: &'a Realm,
    cols: HashMap<String, usize>,
    tree: usize,
    leaves: HashMap<usize, Rc<Vec<i64>>>,
    index: Option<HashMap<i64, Row>>,
    ints: HashMap<usize, Rc<Vec<i64>>>,
    strs: HashMap<usize, Rc<Vec<Option<String>>>>,
    dbls: HashMap<usize, Rc<Vec<f64>>>,
    secs: HashMap<usize, Rc<Vec<i64>>>,
}

impl<'a> Table<'a> {
    /// `name` is the class name without the `class_` prefix. None if the table isn't there.
    pub fn open(rf: &'a Realm, name: &str) -> Option<Table<'a>> {
        let t = rf.ints(rf.top);
        let names = rf.short_strings(t[0] as usize);
        let wanted = format!("class_{name}");
        let idx = names
            .iter()
            .position(|n| n.as_deref() == Some(wanted.as_str()))?;
        let tt = rf.ints(rf.ints(t[1] as usize)[idx] as usize);
        let spec = rf.ints(tt[0] as usize);
        let col_names = rf.short_strings(spec[1] as usize);
        let col_keys = rf.ints(spec[5] as usize);
        let cols = col_names
            .into_iter()
            .zip(col_keys)
            .map(|(n, k)| (n.unwrap_or_default(), (k & 0xFFFF) as usize))
            .collect();
        Some(Table {
            rf,
            cols,
            tree: tt[2] as usize,
            leaves: HashMap::new(),
            index: None,
            ints: HashMap::new(),
            strs: HashMap::new(),
            dbls: HashMap::new(),
            secs: HashMap::new(),
        })
    }

    pub fn has(&self, col: &str) -> bool {
        self.cols.contains_key(col)
    }

    fn walk(&mut self, tree_ref: usize, base: i64, out: &mut Vec<(i64, Row)>) {
        let h = self.rf.hdr(tree_ref);
        let a = self.rf.ints(tree_ref);
        if h.inner {
            let kref = a[0];
            let kids = &a[3..];
            let depth = a[1] >> 1;
            let offs: Vec<i64> = if kref != 0 && kref % 2 == 0 {
                self.rf.uints(kref as usize)
            } else {
                (0..kids.len() as i64).map(|i| i << (8 * depth)).collect()
            };
            for (o, &kid) in offs.iter().zip(kids) {
                self.walk(kid as usize, base + o, out);
            }
            return;
        }
        let k = a[0];
        let keys: Vec<i64> = if k % 2 == 1 {
            (0..(k >> 1)).collect()
        } else {
            self.rf.uints(k as usize)
        };
        for (i, kk) in keys.iter().enumerate() {
            out.push((base + kk, Row { leaf: tree_ref, i }));
        }
        self.leaves.insert(tree_ref, Rc::new(a));
    }

    /// Every row, as (object key, row).
    pub fn rows(&mut self) -> Vec<(i64, Row)> {
        let mut out = Vec::new();
        self.walk(self.tree, 0, &mut out);
        out
    }

    pub fn row(&mut self, key: i64) -> Option<Row> {
        if self.index.is_none() {
            self.index = Some(self.rows().into_iter().collect());
        }
        self.index.as_ref().unwrap().get(&key).copied()
    }

    /// Follow a link column value (0 = no link).
    pub fn linked(&mut self, link: i64) -> Option<Row> {
        if link == 0 { None } else { self.row(link - 1) }
    }

    fn col_ref(&self, row: Row, col: &str) -> usize {
        self.leaves[&row.leaf][self.cols[col] + 1] as usize
    }

    pub fn int(&mut self, row: Row, col: &str) -> i64 {
        let r = self.col_ref(row, col);
        let rf = self.rf;
        self.ints.entry(r).or_insert_with(|| Rc::new(rf.ints(r)))[row.i]
    }

    pub fn str(&mut self, row: Row, col: &str) -> Option<String> {
        let r = self.col_ref(row, col);
        let rf = self.rf;
        self.strs.entry(r).or_insert_with(|| Rc::new(rf.strings(r)))[row.i].clone()
    }

    pub fn dbl(&mut self, row: Row, col: &str) -> f64 {
        let r = self.col_ref(row, col);
        let rf = self.rf;
        self.dbls.entry(r).or_insert_with(|| Rc::new(rf.doubles(r)))[row.i]
    }

    /// A timestamp column, as seconds. The column is [seconds, nanoseconds];
    /// the seconds array is nullable and its slot 0 holds the null marker, so
    /// row i is at index i + 1.
    pub fn secs(&mut self, row: Row, col: &str) -> i64 {
        let r = self.col_ref(row, col);
        let rf = self.rf;
        self.secs
            .entry(r)
            .or_insert_with(|| Rc::new(rf.ints(rf.ints(r)[0] as usize)))[row.i + 1]
    }
}
