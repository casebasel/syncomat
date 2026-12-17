import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";
import {
  folderError,
  getDeviceStats,
  getFolderStats,
  getFolderIgnores,
  getFolderStatus,
  getRemoteCompletion,
  getConfig,
  putFolder,
  type Config,
  type Connection,
  type DeviceID,
  type Endpoint,
  type Folder,
  type FolderStatus,
  type PendingFolder,
} from "./syncthing";
import { isAboFolderId } from "./datenzentrale";
import { projektFarbe, projektIdAusFolderId } from "./projektFarbe";
import { freiAufD, INHALT_LABEL, istInhaltOrdner, nasProjekte, type NasProjekt } from "./nasProjekte";
import { auswahlAusIgnores, schutzRegeln, type GeraeteRolle } from "./abo";
import { WUNSCH_PROTOKOLL, ladeErledigt, type WunschErgebnis } from "./wuensche";
import { fetchConflictsCoalesced } from "./conflicts";
import { notify } from "./notifications";

// ── Übersicht Projekte × Rechner ─────────────────────────────────
//
// Zeilen: Projekte auf dem NAS (Abo-Ordner dz-…) und die Plugins (Ordner „an
// alle“). Spalten: dieser Rechner zuerst, dann die anderen syncomat-Rechner.
// Den Stand der ANDEREN Rechner kennt dieser Rechner für Projekte, die er
// selbst nicht abonniert hat, nicht aus Syncthing — darum meldet jedes Gerät
// seine Abos (und Rolle, frei auf D:) über den internen Kanal
// (`.syncomat/abos/<deviceID>.json` in syncomat-intern).

export type ZellZustand = "aktuell" | "laedt" | "angehalten" | "nicht" | "unbekannt";

export type Zelle = {
  zustand: ZellZustand;
  /** 0–100 beim Laden */
  prozent?: number;
  /** nur Unterordner abonniert */
  teil?: boolean;
  /** Rechner gerade nicht verbunden (letzter bekannter Stand) */
  offline?: boolean;
  grund?: string;
  /** gewählte Unterordner ([] = ganzes Projekt; fehlt = unbekannt) */
  auswahl?: string[];
  /** Dateien hier AUSSERHALB der Auswahl — werden nicht abgeglichen, also
   * auch nicht gesichert (z. B. ein neu angelegter Ordner). */
  ungesichert?: { anzahl: number; beispiele: string[] };
  /** Konfliktkopien (.sync-conflict-…) in diesem Ordner hier */
  konflikte?: number;
  /** Dateien, die Syncthing hier nicht abgleichen kann */
  dateifehler?: number;
  /** Das NAS führt dieses Abo nicht mehr (Projekt dort gelöscht): die Dateien
   * hier sind die letzte Kopie. Löschen über syncomat bleibt verweigert. */
  verwaist?: boolean;
  /** Seit wann (ms) dieser Rechner beim Laden nicht vorankommt (nur live
   * geprüfte Gegenstellen). */
  haengt?: number;
  /** Was der Gegenstelle noch fehlt (live, aus Syncthing). */
  offenDateien?: number;
  offenBytes?: number;
  /** Das NAS übernimmt den Stand von hier nicht (kommt seit `seit` nicht
   * voran). 17.12.2026: volle Quota auf dem NAS — Scrubs.umap kam nie auf den
   * i9, angezeigt wurde nur „lädt 98 %“. */
  nasHaengt?: { seit: number; dateien: number; bytes: number };
};

/** Kommt eine Gegenstelle so lange nicht voran, gilt sie als hängend. */
export const HAENGT_MS = 10 * 60_000;

/** Text für ein Abo, das das NAS nicht mehr führt (24.11.2026, stage-system). */
export const VERWAIST_TEXT = "nicht mehr auf dem NAS — letzte Kopie hier";

export type Zeile = {
  folderId: string;
  name: string;
  art: "projekt" | "plugin";
  farbe: string | null;
  /** auf diesem Rechner eingerichtet */
  hier: Folder | null;
  /** Angebot des NAS (noch nicht abonniert) */
  angebot: NasProjekt | null;
  zellen: Record<DeviceID, Zelle>;
  /** irgendwo angehalten */
  stoerung: boolean;
  /** Grösse der Arbeitskopie auf diesem Rechner (nur wenn hier). */
  bytes: number | null;
  /** Hier noch zu laden (Bytes), nur wenn hier. */
  offenBytes: number | null;
  /** Letzte abgeglichene Änderung (ms, aus Syncthing), nur wenn hier. */
  zuletztGeaendert: number | null;
};

export type Spalte = {
  id: DeviceID;
  name: string;
  ich: boolean;
  online: boolean;
  rolle: GeraeteRolle | null;
  freiD: number | null;
  /** Gesamtgrösse des Projekt-Laufwerks (null = unbekannt, ältere Version) */
  totalD: number | null;
  /** nimmt Wünsche anderer Rechner an (syncomat ≥ v0.9.27) */
  kannWuensche: boolean;
  /** nicht direkt verbunden, aber über das NAS erreichbar (frische Notiz) */
  ueberNas?: boolean;
  /** Dateisystem von D: (Abos nur auf NTFS); null = unbekannt / kein D: */
  dFs: string | null;
  /** zuletzt verbunden (ms), wenn gerade nicht verbunden */
  zuletzt?: number | null;
};

type AboNotizEintrag = { folder_id: string; name: string } & Zelle;
type AboNotiz = {
  by: DeviceID;
  at: number;
  rolle: GeraeteRolle;
  frei_d: number | null;
  /** Dateisystem von D: */
  d_fs?: string | null;
  /** Gesamtgrösse von D: (für Speicherbalken) */
  total_d?: number | null;
  abos: AboNotizEintrag[];
  /** Protokoll der Wünsche (fehlt = ältere Version, nimmt keine an) */
  kann_wuensche?: number;
  /** eigener Computername (für Geräte, die anderswo ohne Namen eingetragen sind) */
  name?: string;
  wuensche_erledigt?: WunschErgebnis[];
};

const KIND = "abos";
const TAKT_MS = 3_000;
const NOTIZ_MS = 15_000;
/** Eine Notiz älter als das gilt als „nicht mehr gemeldet“. */
const NOTIZ_ALT_MS = 25 * 60_000;
/** Notiz spätestens so oft neu schreiben (Lebenszeichen über den Kanal). */
const HERZSCHLAG_MS = 10 * 60_000;

export function zelleAusStatus(s: FolderStatus | null, f: Folder): Zelle {
  if (f.paused) return { zustand: "angehalten", grund: "Pausiert" };
  if (!s) return { zustand: "unbekannt" };
  const err = folderError(s);
  if (err) return { zustand: "angehalten", grund: err };
  const fehler = s.errors > 0 ? { dateifehler: s.errors } : {};
  const total = s.localBytes + s.needBytes;
  if (s.needBytes > 0 || s.state === "syncing") {
    return { zustand: "laedt", prozent: total > 0 ? Math.floor((s.localBytes / total) * 100) : 0, ...fehler };
  }
  return { zustand: "aktuell", ...fehler };
}

/** Stand eines Projekts über alle Rechner, die es abonniert haben. */
export type ZeilenStand =
  | { art: "alle"; anzahl: number }
  | { art: "teils"; aktuell: number; anzahl: number; aus: number; laedt: number }
  | { art: "keiner" };
export function zeilenStand(z: Zeile): ZeilenStand {
  const abos = Object.values(z.zellen).filter((c) => c.zustand !== "nicht" && c.zustand !== "unbekannt");
  if (abos.length === 0) return { art: "keiner" };
  const aktuell = abos.filter((c) => c.zustand === "aktuell" && !c.offline && !c.konflikte && !c.dateifehler).length;
  if (aktuell === abos.length) return { art: "alle", anzahl: abos.length };
  return {
    art: "teils",
    aktuell,
    anzahl: abos.length,
    aus: abos.filter((c) => c.offline).length,
    laedt: abos.filter((c) => c.zustand === "laedt").length,
  };
}

/** Braucht diese Zelle Aufmerksamkeit? (angehalten, Konflikte, Dateifehler) */
export const zelleStoerung = (z: Zelle) =>
  z.zustand === "angehalten" || (z.konflikte ?? 0) > 0 || (z.dateifehler ?? 0) > 0 || !!z.nasHaengt || !!z.haengt;

/** Prozent grob runden, damit die Notiz nicht bei jedem Byte neu geschrieben wird. */
const grob = (z: Zelle): Zelle => (z.prozent != null ? { ...z, prozent: Math.floor(z.prozent / 10) * 10 } : z);

export function useUebersicht({
  ep,
  ready,
  config,
  pending,
  myID,
  myName,
  connections,
  intern,
  ohneSyncomat,
  rolle,
  erledigtHier,
  gemeldeteNamen = {},
}: {
  ep: Endpoint | null;
  ready: boolean;
  config: Config | null;
  pending: PendingFolder[];
  myID: DeviceID | null;
  myName: string;
  connections: Record<DeviceID, Connection>;
  intern: Folder | null;
  /** Geräte ohne syncomat (z. B. NAS-Hub) — keine Spalte. */
  ohneSyncomat: Set<DeviceID>;
  rolle: GeraeteRolle;
  /** Ergebnisse der an diesen Rechner gerichteten Wünsche (useWuensche). */
  erledigtHier?: WunschErgebnis[];
  /** Namen aus den Versionsnotizen (Rückfall, wenn die Abos-Notiz fehlt). */
  gemeldeteNamen?: Record<DeviceID, string | undefined>;
}) {
  const [status, setStatus] = useState<Record<string, FolderStatus | null>>({});
  const [remote, setRemote] = useState<Record<string, Record<DeviceID, Zelle>>>({});
  const [notizen, setNotizen] = useState<Record<DeviceID, AboNotiz>>({});
  const [frei, setFrei] = useState<{ frei: number; total: number; fs: string } | null>(null);
  /** Wirklich geltende Auswahl je eigenem Abo (aus der .stignore). */
  const [auswahlHier, setAuswahlHier] = useState<Record<string, string[] | null>>({});
  const [ungesichert, setUngesichert] = useState<Record<string, { anzahl: number; beispiele: string[] }>>({});
  const [konflikte, setKonflikte] = useState<Record<string, number>>({});
  const [zuletzt, setZuletzt] = useState<Record<DeviceID, number>>({});
  const [geaendert, setGeaendert] = useState<Record<string, number>>({});
  const konfliktVorherRef = useRef<Record<string, number>>({});
  /** Letzter Rest je Ordner|Gegenstelle und seit wann er gleich ist. */
  const fortschrittRef = useRef<Record<string, { sig: string; seit: number }>>({});
  /** Schon gemeldete NAS-Hänger (nur einmal benachrichtigen). */
  const nasGemeldetRef = useRef<Set<string>>(new Set());
  const lastNoteRef = useRef("");
  /** Zuletzt geschrieben (ms) — die Notiz wird spätestens alle 10 min erneuert,
   * damit andere sehen, dass dieser Rechner läuft (auch ohne direkte
   * Verbindung, z. B. der Mac über ZeroTier nur zum NAS). */
  const lastNoteAtRef = useRef(0);

  const folders = (config?.folders ?? []).filter((f) => f.id !== intern?.id && !istInhaltOrdner(f));
  const folderKey = folders.map((f) => `${f.id}:${f.paused ? 1 : 0}:${f.devices.length}`).join(",");

  // Eigener Stand der Ordner (schnell) + freier Platz auf D:
  useEffect(() => {
    if (!ep || !ready) return;
    let cancelled = false;
    const run = async () => {
      const next: Record<string, FolderStatus | null> = {};
      for (const f of folders) next[f.id] = await getFolderStatus(ep, f.id).catch(() => null);
      if (!cancelled) setStatus(next);
    };
    void run();
    const id = setInterval(() => void run(), TAKT_MS);
    const aw = async () => {
      const m: Record<string, string[] | null> = {};
      for (const f of folders.filter((x) => isAboFolderId(x.id))) {
        m[f.id] = await getFolderIgnores(ep, f.id)
          .then((r) => auswahlAusIgnores(r.ignore))
          .catch(() => null);
      }
      if (!cancelled) setAuswahlHier(m);
    };
    void aw();
    const id3 = setInterval(() => void aw(), NOTIZ_MS);
    // Alle 5 min: liegen hier Dateien ausserhalb der Auswahl? (Rust-Prüfung
    // „Alles statt Auswahl“: was dann neu dazukäme, wird heute nicht gesichert.)
    const ug = async () => {
      const m: Record<string, { anzahl: number; beispiele: string[] }> = {};
      for (const f of folders.filter((x) => isAboFolderId(x.id))) {
        const ign = await getFolderIgnores(ep, f.id).catch(() => null);
        const sel = ign ? auswahlAusIgnores(ign.ignore) : null;
        if (!ign || !sel || sel.length === 0) continue;
        const r = await invoke<{ streuner: string[]; streuner_anzahl: number }>("auswahl_pruefen", {
          root: f.path,
          alt: sel,
          neu: [],
          ...schutzRegeln(ign.ignore ?? []),
          index: null,
        }).catch(() => null);
        if (r && r.streuner_anzahl > 0) m[f.id] = { anzahl: r.streuner_anzahl, beispiele: r.streuner.slice(0, 5) };
      }
      if (!cancelled) setUngesichert(m);
    };
    void ug();
    const id4 = setInterval(() => void ug(), 5 * 60_000);
    // Konfliktkopien je Ordner (alle 5 min, wie früher in der Seitenleiste).
    const kf = async () => {
      const m: Record<string, number> = {};
      for (const f of folders) {
        const liste = await fetchConflictsCoalesced(f.path).catch(() => null);
        if (liste && liste.length > 0) m[f.id] = liste.length;
      }
      if (cancelled) return;
      for (const f of folders) {
        const n = m[f.id] ?? 0;
        if (n > (konfliktVorherRef.current[f.id] ?? 0)) {
          void notify("Konflikt in " + (f.label || f.id), `${n} Konfliktkopie(n) — in syncomat ansehen und auflösen.`);
        }
      }
      konfliktVorherRef.current = m;
      setKonflikte(m);
    };
    void kf();
    const id5 = setInterval(() => void kf(), 5 * 60_000);
    const zs = async () => {
      const st = await getDeviceStats(ep).catch(() => null);
      if (!st || cancelled) return;
      const m: Record<DeviceID, number> = {};
      for (const [id, v] of Object.entries(st)) {
        const t = v.lastSeen ? Date.parse(v.lastSeen) : NaN;
        // Syncthing meldet „nie“ als 1970
        if (Number.isFinite(t) && t > 86_400_000) m[id] = t;
      }
      setZuletzt(m);
      const fs = await getFolderStats(ep).catch(() => null);
      if (fs && !cancelled) {
        const g: Record<string, number> = {};
        for (const [id, v] of Object.entries(fs)) {
          const t = v.lastFile?.at ? Date.parse(v.lastFile.at) : NaN;
          if (Number.isFinite(t) && t > 86_400_000) g[id] = t;
        }
        setGeaendert(g);
      }
    };
    void zs();
    const id6 = setInterval(() => void zs(), 60_000);
    const fd = () => void freiAufD().then((v) => !cancelled && setFrei(v));
    fd();
    const id2 = setInterval(fd, 60_000);
    // Mac: Projektordner gewählt/geändert → Platz gleich neu lesen.
    window.addEventListener("syncomat-wurzel", fd);
    return () => {
      cancelled = true;
      clearInterval(id);
      clearInterval(id2);
      window.removeEventListener("syncomat-wurzel", fd);
      clearInterval(id3);
      clearInterval(id4);
      clearInterval(id5);
      clearInterval(id6);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ep?.url, ep?.api_key, ready, folderKey]);

  // Stand der anderen Rechner für Ordner, die DIESER Rechner führt (Plugins, eigene Abos)
  useEffect(() => {
    if (!ep || !ready || !myID) return;
    let cancelled = false;
    const run = async () => {
      const next: Record<string, Record<DeviceID, Zelle>> = {};
      const jetzt = Date.now();
      const gesehen = new Set<string>();
      for (const f of folders) {
        const z: Record<DeviceID, Zelle> = {};
        for (const d of f.devices) {
          if (d.deviceID === myID) continue;
          const c = await getRemoteCompletion(ep, f.id, d.deviceID).catch(() => null);
          if (!c || c.remoteState === "notSharing") z[d.deviceID] = { zustand: "nicht" };
          else if (c.remoteState === "valid") {
            if (c.completion >= 100 && c.needItems === 0) {
              z[d.deviceID] = { zustand: "aktuell" };
            } else {
              // Kommt die Gegenstelle voran? Gleicher Rest über HAENGT_MS = hängt
              // (z. B. NAS voll: es nimmt nichts an, meldet aber weiter „lädt“).
              const k = `${f.id}|${d.deviceID}`;
              const sig = `${c.needItems}:${c.needBytes ?? ""}:${c.needDeletes}`;
              const alt = fortschrittRef.current[k];
              const seit = alt && alt.sig === sig ? alt.seit : jetzt;
              fortschrittRef.current[k] = { sig, seit };
              gesehen.add(k);
              z[d.deviceID] = {
                zustand: "laedt",
                prozent: Math.floor(c.completion),
                ...(jetzt - seit >= HAENGT_MS ? { haengt: seit } : {}),
                ...(c.needItems ? { offenDateien: c.needItems } : {}),
                ...(c.needBytes ? { offenBytes: c.needBytes } : {}),
              };
            }
          } else z[d.deviceID] = { zustand: "unbekannt", offline: true };
        }
        next[f.id] = z;
      }
      for (const k of Object.keys(fortschrittRef.current)) if (!gesehen.has(k)) delete fortschrittRef.current[k];
      if (!cancelled) setRemote(next);
    };
    void run();
    const id = setInterval(() => void run(), NOTIZ_MS);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ep?.url, ep?.api_key, ready, myID, folderKey]);

  // Eigene Abos melden + Notizen der anderen lesen (interner Kanal)
  const eigeneAbos: AboNotizEintrag[] = folders
    .filter((f) => isAboFolderId(f.id))
    .map((f) => ({
      folder_id: f.id,
      name: f.label || f.id,
      ...grob(zelleAusStatus(status[f.id] ?? null, f)),
      teil: (auswahlHier[f.id] ?? []).length > 0,
      ...(auswahlHier[f.id] ? { auswahl: auswahlHier[f.id]! } : {}),
    }));
  const erledigt = erledigtHier ?? ladeErledigt();
  const eigeneKey = JSON.stringify({ rolle, fs: frei?.fs ?? null, frei: frei ? Math.round(frei.frei / 1e9) : null, eigeneAbos, erledigt, myName });
  useEffect(() => {
    if (!ready || !myID || !intern) return;
    let cancelled = false;
    const run = async () => {
      if (eigeneKey !== lastNoteRef.current || Date.now() - lastNoteAtRef.current > HERZSCHLAG_MS) {
        const notiz: AboNotiz = {
          by: myID,
          at: Date.now(),
          rolle,
          frei_d: frei?.frei ?? null,
          d_fs: frei?.fs ?? null,
          total_d: frei?.total ?? null,
          abos: eigeneAbos,
          kann_wuensche: WUNSCH_PROTOKOLL,
          ...(myName ? { name: myName } : {}),
          wuensche_erledigt: erledigt,
        };
        await invoke("device_note_write", {
          folderPath: intern.path,
          kind: KIND,
          deviceId: myID,
          content: JSON.stringify(notiz),
        })
          .then(() => {
            lastNoteRef.current = eigeneKey;
            lastNoteAtRef.current = Date.now();
          })
          .catch((e) => console.warn("[abos] Notiz schreiben", e));
      }
      const raws = await invoke<string[]>("device_notes_read_all", { folderPath: intern.path, kind: KIND }).catch(
        () => [] as string[],
      );
      const m: Record<DeviceID, AboNotiz> = {};
      for (const r of raws) {
        try {
          const n = JSON.parse(r) as AboNotiz;
          if (n?.by) m[n.by] = n;
        } catch {
          /* kaputte Notiz eines anderen Geräts überspringen */
        }
      }
      if (!cancelled) setNotizen(m);
    };
    void run();
    const id = setInterval(() => void run(), NOTIZ_MS);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, myID, intern?.path, eigeneKey]);

  // ── Modell zusammensetzen ──
  const spalten: Spalte[] = [];
  if (myID) {
    spalten.push({ id: myID, name: myName || "Dieser Rechner", ich: true, online: true, rolle, freiD: frei?.frei ?? null, totalD: frei?.total ?? null, dFs: frei?.fs ?? null, kannWuensche: true });
  }
  // Name: der hier eingetragene — ausser er ist leer, doppelt vergeben oder
  // gleich dem eigenen (render, 08.11.2026: x5950 hiess dort „render“); dann
  // der Name, den der Rechner selbst meldet.
  const eingetragen = (config?.devices ?? []).map((d) => d.name?.trim().toLowerCase() ?? "");
  const eigenerName = (myName || "").trim().toLowerCase();
  for (const d of config?.devices ?? []) {
    if (d.deviceID === myID || ohneSyncomat.has(d.deviceID)) continue;
    const n = notizen[d.deviceID];
    const hier = d.name?.trim() ?? "";
    // Auch die Kurz-ID als Name zählt als fraglich (Koppeln ohne Namen trug
    // „4CZONVS“ ein — x3950, 26.11.2026).
    const fraglich =
      !hier ||
      hier.toLowerCase() === eigenerName ||
      hier.toUpperCase() === d.deviceID.slice(0, 7) ||
      eingetragen.filter((x) => x === hier.toLowerCase()).length > 1;
    // Gemeldeter Name: aus der Abos-Notiz, sonst aus der Versionsnotiz (ein
    // frisch eingeschalteter Rechner hat oft erst die; x7950 erschien sonst
    // als „H6V6IPX“, 12.11.2026).
    const gemeldet = (n?.name || gemeldeteNamen[d.deviceID] || "").trim().replace(/\.local$/i, "");
    spalten.push({
      id: d.deviceID,
      name: (fraglich && gemeldet ? gemeldet.toLowerCase() : hier) || gemeldet || d.deviceID.slice(0, 7),
      ich: false,
      // Direkt verbunden — oder über das NAS erreichbar (frische Notiz im Kanal).
      online: !!connections[d.deviceID]?.connected || (!!n && Date.now() - n.at < NOTIZ_ALT_MS),
      ueberNas: !connections[d.deviceID]?.connected && !!n && Date.now() - n.at < NOTIZ_ALT_MS,
      rolle: n?.rolle ?? null,
      freiD: n?.frei_d ?? null,
      totalD: n?.total_d ?? null,
      dFs: n?.d_fs ?? null,
      kannWuensche: (n?.kann_wuensche ?? 0) >= WUNSCH_PROTOKOLL,
      zuletzt: connections[d.deviceID]?.connected ? null : (zuletzt[d.deviceID] ?? (n ? n.at : null)),
    });
  }

  const angebote = nasProjekte(pending, folders);
  const projekte = new Map<string, Zeile>();
  const neueZeile = (folderId: string, name: string, art: Zeile["art"]): Zeile => {
    const pid = art === "projekt" ? projektIdAusFolderId(folderId) : null;
    return { folderId, name, art, farbe: pid ? projektFarbe(pid) : null, hier: null, angebot: null, zellen: {}, stoerung: false, bytes: null, offenBytes: null, zuletztGeaendert: null };
  };
  for (const f of folders.filter((x) => isAboFolderId(x.id))) {
    const z = neueZeile(f.id, f.label || f.id, "projekt");
    z.hier = f;
    z.bytes = status[f.id]?.localBytes ?? null;
    z.offenBytes = status[f.id]?.needBytes ?? null;
    z.zuletztGeaendert = geaendert[f.id] ?? null;
    projekte.set(f.id, z);
  }
  for (const a of angebote) {
    const z = projekte.get(a.folderId) ?? neueZeile(a.folderId, a.name, "projekt");
    z.angebot = a;
    projekte.set(a.folderId, z);
  }
  for (const n of Object.values(notizen)) {
    for (const a of n.abos ?? []) {
      // Alte Notizen (Rechner lange aus, ältere Version) können noch den
      // Hilfsordner „syncomat-inhalt“ führen — nie als Projekt zeigen.
      if (a.name === INHALT_LABEL) continue;
      if (!projekte.has(a.folder_id)) projekte.set(a.folder_id, neueZeile(a.folder_id, a.name, "projekt"));
    }
  }

  for (const z of projekte.values()) {
    for (const sp of spalten) {
      if (sp.ich) {
        // Verwaist: Ein NAS-Hub, den wir kennen, führt das Projekt nicht mehr —
        // er ist nicht mehr im Ordner oder meldet ausdrücklich „notSharing“.
        // Nur mit klarem Signal (Hub bekannt, Stand geladen), sonst nie.
        const hubs = [...ohneSyncomat];
        const verwaist =
          !!z.hier &&
          hubs.length > 0 &&
          (!z.hier.devices.some((d) => ohneSyncomat.has(d.deviceID)) ||
            (!!remote[z.folderId] &&
              z.hier.devices
                .filter((d) => ohneSyncomat.has(d.deviceID))
                .every((d) => remote[z.folderId]![d.deviceID]?.zustand === "nicht")));
        if (verwaist) {
          z.zellen[sp.id] = {
            zustand: "angehalten",
            grund: VERWAIST_TEXT,
            verwaist: true,
            ...(konflikte[z.folderId] ? { konflikte: konflikte[z.folderId] } : {}),
          };
          continue;
        }
        // Hängt das NAS bei diesem Ordner? (nimmt den Stand von hier nicht an)
        const nasZelle = z.hier
          ? z.hier.devices
              .filter((d) => ohneSyncomat.has(d.deviceID))
              .map((d) => remote[z.folderId]?.[d.deviceID])
              .find((c) => c?.haengt)
          : undefined;
        z.zellen[sp.id] = z.hier
          ? {
              ...zelleAusStatus(status[z.folderId] ?? null, z.hier),
              teil: (auswahlHier[z.folderId] ?? []).length > 0,
              ...(auswahlHier[z.folderId] ? { auswahl: auswahlHier[z.folderId]! } : {}),
              ...(ungesichert[z.folderId] ? { ungesichert: ungesichert[z.folderId] } : {}),
              ...(konflikte[z.folderId] ? { konflikte: konflikte[z.folderId] } : {}),
              ...(nasZelle
                ? { nasHaengt: { seit: nasZelle.haengt!, dateien: nasZelle.offenDateien ?? 0, bytes: nasZelle.offenBytes ?? 0 } }
                : {}),
            }
          : { zustand: "nicht" };
        continue;
      }
      const n = notizen[sp.id];
      const frisch = n && Date.now() - n.at < NOTIZ_ALT_MS;
      const eintrag = n?.abos?.find((a) => a.folder_id === z.folderId);
      let zelle: Zelle = eintrag
        ? { zustand: eintrag.zustand, prozent: eintrag.prozent, teil: eintrag.teil, grund: eintrag.grund, auswahl: eintrag.auswahl }
        : n
          ? { zustand: "nicht" }
          : { zustand: "unbekannt" };
      // Live-Stand aus Syncthing, wenn beide den Ordner führen
      const live = remote[z.folderId]?.[sp.id];
      if (live && live.zustand !== "nicht" && live.zustand !== "unbekannt") zelle = { ...zelle, ...live };
      if (!sp.online) zelle = { ...zelle, offline: true };
      else if (!frisch && !eintrag && !live) zelle = { zustand: "unbekannt" };
      z.zellen[sp.id] = zelle;
    }
    z.stoerung = Object.values(z.zellen).some(zelleStoerung);
  }

  const plugins: Zeile[] = folders
    .filter((f) => !isAboFolderId(f.id))
    .map((f) => {
      const z = neueZeile(f.id, f.label || f.id, "plugin");
      z.hier = f;
      z.bytes = status[f.id]?.localBytes ?? null;
      z.offenBytes = status[f.id]?.needBytes ?? null;
      z.zuletztGeaendert = geaendert[f.id] ?? null;
      for (const sp of spalten) {
        if (sp.ich) {
          const zz = zelleAusStatus(status[f.id] ?? null, f);
          z.zellen[sp.id] = konflikte[f.id] ? { ...zz, konflikte: konflikte[f.id] } : zz;
        }
        else {
          const r = remote[f.id]?.[sp.id] ?? { zustand: "nicht" as const };
          z.zellen[sp.id] = sp.online ? r : { ...r, offline: true };
        }
      }
      z.stoerung = Object.values(z.zellen).some(zelleStoerung);
      return z;
    });

  const sortiert = [...projekte.values()].sort(
    (a, b) => Number(b.stoerung) - Number(a.stoerung) || a.name.localeCompare(b.name, "de"),
  );
  const hier = sortiert.filter((z) => z.hier).length;

  const erledigtVon: Record<DeviceID, WunschErgebnis[]> = {};
  for (const n of Object.values(notizen)) if (n.wuensche_erledigt) erledigtVon[n.by] = n.wuensche_erledigt;

  // NAS hängt → einmal laut melden (nicht nur ein Zeichen in der Übersicht).
  const nasHaengtBei = sortiert.filter((z) => myID && z.zellen[myID]?.nasHaengt);
  const nasHaengtKey = nasHaengtBei.map((z) => z.folderId).join(",");
  useEffect(() => {
    const jetztHaengend = new Set(nasHaengtBei.map((z) => z.folderId));
    for (const z of nasHaengtBei) {
      if (nasGemeldetRef.current.has(z.folderId)) continue;
      nasGemeldetRef.current.add(z.folderId);
      const h = z.zellen[myID!]!.nasHaengt!;
      void notify(
        `NAS übernimmt „${z.name}“ nicht`,
        `${h.dateien} Datei(en) von hier kommen seit ${Math.round((Date.now() - h.seit) / 60_000)} min nicht an — die anderen Rechner bekommen sie nicht. NAS prüfen (Platz/Quota).`,
      );
    }
    for (const id of [...nasGemeldetRef.current]) if (!jetztHaengend.has(id)) nasGemeldetRef.current.delete(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nasHaengtKey]);

  // ── Direkter Abgleich zwischen Rechnern mit demselben Abo ──
  //
  // Marlon 17.12.2026: Seit der Datenzentrale lief ein Projekt nur noch
  // Rechner ↔ NAS. Hing das NAS (Quota voll), kam nichts mehr an. Jetzt teilt
  // jeder Rechner seine Abo-Ordner ZUSÄTZLICH direkt mit den gekoppelten
  // Rechnern, die laut ihrer frischen Notiz dasselbe Projekt abonniert haben.
  // Das NAS bleibt eingetragen. Entfernt wird ein Rechner nur, wenn seine
  // frische Notiz das Abo nicht mehr führt — nie das NAS, nie auf Verdacht.
  const meshPlan: { id: string; plus: DeviceID[]; minus: DeviceID[] }[] = [];
  if (myID) {
    const gekoppelt = new Set((config?.devices ?? []).map((d) => d.deviceID));
    for (const f of folders.filter((x) => isAboFolderId(x.id) && !x.paused)) {
      const drin = new Set(f.devices.map((d) => d.deviceID));
      const plus: DeviceID[] = [];
      const minus: DeviceID[] = [];
      for (const n of Object.values(notizen)) {
        if (n.by === myID || ohneSyncomat.has(n.by) || !gekoppelt.has(n.by)) continue;
        if (Date.now() - n.at >= NOTIZ_ALT_MS) continue;
        const hat = (n.abos ?? []).some((a) => a.folder_id === f.id);
        if (hat && !drin.has(n.by)) plus.push(n.by);
        // Leere Liste = Rechner startet gerade (Konfiguration noch nicht da) —
        // daraus nie ein Entfernen ableiten.
        if (!hat && drin.has(n.by) && (n.abos ?? []).length > 0) minus.push(n.by);
      }
      if (plus.length || minus.length) meshPlan.push({ id: f.id, plus: plus.sort(), minus: minus.sort() });
    }
  }
  const meshKey = JSON.stringify(meshPlan);
  useEffect(() => {
    if (!ep || !ready || !myID || meshPlan.length === 0) return;
    let cancelled = false;
    (async () => {
      for (const p of meshPlan) {
        if (cancelled) return;
        try {
          // Frisch lesen — nie einen veralteten Ordner zurückschreiben.
          const fresh = (await getConfig(ep)).folders.find((x) => x.id === p.id);
          if (!fresh) continue;
          const weg = new Set(p.minus.filter((id) => !ohneSyncomat.has(id) && id !== myID));
          const devices = fresh.devices.filter((d) => !weg.has(d.deviceID));
          for (const id of p.plus) if (!devices.some((d) => d.deviceID === id)) devices.push({ deviceID: id });
          if (devices.length === fresh.devices.length && devices.every((d, i) => d.deviceID === fresh.devices[i]?.deviceID)) continue;
          await putFolder(ep, { ...fresh, devices });
          console.info(`[mesh] ${p.id}: +${p.plus.map((x) => x.slice(0, 7)).join(",")} -${[...weg].map((x) => x.slice(0, 7)).join(",")}`);
        } catch (e) {
          console.warn(`[mesh] ${p.id}`, e);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ep?.url, ep?.api_key, ready, myID, meshKey]);

  return {
    erledigtVon,
    spalten,
    projekte: sortiert,
    plugins,
    lage: {
      freiD: frei?.frei ?? null,
      abosHier: hier,
      stoerungen: [...sortiert, ...plugins].filter((z) => z.stoerung).length,
      ungesichert: Object.values(ungesichert).reduce((a, u) => a + u.anzahl, 0),
    },
  };
}
