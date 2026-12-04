# status.json — was andere Apps vor dem Schreiben ins Projekt prüfen

Ab dem neuen Grundbild (stage-system ENTSCHEIDUNGEN 04.12.2026) schreiben Dienste wie
TrackingRecorder, MySens/Mocap, der HDRI-Dienst und gaussian-splat-remote **in die lokale
Arbeitskopie** `D:\Projekte\<KURZNAME>\…`; syncomat überträgt aufs NAS. Vorher lesen sie
`status.json`, um zu wissen, ob ihr Zielordner hier abonniert ist.

## Ort

| System | Pfad |
|---|---|
| Windows | `%LOCALAPPDATA%\ch.ca-se.syncomat\status.json` |
| Mac | `~/Library/Application Support/ch.ca-se.syncomat/status.json` |

Nur lesen. syncomat schreibt die Datei bei jeder Änderung neu, sonst alle 10 s (Herzschlag).

## Felder (schema 1)

```json
{
  "schema": 1,
  "geschrieben": "2026-12-04T20:15:03.120Z",
  "version": "0.9.53",
  "geraet_id": "CV6MJYL-…",
  "rechner": "render",
  "schreibt_gerade": false,
  "projekte_ordner": "D:\\Projekte\\",
  "nas_verbunden": true,
  "abos": [
    {
      "folder_id": "dz-projekt-baff_aufbau_studio_schwoerstadt-1",
      "name": "Aufbau Studio Schwörstadt",
      "kurzname": "BAFF_AUFBAU_STUDIO_SCHWOERSTADT",
      "path": "D:\\Projekte\\BAFF_AUFBAU_STUDIO_SCHWOERSTADT",
      "zustand": "idle",
      "needBytes": 0,
      "needItems": 0,
      "localBytes": 123456789,
      "fehler": null,
      "auswahl": ["02_ASSETS/TRACKING"],
      "nas_verbunden": true,
      "stand_vom": "2026-12-04T20:15:01.000Z"
    }
  ]
}
```

| Feld | Bedeutung |
|---|---|
| `geschrieben` | Zeit des letzten Schreibens (UTC). Älter als 60 s → syncomat läuft nicht → **nicht schreiben**, Hinweis zeigen. |
| `abos[].folder_id` | Kennung des Projekts (bleibt beim Verlegen gleich). Abgleichen mit dem Katalog des Wächters. |
| `abos[].kurzname` | Ordnername auf dem NAS und lokal. |
| `abos[].path` | **Massgebend** für den lokalen Ort. Nicht selbst aus `projekte_ordner` + Kurzname bauen. |
| `abos[].auswahl` | `[]` = ganzes Projekt. Sonst die gewählten Ordner, relativ zum Projekt, mit `/`, Unicode NFC. |
| `abos[].zustand` | `idle`, `scanning`, `syncing`, `error`, `paused`, `unknown`. |
| `abos[].fehler` | Text des Syncthing-Fehlers oder `null` (z. B. zu wenig Platz, Ordner fehlt, C: voll). |
| `abos[].nas_verbunden` | Der NAS-Hub dieses Abos ist gerade verbunden. |
| `abos[].stand_vom` | Letzter Zeitpunkt, an dem das Abo nachweislich gleich war wie das NAS (hier nichts offen, am NAS nichts offen von hier). `null` = noch nie. |

## Darf ich nach `<Zielordner>` schreiben?

`Zielordner` relativ zum Projekt, z. B. `02_ASSETS/TRACKING/2026-12-04_STUDIO`.

1. `geschrieben` ist jünger als 60 s.
2. Es gibt ein Abo mit der `folder_id` des Projekts.
3. Der Zielordner ist abgedeckt: `auswahl` ist `[]`, **oder** ein Eintrag `a` erfüllt
   `Zielordner == a` oder `Zielordner` beginnt mit `a + "/"`.
   (Vergleich mit NFC-normalisierten Namen, Gross/Klein genau.)
4. `zustand` ist nicht `error` und nicht `paused`.

Sonst **nicht schreiben** und sichtbar melden („Projekt X ist auf diesem Rechner nicht
abonniert“ bzw. „… Ordner 02_ASSETS/TRACKING nicht in der Auswahl“). Nie den
Projektordner selbst anlegen: Liegt `D:\Projekte\<KN>` schon da, lehnt syncomat ein
späteres Abo ab („gibt es schon und ist nicht leer“).

## Ist meine Datei auf dem NAS?

Angekommen ist sie, wenn `nas_verbunden` true ist und `stand_vom` **jünger** ist als die
Änderungszeit der Datei. Bis dahin „wartet aufs NAS“ zeigen. Während der Wächter ein
Projekt verlegt (1–3 min), bleibt `stand_vom` stehen; es geht nichts verloren.

## Was syncomat nie überträgt (auch im abonnierten Ordner)

`*.tmp`, `*.temp`, `*.swp`, `*~`, `.DS_Store`, `Thumbs.db`, `desktop.ini`, `._*` — also
Zwischendateien als `*.tmp` schreiben und am Schluss umbenennen. Dazu Unreal-Caches
(`DerivedDataCache`, `Intermediate`, `*.pdb`, `.vs`) und Teile von `Saved/`
(siehe `src/lib/abo.ts`, `ABO_BASIS`).
