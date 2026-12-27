//! Real time: `GET /ws` (spec § 2.6).
use axum::{
    extract::{
        ws::{Message, WebSocket, WebSocketUpgrade},
        State,
    },
    response::{IntoResponse, Response},
    routing::get,
    Router,
};
use serde_json::{json, Value};
use tokio::sync::broadcast::error::RecvError;

use crate::{
    auth::{CurrentUser, User},
    state::{Audience, Shared},
};

pub fn routes() -> Router<Shared> {
    Router::new().route("/ws", get(upgrade))
}

async fn upgrade(
    State(s): State<Shared>,
    CurrentUser(me): CurrentUser,
    ws: WebSocketUpgrade,
) -> Response {
    // Only who may open one of LiveCut's pages.
    if !may_open(&me) {
        return (axum::http::StatusCode::FORBIDDEN, "you do not have the rights for this").into_response();
    }
    ws.on_upgrade(move |socket| run(s, me, socket))
}

/// May open one of LiveCut's pages (the real time, the sources' list, the gauges are theirs).
pub fn may_open(me: &User) -> bool {
    ["control.access", "cut.access", "clips.access"].iter().any(|p| me.can(p))
}

/// The items of a list this account sees: those of the sources it may see (`key`: the field that
/// names the source in each item). An admin, or an account with every source, sees them all.
pub fn only_seen(me: &User, list: Value, key: &str) -> Value {
    match list {
        Value::Array(v) => Value::Array(v.into_iter().filter(|x| x.get(key).and_then(Value::as_str).is_none_or(|id| crate::groups::sees_source(me, id))).collect()),
        other => other,
    }
}

/// An event as this account receives it: the sources, their states and the programme cut down to
/// its sources; the programme only for who may open the Control Room. None: not for it.
fn for_me(me: &User, text: &str) -> Option<String> {
    let all = me.inputs.is_none() && (me.is_admin() || crate::groups::sources_of(me).is_none());
    let control = me.can("control.access");
    if all && control {
        return Some(text.to_string());
    }
    let Ok(mut v) = serde_json::from_str::<Value>(text) else { return Some(text.to_string()) };
    let (field, key) = match v.get("type").and_then(Value::as_str) {
        Some("schedules") if !control => return None,
        Some("schedules") => ("slots", "recorder"),
        Some("recorders") => ("recorders", "id"),
        Some("status") => ("status", "id"),
        _ => return Some(text.to_string()),
    };
    if all {
        return Some(text.to_string());
    }
    let list = v.get_mut(field).map(Value::take).unwrap_or(Value::Null);
    v[field] = only_seen(me, list, key);
    Some(v.to_string())
}

/// The event that closes every open connection: each page reconnects at once, through the Core,
/// and gets its person's rights and sources as they are now (a connection keeps those of its start).
const RECONNECT: &str = r#"{"type":"reconnect"}"#;

/// Asks every open page to reconnect (the Core said what people may see or do changed); the
/// live views of the web pages end too, and are asked again with the rights of now.
pub fn reconnect_all(events: &crate::state::Events) {
    events.send(Audience::All, json!({"type": "reconnect"}));
}

/// Is this event the one that asks every page to reconnect?
pub fn is_reconnect(json: &str) -> bool {
    json == RECONNECT
}

/// Does this user receive an event sent to `a`?
pub fn reaches(a: &Audience, u: &User) -> bool {
    match a {
        Audience::All => true,
        Audience::Setters => u.can("livecut.recorders"),
        Audience::NotSetters => !u.can("livecut.recorders"),
        Audience::Jobs => true,
    }
}

fn hello(s: &Shared, me: &User) -> Value {
    let cfg = s.config.load();
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    let mut v = json!({"type": "hello", "user": me.public(), "serverName": crate::auth::server_name(s), "serverTime": now, "timezone": cfg.timezone});
    if let Value::Object(m) = &mut v {
        m.extend(s.app_hello(me));
    }
    v
}

async fn run(s: Shared, me: User, mut socket: WebSocket) {
    // Subscribe before the hello: nothing is missed in between.
    let mut events = s.events.subscribe();
    let mut closing = s.closing.subscribe();
    if *closing.borrow() || socket.send(Message::Text(hello(&s, &me).to_string().into())).await.is_err() {
        return;
    }
    loop {
        tokio::select! {
            ev = events.recv() => match ev {
                Ok(ev) => {
                    let text = if ev.audience == Audience::Jobs { Some(json!({"type": "jobs", "jobs": s.clips.jobs_json(&me)}).to_string()) } else { for_me(&me, &ev.json) };
                    if let Some(text) = text.filter(|_| reaches(&ev.audience, &me)) {
                        if socket.send(Message::Text(text.into())).await.is_err() {
                            break;
                        }
                    }
                    if is_reconnect(&ev.json) {
                        break;
                    }
                }
                // Too slow: close, the client reconnects and gets everything anew.
                Err(RecvError::Lagged(_)) | Err(RecvError::Closed) => break,
            },
            _ = closing.changed() => break,
            msg = socket.recv() => match msg {
                Some(Ok(Message::Close(_))) | None | Some(Err(_)) => return,
                Some(Ok(_)) => {}
            },
        }
    }
    let _ = socket.send(Message::Close(None)).await;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rights_changed_closes_every_page() {
        let events = crate::state::Events::new(8);
        let mut rx = events.subscribe();
        reconnect_all(&events);
        let ev = rx.try_recv().unwrap();
        assert!(ev.audience == Audience::All && is_reconnect(&ev.json));
    }

    #[test]
    fn pages_open_to_their_rights_only() {
        let mut u = crate::auth::test_user("v", false, &[]);
        u.rights = Some(vec![]);
        assert!(!may_open(&u));
        u.rights = Some(vec!["clips.access".into()]);
        assert!(may_open(&u));
        assert!(may_open(&crate::auth::test_user("a", true, &[])));
        // Without the Control Room: no schedules, a source not given cut out.
        u.sources = Some(vec![]);
        assert!(for_me(&u, r#"{"type":"schedules","slots":[]}"#).is_none());
    }

    #[test]
    fn audiences() {
        let admin = crate::auth::test_user("a", true, &[]);
        let viewer = crate::auth::test_user("v", false, &[]);
        assert!(reaches(&Audience::All, &viewer));
        assert!(reaches(&Audience::Setters, &admin) && !reaches(&Audience::Setters, &viewer));
        assert!(reaches(&Audience::NotSetters, &viewer) && !reaches(&Audience::NotSetters, &admin));
    }
}
