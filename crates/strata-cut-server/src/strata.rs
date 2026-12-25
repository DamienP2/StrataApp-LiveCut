//! What LiveCut tells the Core about its own settings (Strata Core › LiveCut): the sections, their
//! fields and their values (`GET /strata/settings`), the values changed (`PUT`); and the Core
//! saying that what it sets for LiveCut changed (`POST /strata/changed`); its clips shared with
//! everyone as MOS objects for the Core's MOS device (`GET /strata/mos/objects`); its recorders of a
//! source of the Core, whose source only the Core chooses (`/strata/inputs`, Flux › Gestion des
//! flux). LiveCut has no settings
//! pages of its own: they are all in the Core (docs/APPLIS.md of the Core).
use axum::{
    extract::{Path, State},
    http::StatusCode,
    routing::{get, post, put},
    Json, Router,
};
use serde::Deserialize;
use serde_json::{json, Map, Value};

use crate::{
    api::{blocking, internal, require, ApiResult},
    auth::CurrentUser,
    recorder::Protocol,
    state::Shared,
};

pub fn routes() -> Router<Shared> {
    Router::new()
        .route("/strata/settings", get(get_settings).put(put_settings))
        .route("/strata/changed", post(changed))
        .route("/strata/storage/full", post(storage_full))
        .route("/strata/mos/objects", get(mos_objects))
        .route("/strata/inputs", get(inputs))
        .route("/strata/inputs/{id}", put(set_input))
}

/// The recorders of a source of the Core: LiveCut's inputs, each with its source. The Core shows
/// them and changes their source (Flux › Gestion des flux); a recorder that records is `busy`.
/// Those whose source is no longer in the Core are not inputs any more (Control Room › Sources
/// absentes keeps them, with their recordings, until an admin deletes them).
async fn inputs(State(s): State<Shared>, CurrentUser(me): CurrentUser) -> ApiResult<Json<Value>> {
    require(me.is_admin())?;
    let l: Vec<Value> = s
        .recorders
        .shown()
        .into_iter()
        .filter_map(|r| {
            let c = r.config();
            (c.protocol == Protocol::Core).then(|| {
                json!({ "id": r.id, "name": c.name, "source": c.url.trim(),
                    "kinds": ["video"], "busy": r.running() })
            })
        })
        .collect();
    Ok(Json(json!({ "inputs": l })))
}

#[derive(Deserialize)]
struct InputPut {
    #[serde(default)]
    source: String,
    #[serde(default)]
    force: bool,
}

/// The Core gives a recorder another source (asked first while it records: `force`). A recorder of
/// the Core always records one: « none » is refused.
async fn set_input(
    State(s): State<Shared>,
    CurrentUser(me): CurrentUser,
    Path(id): Path<String>,
    Json(b): Json<InputPut>,
) -> ApiResult<StatusCode> {
    require(me.is_admin())?;
    let err = |code: StatusCode, e: &str| (code, json!({ "error": e }).to_string());
    let rec = s
        .recorders
        .get(&id)
        .filter(|r| r.config().protocol == Protocol::Core)
        .ok_or_else(|| err(StatusCode::NOT_FOUND, &format!("no such input: {id}")))?;
    let key = b.source.trim().to_string();
    if key.is_empty() {
        return Err(err(
            StatusCode::BAD_REQUEST,
            "a recorder of LiveCut always records a source: delete it in LiveCut instead",
        ));
    }
    let mut c = rec.config();
    if c.url.trim() == key {
        return Ok(StatusCode::NO_CONTENT);
    }
    if !b.force && rec.running() {
        return Err(err(StatusCode::CONFLICT, "on air"));
    }
    c.url = key.clone();
    let m = s.recorders.clone();
    blocking(move || m.update(&id, c).map(|_| m.share_source_keys()))
        .await?
        .map_err(|e| err(StatusCode::BAD_REQUEST, &e))?;
    tracing::info!(
        "recorder {}: source {key:?} (set in the Core by {})",
        rec.id,
        me.username
    );
    Ok(StatusCode::NO_CONTENT)
}

/// The clips shared with everyone as MOS objects, for the Core's MOS device. Only the Core, on this
/// machine, reaches `/strata/…` (its relay never forwards them from a browser).
async fn mos_objects(State(s): State<Shared>) -> Json<Value> {
    let mut v = s.clips.mos_objects();
    // The places the newsroom waits for, each with its clip once delivered.
    if let Some(list) = v["objects"].as_array_mut() {
        list.extend(crate::places::mos_objects(&s));
    }
    Json(v)
}

/// The Core changed what it sets for LiveCut: read again now.
async fn changed(State(s): State<Shared>) -> StatusCode {
    crate::core::mark_changed();
    // Ce que chacun peut voir ou faire a pu changer (droits, groupes, accès) : les pages ouvertes
    // se reconnectent, et reçoivent les droits du moment de chacun sans être rechargées.
    crate::ws::reconnect_all(&s.events);
    StatusCode::NO_CONTENT
}

/// `POST /strata/storage/full`: the Core says a space's disk full, or no longer (again each minute
/// while it is: the same said again changes nothing). Like `/strata/changed`, only the Core, on
/// this machine, reaches it.
#[derive(Deserialize)]
struct FullSaid {
    space: String,
    full: bool,
    #[serde(default)]
    dir: String,
    #[serde(default)]
    free: u64,
    #[serde(default)]
    total: u64,
}

async fn storage_full(State(s): State<Shared>, Json(b): Json<FullSaid>) -> ApiResult<StatusCode> {
    if !crate::full::SPACES.contains(&b.space.as_str()) {
        return Err((StatusCode::NOT_FOUND, "no such space".into()));
    }
    if b.full && !s.recorders.full.is(&b.space) {
        tracing::warn!("the Core says the disk of {} is full ({}: {} GB free of {})", b.space, b.dir, b.free >> 30, b.total >> 30);
    }
    blocking(move || s.set_full(&b.space, b.full)).await?;
    Ok(StatusCode::NO_CONTENT)
}

/// The words, in the admin's language.
fn w(fr: bool, en: &'static str, fr_text: &'static str) -> &'static str {
    if fr { fr_text } else { en }
}

fn keep_options(fr: bool) -> Value {
    let days = |n: u32| -> String {
        match (n, fr) {
            (0, true) => "Toujours".into(),
            (0, false) => "Always".into(),
            (1, true) => "1 jour".into(),
            (1, false) => "1 day".into(),
            (n, true) => format!("{n} jours"),
            (n, false) => format!("{n} days"),
        }
    };
    Value::Array([0, 1, 7, 15, 30, 60, 90, 180, 365].iter().map(|&d| json!({ "value": d.to_string(), "label": days(d) })).collect())
}

/// The sections and their fields, with the values now.
fn doc(s: &Shared, fr: bool) -> Value {
    let cfg = s.config.load();
    let mut sections = vec![json!({
        "id": "lecture",
        "name": w(fr, "Playback", "Lecture"),
        "icon": "monitor-play",
        "description": w(fr, "How the live is shown in LiveCut. The recordings do not depend on it.", "Comment le direct est montré dans LiveCut. Les enregistrements n’en dépendent pas."),
        "cards": [{
            "title": w(fr, "The live shown in the app", "Le direct montré dans l’appli"),
            "icon": "monitor-play",
            "fields": [
                { "key": "liveDelay.enabled", "type": "switch", "label": w(fr, "A fixed delay behind the source", "Un retard fixe derrière la source"), "value": cfg.live_delay.enabled,
                  "hint": w(fr, "Off: as near the source as the player can (about 7 s).", "Coupé : au plus près de la source (environ 7 s).") },
                { "key": "liveDelay.seconds", "type": "number", "label": w(fr, "Delay", "Retard"), "unit": "s", "min": 3, "max": 60, "step": 1, "value": cfg.live_delay.seconds,
                  "hint": w(fr, "More delay: fewer pauses when the network is uneven.", "Plus de retard : moins de pauses quand le réseau est irrégulier.") },
            ],
        }],
    })];
    // How long things are kept: shown with their space (Strata Core › LiveCut › Storage).
    sections.push(json!({
        "id": "storage",
        "name": w(fr, "Storage", "Stockage"),
        "cards": [{ "title": "", "fields": [
            { "key": "programmedKeepDays", "type": "select", "space": "loops", "label": w(fr, "Keep the programmed recordings", "Garder les enregistrements programmés"),
              "hint": w(fr, "What a programmed recording recorded stays this long after it, even once the loop has gone past it.", "Ce qu’un enregistrement programmé a enregistré reste tout ce temps, même une fois la boucle passée."),
              "value": cfg.programmed_keep_days.to_string(), "options": keep_options(fr) },
            { "key": "clipsKeepDays", "type": "select", "space": "clips", "label": w(fr, "Keep the clips", "Garder les clips"),
              "hint": w(fr, "Older clips (since they were made) are deleted by themselves.", "Les clips plus anciens (depuis leur création) sont supprimés d’eux-mêmes."),
              "value": cfg.clips_keep_days.to_string(), "options": keep_options(fr) },
        ]}],
    }));
    // For each storage server the Core allows: where the clips go there, and which.
    let targets: Vec<_> = s.sends.all_targets().into_iter().filter(|t| t.kind == "core").collect();
    if !targets.is_empty() {
        let exists = json!([
            { "value": "rename", "label": w(fr, "Send it under another name", "L’envoyer sous un autre nom") },
            { "value": "replace", "label": w(fr, "Replace it", "Le remplacer") },
            { "value": "skip", "label": w(fr, "Do not send it", "Ne pas l’envoyer") },
        ]);
        let cards: Vec<Value> = targets
            .iter()
            .map(|t| {
                json!({
                    "title": t.name,
                    "icon": "upload",
                    "description": t.host,
                    "fields": [
                        { "key": format!("send.{}.folder", t.id), "type": "text", "label": w(fr, "Sub-folder", "Sous-dossier"), "value": t.folder,
                          "placeholder": "{source}/{date}", "hint": w(fr, "Of {source}, {date}, {kind}, {user}.", "Avec {source}, {date}, {kind}, {user}.") },
                        { "key": format!("send.{}.exists", t.id), "type": "select", "label": w(fr, "A file of that name already there", "Un fichier de ce nom déjà là"), "value": t.exists, "options": exists },
                        { "key": format!("send.{}.auto", t.id), "type": "switch", "label": w(fr, "Every new clip sent there", "Chaque nouveau clip y est envoyé"), "value": t.auto },
                    ],
                })
            })
            .collect();
        sections.push(json!({
            "id": "envois",
            "name": w(fr, "Clip sends", "Envois de clips"),
            "icon": "upload",
            "description": w(fr, "The storage servers are those of the Core (Storage); here, how LiveCut sends there.", "Les serveurs de stockage sont ceux du Core (Stockage) ; ici, comment LiveCut y envoie."),
            "cards": cards,
        }));
    }
    json!({ "sections": sections })
}

fn speaks_french(me: &crate::auth::User) -> bool {
    me.lang.is_empty() || me.lang.starts_with("fr")
}

async fn get_settings(State(s): State<Shared>, CurrentUser(me): CurrentUser) -> ApiResult<Json<Value>> {
    require(me.is_admin())?;
    let fr = speaks_french(&me);
    let s2 = s.clone();
    Ok(Json(blocking(move || doc(&s2, fr)).await?))
}

#[derive(Deserialize)]
struct Put {
    #[serde(default)]
    values: Map<String, Value>,
}

fn bad_field(text: String) -> (StatusCode, String) {
    (StatusCode::BAD_REQUEST, json!({ "error": text }).to_string())
}

async fn put_settings(State(s): State<Shared>, CurrentUser(me): CurrentUser, Json(b): Json<Put>) -> ApiResult<Json<Value>> {
    require(me.is_admin())?;
    let fr = speaks_french(&me);
    let mut cfg = (**s.config.load()).clone();
    let mut config_changed = false;
    let num = |v: &Value| v.as_f64().or_else(|| v.as_str().and_then(|x| x.parse().ok()));
    for (k, v) in &b.values {
        match k.as_str() {
            "liveDelay.enabled" => {
                cfg.live_delay.enabled = v.as_bool().unwrap_or(cfg.live_delay.enabled);
                config_changed = true;
            }
            "liveDelay.seconds" => {
                let n = num(v).ok_or_else(|| bad_field(w(fr, "The delay is a number of seconds", "Le retard est un nombre de secondes").into()))?;
                if !(3.0..=60.0).contains(&n) {
                    return Err(bad_field(w(fr, "The delay is 3 to 60 s", "Le retard va de 3 à 60 s").into()));
                }
                cfg.live_delay.seconds = n;
                config_changed = true;
            }
            "programmedKeepDays" | "clipsKeepDays" => {
                let n = num(v).unwrap_or(0.0).clamp(0.0, 3650.0) as u32;
                if k == "programmedKeepDays" {
                    cfg.programmed_keep_days = n;
                } else {
                    cfg.clips_keep_days = n;
                }
                config_changed = true;
            }
            _ => {
                let Some(rest) = k.strip_prefix("send.") else { continue };
                let Some((id, field)) = rest.rsplit_once('.') else { continue };
                let v = v.clone();
                let field = field.to_string();
                s.sends
                    .set_core_options(id, |t| match field.as_str() {
                        "folder" => t.folder = v.as_str().unwrap_or("").to_string(),
                        "exists" => t.exists = v.as_str().unwrap_or("rename").to_string(),
                        "auto" => t.auto = v.as_bool().unwrap_or(false),
                        _ => {}
                    })
                    .map_err(bad_field)?;
            }
        }
    }
    if config_changed {
        cfg.normalize();
        let data = s.data_dir.clone();
        let c = cfg.clone();
        blocking(move || c.save(&data)).await?.map_err(internal)?;
        s.config.store(std::sync::Arc::new(cfg));
        s.recorders.set_config(&s.config.load());
        s.clips.set_config(&s.config.load());
        s.changed("config");
    }
    tracing::info!("settings changed by {} (in the Core)", me.username);
    let s2 = s.clone();
    Ok(Json(blocking(move || doc(&s2, fr)).await?))
}
