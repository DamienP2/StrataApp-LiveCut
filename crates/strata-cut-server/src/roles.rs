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
    (
        "control.rec.stop.own",
        "Schedule",
        "",
        "Stop only their recordings",
    ),
    (
        "control.slots.own",
        "Schedule",
        "",
        "Program or change their recordings",
    ),
    (
        "control.slots.all",
        "Schedule",
        "",
        "Change or delete the others' recordings",
    ),
    ("cut.access", "Extraction", "", "Access"),
    ("cut.view", "Extraction", "", "Watch the recordings"),
    ("cut.make", "Extraction", "", "Make clips"),
    ("cut.send", "Extraction", "", "Send to the file servers"),
    ("stream.access", "Streamer", "", "Access"),
    ("stream.mixer", "Streamer", "", "Control the mixer"),
    (
        "stream.run.own",
        "Streamer",
        "",
        "Start and stop their streams",
    ),
    (
        "stream.run.all",
        "Streamer",
        "",
        "Start and stop the others' streams",
    ),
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
        "stream.view" => &["stream.access"],
        "stream.program" | "stream.pilot" => &["stream.mixer"],
        "stream.run" => &["stream.run.own", "stream.run.all"],
        _ => match PERMS.iter().find(|x| x.0 == p) {
            Some(x) => std::slice::from_ref(&x.0),
            None => &[],
        },
    }
}

/// Rights of any version as today's, in their order, without repeats.
pub fn upgraded(list: &[String]) -> Vec<String> {
    let mut out: Vec<String> = list
        .iter()
        .flat_map(|p| upgrade(p).iter().map(|s| s.to_string()))
        .collect();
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
    Ok(Json(
        json!({ "perms": PERMS.iter().map(|(key, part, sub, label)| json!({"key": key, "part": part, "sub": sub, "label": label})).collect::<Vec<_>>() }),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn upgrades() {
        assert_eq!(
            upgraded(&[
                "stream.pilot".into(),
                "stream.program".into(),
                "cut.make".into()
            ]),
            vec!["cut.make", "stream.mixer"]
        );
        assert!(upgraded(&["nonsense".into()]).is_empty());
    }
}
