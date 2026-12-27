//! What an account may do, function by function (Système › Accès › Autorisations). An admin may
//! do everything (and alone the Système pages); the others get what their groups give
//! (`crate::groups`).
use axum::{routing::get, Json, Router};
use serde_json::{json, Value};

use crate::{
    api::{require, ApiResult},
    auth::CurrentUser,
    state::Shared,
};

/// The rights, in the order shown, each with its part of the app, the clips' "theirs" / "the
/// others'" (else empty), and what it lets do (English).
pub static PERMS: [(&str, &str, &str, &str); 25] = [
    ("control.access", "Schedule", "", "Access"),
    ("control.rec.start", "Schedule", "", "Start a recording"),
    ("control.rec.stop", "Schedule", "", "Stop any recording"),
    ("control.rec.stop.own", "Schedule", "", "Stop only their recordings"),
    ("control.slots.own", "Schedule", "", "Program or change their recordings"),
    ("control.slots.all", "Schedule", "", "Change or delete the others' recordings"),
    ("cut.access", "Extraction", "", "Access"),
    ("cut.view", "Extraction", "", "Watch the recordings"),
    ("cut.make", "Extraction", "", "Make clips"),
    ("cut.cancel", "Extraction", "", "Cancel and retry the others' clips"),
    ("cut.send", "Extraction", "", "Send to the file servers"),
    ("cut.newsroom", "Extraction", "", "Deliver a clip to Newsroom"),
    ("clips.access", "Clips", "", "Access"),
    ("clips.own.view", "Clips", "Theirs", "See"),
    ("clips.own.download", "Clips", "Theirs", "Download"),
    ("clips.own.share", "Clips", "Theirs", "Share"),
    ("clips.own.upload", "Clips", "Theirs", "Upload"),
    ("clips.own.delete", "Clips", "Theirs", "Delete"),
    ("clips.all.view", "Clips", "The others'", "See"),
    ("clips.all.download", "Clips", "The others'", "Download"),
    ("clips.all.share", "Clips", "The others'", "Share"),
    ("clips.all.upload", "Clips", "The others'", "Upload"),
    ("clips.all.delete", "Clips", "The others'", "Delete"),
    ("livecut.recorders", "Settings", "", "Add and set the recorders"),
    ("livecut.recorders.delete", "Settings", "", "Delete a recorder or empty its loop"),
];

/// A right of an earlier version as today's (today's as itself): nothing allowed is taken away.
pub fn upgrade(p: &str) -> &'static [&'static str] {
    match p {
        "schedule.view" => &["control.access"],
        "schedule.rec" => &["control.rec.start", "control.rec.stop"],
        "schedule.edit" => &["control.slots.own", "control.slots.all"],
        "extract.view" => &["cut.access", "cut.view"],
        "extract.cut" => &["cut.make"],
        "extract.send" => &["cut.send", "clips.own.upload"],
        "clips.view" => &["clips.access", "clips.own.view", "clips.own.download"],
        "clips.all" => &["clips.all.view", "clips.all.download"],
        "clips.share" => &["clips.own.share"],
        "clips.delete" => &["clips.own.delete"],
        _ => match PERMS.iter().find(|x| x.0 == p) {
            Some(x) => std::slice::from_ref(&x.0),
            None => &[],
        },
    }
}

/// Rights of any version as today's, in their order, without repeats.
pub fn upgraded(list: &[String]) -> Vec<String> {
    let mut out: Vec<String> = list.iter().flat_map(|p| upgrade(p).iter().map(|s| s.to_string())).collect();
    let order: Vec<&str> = PERMS.iter().map(|p| p.0).collect();
    out.sort_by_key(|p| order.iter().position(|k| k == p));
    out.dedup();
    out
}

/// Every right (an admin's).
pub fn all() -> Vec<String> {
    PERMS.iter().map(|p| p.0.to_string()).collect()
}

pub fn routes() -> Router<Shared> {
    Router::new().route("/api/roles", get(catalogue))
}

/// The rights there are (the Autorisations page; each group's are in `/api/groups`).
async fn catalogue(CurrentUser(me): CurrentUser) -> ApiResult<Json<Value>> {
    require(me.is_admin())?;
    Ok(Json(json!({ "perms": PERMS.iter().map(|(key, part, sub, label)| json!({"key": key, "part": part, "sub": sub, "label": label})).collect::<Vec<_>>() })))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn upgrades() {
        assert_eq!(upgraded(&["extract.send".into(), "cut.make".into()]), vec!["cut.make", "cut.send", "clips.own.upload"]);
        assert!(upgraded(&["nonsense".into()]).is_empty());
    }

    /// Les droits de la fiche (`strata-app.toml`), dans leur ordre.
    fn manifest() -> Vec<String> {
        let mut in_right = false;
        let mut out = Vec::new();
        for l in include_str!("../../../strata-app.toml").lines().map(str::trim) {
            if l.starts_with('[') {
                in_right = l == "[[rights]]";
            } else if let Some(id) = l.strip_prefix("id = \"").filter(|_| in_right) {
                out.push(id.trim_end_matches('"').to_string());
            }
        }
        out
    }

    /// Ce que le code demande vraiment : chaque `can("…")` des sources, et les droits des clips
    /// (`clips.own.<acte>`, `clips.all.<acte>`), que `Clip::may` compose.
    fn asked() -> std::collections::BTreeSet<String> {
        fn read(dir: &std::path::Path, out: &mut String) {
            for e in std::fs::read_dir(dir).unwrap().flatten() {
                let p = e.path();
                if p.is_dir() {
                    read(&p, out);
                } else if p.extension().is_some_and(|x| x == "rs") {
                    // Sans les tests, à la fin de chaque fichier.
                    let text = std::fs::read_to_string(&p).unwrap();
                    out.push_str(text.split("#[cfg(test)]\nmod tests").next().unwrap());
                }
            }
        }
        let mut code = String::new();
        read(&std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src"), &mut code);
        let mut out: std::collections::BTreeSet<String> = code.split(".can(\"").skip(1).filter_map(|x| x.split_once('"')).map(|x| x.0.to_string()).collect();
        assert!(code.contains("clips.own.{act}") && code.contains("clips.all.{act}"));
        for act in ["view", "download", "share", "upload", "delete"] {
            assert!(code.contains(&format!("&groups, \"{act}\")")) || code.contains(&format!("&id, \"{act}\")")) || code.contains(&format!("groups, \"{act}\")")), "{act} is never asked");
            out.insert(format!("clips.own.{act}"));
            out.insert(format!("clips.all.{act}"));
        }
        out
    }

    #[test]
    fn the_rights_of_the_manifest_are_the_ones_asked() {
        let said = manifest();
        assert_eq!(said, all(), "the manifest and PERMS, in the same order");
        let said: std::collections::BTreeSet<String> = said.into_iter().collect();
        assert_eq!(said, asked(), "each right asked is in the manifest, each right of the manifest is asked");
    }
}
