//! The newsroom's places: a video the newsroom waits for (asked through the Core's MOS device,
//! `POST /strata/mos/create`), delivered here with a clip; the running orders the Core holds, with
//! LiveCut's videos in their order (the playlist of a show); and each video said ready or not to
//! the newsroom (`POST /api/mos/stat` of the Core).
use axum::{
    extract::{Path as UrlPath, State},
    http::StatusCode,
    routing::{get, post, put},
    Json, Router,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{Mutex, OnceLock},
    time::{Duration, Instant},
};

use crate::{
    api::{bad, blocking, new_id, not_found, require, ApiResult},
    auth::CurrentUser,
    recorder::now_ms,
    state::{Audience, Shared},
};

/// A place kept this long with no clip (days).
const KEEP_EMPTY_DAYS: i64 = 30;
const MAX_PLACES: usize = 2000;

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Place {
    pub id: String,
    pub name: String,
    /// The show it is for.
    pub group: String,
    /// The length asked, seconds.
    pub secs: u32,
    pub created_at: i64,
    pub created_by: String,
    /// The clip delivered ("": none yet).
    pub clip: String,
    /// The newsroom's story it is for.
    pub story: String,
    /// The journalists who make it (a task for them here).
    pub assignees: Vec<String>,
}

/// What the newsroom says of a place in its description (`{"story": …, "for": […]}`); else nothing.
fn about(description: &str) -> (String, Vec<String>) {
    let v: Value = serde_json::from_str(description.trim()).unwrap_or(Value::Null);
    let story = cut(v["story"].as_str().unwrap_or(""), 120);
    let mut who: Vec<String> = v["for"].as_array().into_iter().flatten().filter_map(|x| x.as_str()).map(|x| cut(x, 80)).filter(|x| !x.is_empty()).collect();
    who.dedup();
    who.truncate(20);
    (story, who)
}

#[derive(Default)]
struct Places {
    file: PathBuf,
    list: Mutex<Vec<Place>>,
    /// The Core's running orders, as last read.
    ros: Mutex<Vec<Value>>,
    wake: tokio::sync::Notify,
}

static PLACES: OnceLock<Places> = OnceLock::new();

fn places(s: &Shared) -> &'static Places {
    PLACES.get_or_init(|| {
        let file = s.data_dir.join("places.json");
        let list = crate::paths::read_json::<Vec<Place>>(&file).unwrap_or_default();
        Places { file, list: Mutex::new(list), ..Places::default() }
    })
}

impl Places {
    fn save(&self) {
        let list = self.list.lock().unwrap().clone();
        if let Err(e) = crate::paths::write_json(&self.file, &list, false) {
            tracing::error!("places.json: {e}");
        }
    }
}

fn changed(s: &Shared) {
    s.events.send(Audience::All, json!({"type": "changed", "what": "newsroom"}));
    places(s).wake.notify_one();
}

/// The place of a MOS object id (`livecut:p…`).
fn place_id(obj: &str) -> Option<&str> {
    obj.strip_prefix("livecut:").filter(|id| id.starts_with('p'))
}

/// A place as a MOS object: its clip once delivered, else what is asked, not ready.
fn object(s: &Shared, p: &Place) -> Value {
    if let Some(c) = s.clips.get(&p.clip) {
        let mut o = crate::clips::mos_object(&c);
        o["objID"] = json!(format!("livecut:{}", p.id));
        o["objSlug"] = json!(p.name);
        o["objGroup"] = json!(p.group);
        return o;
    }
    json!({
        "objID": format!("livecut:{}", p.id),
        "objSlug": p.name,
        "objGroup": p.group,
        "objType": "VIDEO",
        "objTB": 25,
        "objDur": u64::from(p.secs) * 25,
        "description": p.created_by,
        "ready": false,
    })
}

/// The places, as MOS objects (after the clips shared with everyone).
pub fn mos_objects(s: &Shared) -> Vec<Value> {
    let list = places(s).list.lock().unwrap().clone();
    list.iter().map(|p| object(s, p)).collect()
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct Ask {
    op: String,
    #[serde(rename = "objID")]
    obj_id: String,
    #[serde(rename = "objSlug")]
    obj_slug: String,
    #[serde(rename = "objGroup")]
    obj_group: String,
    #[serde(rename = "objTB")]
    obj_tb: u32,
    #[serde(rename = "objDur")]
    obj_dur: u64,
    #[serde(rename = "createdBy")]
    created_by: String,
    description: String,
}

fn cut(s: &str, max: usize) -> String {
    s.trim().chars().take(max).collect()
}

/// The newsroom asks for a place, changes it or takes it back (the Core, on this machine).
async fn create(State(s): State<Shared>, Json(a): Json<Ask>) -> ApiResult<Json<Value>> {
    let ps = places(&s);
    let secs = (a.obj_dur / u64::from(a.obj_tb.max(1))).min(24 * 3600) as u32;
    let out = {
        let mut list = ps.list.lock().unwrap();
        match a.op.as_str() {
            "delete" => {
                let id = place_id(&a.obj_id).ok_or_else(|| not_found("place"))?.to_string();
                list.retain(|p| p.id != id);
                json!({})
            }
            "update" => {
                let id = place_id(&a.obj_id).ok_or_else(|| not_found("place"))?.to_string();
                let p = list.iter_mut().find(|p| p.id == id).ok_or_else(|| not_found("place"))?;
                if !a.obj_slug.trim().is_empty() {
                    p.name = cut(&a.obj_slug, 120);
                }
                p.secs = secs;
                let (story, who) = about(&a.description);
                if !story.is_empty() {
                    p.story = story;
                }
                if !who.is_empty() {
                    p.assignees = who;
                }
                let p = p.clone();
                drop(list);
                object(&s, &p)
            }
            _ => {
                if a.obj_slug.trim().is_empty() {
                    return Err(bad("a place needs a name"));
                }
                if list.len() >= MAX_PLACES {
                    return Err(bad("too many places"));
                }
                let p = Place {
                    id: format!("p{}", new_id()),
                    name: cut(&a.obj_slug, 120),
                    group: cut(&a.obj_group, 120),
                    secs,
                    created_at: now_ms(),
                    created_by: cut(&a.created_by, 80),
                    clip: String::new(),
                    story: about(&a.description).0,
                    assignees: about(&a.description).1,
                };
                list.push(p.clone());
                drop(list);
                object(&s, &p)
            }
        }
    };
    ps.save();
    changed(&s);
    Ok(Json(out))
}

/// A video of a running order, as the page shows it.
fn item_view(s: &Shared, list: &[Place], story: &Value, it: &Value, air: &str) -> Value {
    let obj = it["objId"].as_str().unwrap_or("");
    let place = place_id(obj).and_then(|id| list.iter().find(|p| p.id == id));
    let clip = match place {
        Some(p) => s.clips.get(&p.clip),
        None => s.clips.get(obj.strip_prefix("livecut:").unwrap_or("")),
    };
    let secs = clip.as_ref().map(|c| (u64::from(c.frames) * u64::from(c.fps_den.max(1)) / u64::from(c.fps_num.max(1))) as u32).or(place.map(|p| p.secs)).unwrap_or(0);
    json!({
        "story": story["id"],
        "storySlug": story["slug"],
        "item": it["id"],
        "slug": place.map(|p| p.name.clone()).unwrap_or_else(|| it["slug"].as_str().unwrap_or("").to_string()),
        "place": place.map(|p| p.id.clone()),
        "assignees": place.map(|p| p.assignees.clone()).unwrap_or_default(),
        "clip": clip.as_ref().map(|c| json!({"id": c.id, "name": c.name})),
        "secs": secs,
        "ready": clip.is_some(),
        "onAir": !air.is_empty() && story["id"].as_str() == Some(air),
    })
}

/// The running orders with LiveCut's videos in their order, and the places not yet in one.
async fn newsroom(State(s): State<Shared>, CurrentUser(me): CurrentUser) -> ApiResult<Json<Value>> {
    require(me.can("clips.access"))?;
    let ps = places(&s);
    let list = ps.list.lock().unwrap().clone();
    let ros = ps.ros.lock().unwrap().clone();
    let mut used: Vec<String> = Vec::new();
    let mut out = Vec::new();
    for ro in &ros {
        let air = ro["air"].as_str().unwrap_or("");
        let mut items = Vec::new();
        for st in ro["stories"].as_array().into_iter().flatten() {
            for it in st["items"].as_array().into_iter().flatten() {
                let obj = it["objId"].as_str().unwrap_or("");
                if !obj.starts_with("livecut:") {
                    continue;
                }
                if let Some(id) = place_id(obj) {
                    used.push(id.to_string());
                }
                items.push(item_view(&s, &list, st, it, air));
            }
        }
        if !items.is_empty() {
            out.push(json!({"id": ro["id"], "name": ro["slug"], "room": ro["room"], "items": items}));
        }
    }
    let waiting: Vec<Value> = list
        .iter()
        .filter(|p| !used.contains(&p.id))
        .map(|p| {
            let clip = s.clips.get(&p.clip);
            json!({"place": p.id, "slug": p.name, "group": p.group, "storySlug": if p.story.is_empty() { Value::Null } else { json!(p.story) }, "assignees": p.assignees, "secs": p.secs, "ready": clip.is_some(), "clip": clip.map(|c| json!({"id": c.id, "name": c.name}))})
        })
        .collect();
    Ok(Json(json!({"runningOrders": out, "waiting": waiting})))
}

#[derive(Deserialize)]
struct Deliver {
    /// The clip delivered ("": taken back).
    clip: String,
}

/// May this account deliver this clip: with the right to deliver, its own, or another's it may
/// share (delivered, a clip is shared with everyone).
fn may_deliver(me: &crate::auth::User, clip: &crate::clips::Clip) -> bool {
    me.can("cut.newsroom") && (clip.mine(me) || clip.may(me, &crate::groups::of(me), "share"))
}

/// Delivers a clip to a place (the clip is then shared with everyone), or takes it back.
async fn deliver(State(s): State<Shared>, CurrentUser(me): CurrentUser, UrlPath(id): UrlPath<String>, Json(b): Json<Deliver>) -> ApiResult<StatusCode> {
    require(me.can("clips.access") && me.can("cut.newsroom"))?;
    let ps = places(&s);
    if !b.clip.is_empty() {
        let clip = s.clips.get(&b.clip).ok_or_else(|| not_found("clip"))?;
        require(may_deliver(&me, &clip))?;
        s.clips.share_with_all(&clip.id);
    }
    {
        let mut list = ps.list.lock().unwrap();
        let p = list.iter_mut().find(|p| p.id == id).ok_or_else(|| not_found("place"))?;
        p.clip = b.clip;
    }
    ps.save();
    changed(&s);
    Ok(StatusCode::NO_CONTENT)
}

pub fn routes() -> Router<Shared> {
    Router::new().route("/strata/mos/create", post(create)).route("/api/newsroom", get(newsroom)).route("/api/places/{id}", put(deliver))
}

/// Reads the Core's running orders, and says each of LiveCut's videos ready or not to the newsroom
/// (once, again when it changes, and all of them every five minutes).
pub async fn run(s: Shared) {
    let ps = places(&s);
    let mut rev: Option<u64> = None;
    let mut said: HashMap<String, bool> = HashMap::new();
    let mut all_at = Instant::now();
    let mut purge_at = Instant::now();
    // Until this cycle ends (the settings changed: another one starts).
    let mut closing = s.closing.subscribe();
    loop {
        tokio::select! {
            r = closing.changed() => {
                if r.is_err() || *closing.borrow() {
                    return;
                }
            }
            _ = ps.wake.notified() => {}
            _ = tokio::time::sleep(Duration::from_secs(3)) => {}
        }
        let path = match rev {
            Some(r) => format!("/api/mos/running-orders?rev={r}&wait=1"),
            None => "/api/mos/running-orders".to_string(),
        };
        let Ok(Ok(v)) = blocking(move || crate::core::core().get(&path)).await else {
            rev = None;
            continue;
        };
        if v["unchanged"].as_bool() != Some(true) {
            rev = v["rev"].as_u64();
            let ros = v["runningOrders"].as_array().cloned().unwrap_or_default();
            let was = std::mem::replace(&mut *ps.ros.lock().unwrap(), ros.clone());
            if was != ros {
                s.events.send(Audience::All, json!({"type": "changed", "what": "newsroom"}));
            }
        }
        if all_at.elapsed() > Duration::from_secs(300) {
            all_at = Instant::now();
            said.clear();
        }
        if purge_at.elapsed() > Duration::from_secs(3600) {
            purge_at = Instant::now();
            let cutoff = now_ms() - KEEP_EMPTY_DAYS * 86_400_000;
            let n = {
                let mut list = ps.list.lock().unwrap();
                let n = list.len();
                list.retain(|p| p.created_at > cutoff || s.clips.get(&p.clip).is_some());
                n - list.len()
            };
            if n > 0 {
                ps.save();
            }
        }
        // Each video of the running orders: ready (its clip is here) or not.
        let list = ps.list.lock().unwrap().clone();
        let ros = ps.ros.lock().unwrap().clone();
        let mut now: HashMap<String, (Value, bool)> = HashMap::new();
        for ro in &ros {
            for st in ro["stories"].as_array().into_iter().flatten() {
                for it in st["items"].as_array().into_iter().flatten() {
                    let obj = it["objId"].as_str().unwrap_or("");
                    let Some(id) = obj.strip_prefix("livecut:") else { continue };
                    let clip = match place_id(obj) {
                        Some(p) => list.iter().find(|x| x.id == p).map(|x| x.clip.clone()).unwrap_or_default(),
                        None => id.to_string(),
                    };
                    let ready = s.clips.get(&clip).is_some();
                    let key = format!("{}|{}|{}", ro["id"].as_str().unwrap_or(""), st["id"].as_str().unwrap_or(""), it["id"].as_str().unwrap_or(""));
                    let body = json!({"roId": ro["id"], "storyId": st["id"], "itemId": it["id"], "objId": obj, "channel": it["channel"], "status": if ready { "READY" } else { "NOT READY" }});
                    now.insert(key, (body, ready));
                }
            }
        }
        said.retain(|k, _| now.contains_key(k));
        for (key, (body, ready)) in now {
            if said.get(&key) == Some(&ready) {
                continue;
            }
            if let Ok(Ok(_)) = blocking(move || crate::core::core().post("/api/mos/stat", &body)).await {
                said.insert(key, ready);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn who_delivers_a_clip() {
        let with = |r: &[&str]| crate::auth::User { rights: Some(r.iter().map(|x| x.to_string()).collect()), ..crate::auth::test_user("ana", false, &[]) };
        let clip = |owner: &str| -> crate::clips::Clip {
            serde_json::from_value(json!({"id": "c", "name": "x", "recorder": "r", "recorderName": "R", "start": 0, "frames": 1, "fpsNum": 25, "fpsDen": 1, "format": "master", "size": 1, "createdAt": 1, "createdBy": "x", "owner": owner})).unwrap()
        };
        // Its own: the right to deliver, not the one to share.
        assert!(may_deliver(&with(&["cut.newsroom"]), &clip("id-ana")));
        assert!(!may_deliver(&with(&["clips.own.share"]), &clip("id-ana")));
        // Another's: it is shared with everyone, so it asks for the right to share it too.
        assert!(!may_deliver(&with(&["cut.newsroom", "clips.all.view"]), &clip("id-bob")));
        assert!(may_deliver(&with(&["cut.newsroom", "clips.all.share"]), &clip("id-bob")));
    }
}
