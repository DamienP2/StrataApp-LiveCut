//! Un GPU demandé au Core pour un travail qui n'est pas du temps réel (une extraction) : le bail
//! attend dans la file du Core qu'une carte ait de la place, sans gêner les directs
//! (`/api/hardware/gpus/leases`, voir APPLIS.md du Core). Appels bloquants (`spawn_blocking`).
use serde_json::{json, Value};

use crate::core::core;

const LEASES: &str = "/api/hardware/gpus/leases";

/// Où encoder : le processeur (x264), ou une carte NVIDIA (son numéro pour `-gpu`, s'il est dit).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Card {
    Cpu,
    Nvenc(Option<u32>),
}

/// Ce que le Core dit de faire maintenant.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Order {
    /// Attendre, ne rien lancer.
    Queued,
    /// Travailler là.
    Running(Card),
    /// Se mettre en pause en gardant où on en est.
    Paused,
    /// Arrêter et oublier ce travail (annulé depuis la page du Core).
    Cancelled,
}

fn order_of(v: &Value) -> Order {
    match v["state"].as_str() {
        Some("running") => {
            let g = &v["gpu"];
            Order::Running(if g.is_object() && g["api"].as_str() == Some("nvenc") { Card::Nvenc(g["index"].as_u64().map(|i| i as u32)) } else { Card::Cpu })
        }
        Some("paused") => Order::Paused,
        Some("cancelled") => Order::Cancelled,
        _ => Order::Queued,
    }
}

/// Un bail de la file d'attente ; rendu quand il est lâché.
pub struct Lease {
    id: String,
    ask: Value,
}

fn ask(body: &Value) -> Result<(String, Order), String> {
    let (status, v) = core().post_status(LEASES, body)?;
    if !(200..300).contains(&status) {
        return Err(format!("Core {LEASES}: {status} {v}"));
    }
    let id = v["id"].as_str().filter(|s| !s.is_empty()).ok_or("no lease id")?.to_string();
    Ok((id, order_of(&v)))
}

impl Lease {
    /// Demande un GPU pour encoder (`codec`) dans la file. Une erreur : pas de file (un Core plus
    /// ancien, ou LiveCut lancé hors du Core).
    pub fn ask(name: &str, task: &str, codec: &str, format: &str) -> Result<(Lease, Order), String> {
        let name: String = name.chars().filter(|c| !c.is_control()).take(120).collect();
        let body = json!({
            "name": name, "task": task, "work": "encode", "codec": codec, "format": format,
            "api": "nvenc", "realtime": false, "priority": 0, "pids": [],
        });
        let (id, order) = ask(&body)?;
        Ok((Lease { id, ask: body }, order))
    }

    /// Un battement, avec l'avancement (%) et le processus : ce qu'il faut faire. `None` : rien de
    /// sûr (un battement perdu), continuer. Un bail perdu (le Core redémarré, un silence) est
    /// redemandé ; sans réponse, `None` aussi.
    pub fn beat(&mut self, progress: Option<f64>, pid: Option<u32>) -> Option<Order> {
        let mut b = json!({});
        if let Some(p) = progress {
            b["progress"] = json!((p * 10.0).round() / 10.0);
        }
        if let Some(p) = pid {
            b["pids"] = json!([p]);
        }
        match core().post_status(&format!("{LEASES}/{}", self.id), &b) {
            Ok((404, _)) => {
                let mut again = self.ask.clone();
                again["pids"] = json!(pid.into_iter().collect::<Vec<_>>());
                let (id, order) = ask(&again).ok()?;
                self.id = id;
                Some(order)
            }
            Ok((s, v)) if (200..300).contains(&s) => Some(order_of(&v)),
            _ => None,
        }
    }
}

impl Drop for Lease {
    fn drop(&mut self) {
        let path = format!("{LEASES}/{}", self.id);
        std::thread::spawn(move || {
            if let Err(e) = core().delete(&path) {
                tracing::debug!("GPU lease given back: {e}");
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_the_core_says() {
        let gpu = json!({"pci": "0000:3b:00.0", "name": "RTX A4000", "api": "nvenc", "index": 1, "node": null});
        assert_eq!(order_of(&json!({"state": "running", "gpu": gpu})), Order::Running(Card::Nvenc(Some(1))));
        // Running with no card: the processors.
        assert_eq!(order_of(&json!({"state": "running", "gpu": null})), Order::Running(Card::Cpu));
        assert_eq!(order_of(&json!({"state": "running", "gpu": {"api": "vaapi", "node": "/dev/dri/renderD128"}})), Order::Running(Card::Cpu));
        assert_eq!(order_of(&json!({"state": "queued", "position": 2})), Order::Queued);
        assert_eq!(order_of(&json!({"state": "paused"})), Order::Paused);
        assert_eq!(order_of(&json!({"state": "cancelled", "gpu": null})), Order::Cancelled);
    }
}
