# Strata LiveCut

Une appli de **Strata Core** : elle enregistre des sources en continu, en boucle (24 h par défaut,
réglable par source : le plus ancien est effacé au fur et à mesure) et en extrait des passages à
l'image près. La diffusion en direct (l'ancien Streamer) est l'appli Strata Restream.

C'est Strata Cut, branché au Core : l'application et son interface sont les mêmes ; ce que le Core
gère pour toutes les applis en a été retiré.

## Ce que fait LiveCut

- **Sources** : celles du cockpit Strata (entrées SDI, flux ST 2110, sources NDI, flux réseau SRT,
  RTMP, UDP, RTP, HLS, directs YouTube… reçus par le Core). Elles arrivent d'elles-mêmes dans
  LiveCut et prennent le nom qu'elles ont dans le cockpit ; une source nouvelle n'enregistre pas tant
  qu'on n'a pas fait REC ou programmé un créneau.
- **Enregistrement** : un flux réseau que le Core redonne tel qu'il l'a reçu (son relais, MPEG-TS)
  est enregistré tel quel, sans réencodage (segments de 6 s) ; les autres sources du Core sont lues
  en MXL (images v210, son 48 kHz) et encodées en H.264 / AAC au débit choisi, chaque image avec
  le son de son propre instant : l'image est copiée deux images derrière le Core, puis son son
  attendu quatre images au plus (dans ce que MXL garde : 500 ms). Ce qui a manqué (image répétée,
  son absent, recalage) est compté : `capture` dans l'état de la source, et une marque sur sa
  vignette pendant dix minutes. Un proxy léger pour le navigateur.
- **Extraits** : MP4 H.264 haute qualité + AAC, coupés sur l'image exacte, téléchargeables,
  partagés avec des groupes, envoyés vers des serveurs de fichiers (SMB, SFTP, FTP, WebDAV…).
- **Programmation** : chaque source s'enregistre en continu, pendant ses créneaux, ou pas du tout.


## La rédaction (Strata Newsroom)

LiveCut est un connecteur vidéo de la rédaction (`[mos] kind = "video"`, par l'appareil MOS du Core) :

- les clips partagés avec tout le monde sont des objets MOS, avec leur lecture et leur image ;
- la rédaction réserve des places (« vidéo à fournir », `POST /strata/mos/create`) ;
- *Clips › Rédaction* : les vidéos de chaque conducteur dans l'ordre, livrées ou manquantes ;
  « Livrer » remplit une place avec un de ses clips (alors partagé avec tout le monde), « Reprendre »
  la vide : le droit *Livrer un clip à Newsroom* (`cut.newsroom`) ; le clip d'un autre demande en
  plus de pouvoir le partager ;
- chaque vidéo d'un conducteur est dite prête ou non à la rédaction (`POST /api/mos/stat` du Core).

## Réglages

Ce qui est propre à LiveCut (onglet *Réglages* du Core, administrateurs) : le stockage ; les serveurs
de fichiers où partent les extraits ; ce que chaque groupe du Core peut faire (groupes, droits) ; le
délai du direct affiché et la garde des ressources.

## Droits

Ils sont dans la fiche (`strata-app.toml`, `[[rights]]`) et se donnent aux groupes dans le Core ; un
administrateur les a tous. Chaque requête demande celui de son geste :

- **Control Room** : `control.access` (la page), `control.rec.start`, `control.rec.stop` (toutes) ou
  `control.rec.stop.own` (les siennes), `control.slots.own` et `control.slots.all` (la programmation).
- **Extraction** : `cut.access` (la page), `cut.view`, `cut.make` (faire un clip, annuler ou relancer
  les siens, piloter une page web), `cut.cancel` (annuler, ranger et relancer ceux des autres, sur une
  source qu'on voit), `cut.send`, `cut.newsroom`.
- **Clips** : `clips.access` (la page), `clips.own.*` et `clips.all.*` (voir, télécharger, partager,
  envoyer, supprimer).
- **Réglages** : `livecut.recorders` (ajouter, régler, ordonner les enregistreurs, leur logo),
  `livecut.recorders.delete` (supprimer un enregistreur, vider sa boucle, les *Sources absentes*). Les
  réglages d'un enregistreur envoyés d'un coup (`PUT /api/recorders/<id>`) demandent aussi le droit de
  lancer ou d'arrêter l'enregistrement quand ils le changent.

Restent aux administrateurs : les réglages de l'appli (dans le Core), les serveurs de fichiers, les
ressources, et ce qui reste ici des lives (`/api/streams`, `/api/program`, `/api/slates`), que Strata
Restream a repris.

## Ce que fait le Core (et plus LiveCut)

- **Les sources** : on les ajoute dans le cockpit (Sources), y compris les directs YouTube (Flux
  réseau › YouTube : cookies d'un compte, client, proxy).

- **Les comptes, les groupes, la connexion, l'annuaire (SSO)** : LiveCut reçoit la personne
  connectée par les en-têtes `X-Strata-*` du Core. Un administrateur des serveurs est
  administrateur de LiveCut ; les autres ont ce que leurs groupes du Core reçoivent dans LiveCut
  (*Réglages › Accès* : droits, sources, serveurs de fichiers, destinations). Chaque requête est
  vérifiée avec les droits (`X-Strata-Rights`) et les sources (`X-Strata-Sources`) du moment ;
  qui n'a aucune page n'a rien (temps réel, sources, jauges, serveurs de fichiers). Un changement
  dans le Core (`POST /strata/changed`) ferme les connexions ouvertes : chaque page se reconnecte
  aussitôt avec ses droits du moment, sans être rechargée (relue aussi toutes les 30 s).
- **Le matériel et la réception** : cartes DeckLink, NDI, ST 2110, flux réseau entrants.
- **La santé** : le journal (ce que LiveCut écrit sur sa sortie), les alertes (LiveCut déclare les
  siennes au Core : source perdue, image noire ou figée, silence, direct coupé, disque plein),
  les ressources du serveur.
- **La maintenance** : le service, son redémarrage.
- **Les mises à jour, le service, l'heure** (PTP / NTP), le nom du serveur et son fuseau.

## L'appli dans le Core

`strata-app.toml` : identifiant `livecut`, port 8101, `access = "/strata/access"` (le cockpit ne la
montre qu'à qui y a une page). Le Core lui donne son adresse d'écoute (`STRATA_APP_BIND`), son
dossier de données (`STRATA_APP_DATA`), l'API du Core (`STRATA_CORE_URL`), le domaine et la
bibliothèque MXL (`STRATA_MXL_DOMAIN`, `STRATA_MXL_LIB`). Il faut FFmpeg sur le serveur (et yt-dlp
pour YouTube, Chrome, Xvfb et PulseAudio pour les pages web), et le Core 0.5.153 au moins
(historique MXL de 500 ms).

Routage : seul le Core le fait (*Flux › Gestion des flux*). Chaque recorder d'une source du Core est
une entrée de LiveCut (`[inputs]`, `/strata/inputs`) : le Core lit sa source et la change
(`PUT /strata/inputs/<id>`, demandé d'abord quand il enregistre : `force`) ; « aucune » est refusée
(on supprime le recorder dans LiveCut). Une source retirée du Core n'est plus une entrée : son
recorder reste, avec ses enregistrements, dans *Sources absentes*. LiveCut montre la source en lecture, avec un lien vers sa
ligne. Les destinations des lives sont les sorties que le Core donne à LiveCut (`[outputs]`).

Disque plein : ses deux espaces (`loops`, `clips`) déclarent `full = "/strata/storage/full"`.
Quand le Core dit l'un plein (et au démarrage, par `storage.<id>.full` de `runtime`), LiveCut
arrête d'y écrire : REC coupé comme par un opérateur (ce qui est enregistré reste), créneaux
programmés en cours arrêtés, extractions en cours ou en attente en échec « Disque plein » ; rien
n'y démarre (« disk full ») et rien n'est effacé pour faire de la place. Une source envoyée en
direct reste reçue pour ses lives (ils lisent la copie du flux reçu, jamais la boucle) sans rien
écrire : sa boucle s'arrête (fichiers fermés), le direct continue ; la mire que le Streamer montre
(son lecteur lit la boucle) s'arrête. Plus plein : tout est de nouveau permis, rien ne repart de
soi-même (la boucle d'une source en direct reprend au prochain REC ou créneau).

Une release : `livecut-<version>-linux-x86_64.tar.gz` (`bin/strata-livecut`, la fiche), avec
`release.json` et `SHA256SUMS` ; le Core l'installe depuis sa Bibliothèque.

## Développer

Prérequis : Rust (stable), Node.js 22, FFmpeg.

```bash
cd web && npm ci && npm run build && cd ..
STRATA_LIVECUT_DEV=1 STRATA_APP_DATA=./data cargo run -- --bind 127.0.0.1:8101
```

`STRATA_LIVECUT_DEV=1` : sans le Core devant, la personne est un administrateur local. Avec un Core
sur la machine (`STRATA_CORE_URL`, par défaut `http://127.0.0.1:8080`), ses sources, ses groupes et
ses sorties sont utilisés.

Vérifier : `cargo clippy --all-targets -- -D warnings`, `cargo test`, `cd web && npm run typecheck &&
npm run i18n`.

## Publier une version

Actions › Release › Run workflow, avec la version (`0.1.0`) : l'interface et le serveur sont
construits, l'archive, la fiche et les empreintes publiées dans une release `v0.1.0`.
