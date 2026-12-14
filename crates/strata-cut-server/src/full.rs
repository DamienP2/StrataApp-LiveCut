//! A space's disk full: the Core says so (`POST /strata/storage/full`, `[[storage]] full` of
//! strata-app.toml), again each minute while it is, then that it no longer is; and in what it sets
//! for LiveCut (`storage.<id>.full`, read at the start). Full, LiveCut stops writing there: the
//! recordings of the loops stop as an operator stops them, the extractions under way fail, and
//! none starts there until it is no longer full. Nothing is deleted to make room; nothing starts
//! again by itself once there is room.
use std::{collections::BTreeSet, sync::Mutex};

/// The loops' space (the recordings).
pub const LOOPS: &str = "loops";
/// The clips' space (the extractions).
pub const CLIPS: &str = "clips";
/// The spaces the Core may say full.
pub const SPACES: [&str; 2] = [LOOPS, CLIPS];
/// What a request refused there says (the interface puts it in French).
pub const DISK_FULL: &str = "disk full";

/// The spaces full now.
#[derive(Default, Debug)]
pub struct Full(Mutex<BTreeSet<String>>);

impl Full {
    /// Full at the start (what the Core set for LiveCut).
    pub fn from_runtime(r: Option<&crate::core::Runtime>) -> Self {
        let f = Full::default();
        for (id, s) in r.map(|r| r.storage.iter()).into_iter().flatten() {
            if s.full && SPACES.contains(&id.as_str()) {
                f.set(id, true);
            }
        }
        f
    }

    pub fn is(&self, space: &str) -> bool {
        self.0.lock().unwrap().contains(space)
    }

    /// Full or not: whether it changed (the same, said again, changes nothing).
    pub fn set(&self, space: &str, full: bool) -> bool {
        let mut s = self.0.lock().unwrap();
        if full {
            s.insert(space.to_string())
        } else {
            s.remove(space)
        }
    }

    /// The spaces full, for the interface.
    pub fn list(&self) -> Vec<String> {
        self.0.lock().unwrap().iter().cloned().collect()
    }

    /// Does `f` unless the space is full (it is not said full meanwhile).
    pub fn unless<R>(&self, space: &str, f: impl FnOnce() -> R) -> Result<R, String> {
        let s = self.0.lock().unwrap();
        if s.contains(space) {
            return Err(DISK_FULL.into());
        }
        let r = f();
        drop(s);
        Ok(r)
    }

    /// Refused there while full.
    pub fn check(&self, space: &str) -> Result<(), String> {
        if self.is(space) {
            Err(DISK_FULL.into())
        } else {
            Ok(())
        }
    }
}

/// A space full, or no longer: what writes there stops (`Manager::set_loops_full`,
/// `Clips::set_full`), the pages are told (`{"type": "full", "spaces": [...]}`). Whether it changed.
pub fn apply(recorders: &crate::recorder::Manager, clips: &crate::clips::Clips, space: &str, full: bool) -> bool {
    let changed = match space {
        LOOPS => recorders.set_loops_full(full),
        CLIPS => clips.set_full(full),
        _ => false,
    };
    if changed {
        recorders.events.send(crate::state::Audience::All, serde_json::json!({"type": "full", "spaces": recorders.full.list()}));
    }
    changed
}

/// What the Core sets for LiveCut, read again: the spaces it says full (or no longer), should a
/// call have been missed.
pub fn apply_runtime(recorders: &crate::recorder::Manager, clips: &crate::clips::Clips, r: &crate::core::Runtime) {
    for space in SPACES {
        if let Some(s) = r.storage.get(space) {
            apply(recorders, clips, space, s.full);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn said_again_changes_nothing() {
        let f = Full::default();
        assert!(f.check(LOOPS).is_ok());
        assert!(f.set(LOOPS, true));
        assert!(!f.set(LOOPS, true));
        assert_eq!(f.check(LOOPS), Err(DISK_FULL.to_string()));
        assert!(f.check(CLIPS).is_ok());
        assert_eq!(f.list(), [LOOPS]);
        assert!(f.set(LOOPS, false));
        assert!(!f.set(LOOPS, false));
        assert!(f.list().is_empty());
    }

    #[test]
    fn read_from_what_the_core_sets() {
        let r: crate::core::Runtime = serde_json::from_value(serde_json::json!({
            "storage": {
                "loops": { "dir": "/srv/loops", "limit": 0, "full": true },
                "clips": { "dir": "/srv/clips", "limit": 0, "full": false },
                "other": { "dir": "/srv/x", "full": true },
            }
        }))
        .unwrap();
        assert_eq!(Full::from_runtime(Some(&r)).list(), [LOOPS]);
        // A Core that does not say it: nothing full.
        let old: crate::core::Runtime = serde_json::from_value(serde_json::json!({ "storage": { "loops": { "dir": "/srv/loops", "limit": 0 } } })).unwrap();
        assert!(Full::from_runtime(Some(&old)).list().is_empty());
        assert!(Full::from_runtime(None).list().is_empty());
    }
}
