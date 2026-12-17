import { folderError, getFolderStatus, getRemoteCompletion, scanFolder, type DeviceID, type Endpoint, type Folder } from "./syncthing";
import type { Spalte, Zeile } from "./uebersicht";

// ── „Jetzt abgleichen und prüfen“ ────────────────────────────────
//
// Marlon 17.12.2026: „Ich brauche einen Button, wo ich das Synchronisieren
// auslösen kann und mir sicher bin, dass die Projekte synchronisiert sind.“
// Anlass: Scrubs.umap kam nicht vom x3950 auf den i9, weil das NAS (Quota
// voll) nichts mehr annahm. Der i9 hielt sich für „aktuell“, denn er kannte
// den neuen Stand gar nicht.
//
// Darum prüft der Knopf nicht nur „habe ich alles?“, sondern pro Ordner:
//   1. hier: alles geladen, kein Fehler (nach einem frischen Scan);
//   2. jede direkt verbundene Gegenstelle (NAS und Rechner mit demselben Abo)
//      hat ALLES von hier — live aus Syncthing, nicht aus einer Notiz;
//   3. Rechner, die nur über das NAS laufen: deren eigene Meldung.
// Grün heisst nur grün, wenn 1 und 2 für alle verbundenen Gegenstellen stimmen.

export type PruefArt = "ok" | "laedt" | "fehler" | "aus";
export type PruefPunkt = { folderId: string; ordner: string; wer: string; art: PruefArt; text: string };
export type PruefErgebnis = {
  zeit: number;
  fertig: boolean;
  punkte: PruefPunkt[];
  /** Anzahl geprüfter Ordner */
  ordner: number;
};

const groesse = (n: number) =>
  n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n >= 1e6 ? `${Math.round(n / 1e6)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`;

/** Einmal den Stand aller Ordner bewerten. */
export async function standPruefen(
  ep: Endpoint,
  folders: Folder[],
  myID: DeviceID,
  hubs: Set<DeviceID>,
  spalten: Spalte[],
  zeilen: Zeile[],
): Promise<PruefPunkt[]> {
  const name = (id: DeviceID) => (hubs.has(id) ? "NAS" : (spalten.find((s) => s.id === id)?.name ?? id.slice(0, 7)));
  const punkte: PruefPunkt[] = [];
  for (const f of folders) {
    const ordner = f.label || f.id;
    const p = (wer: string, art: PruefArt, text: string) => punkte.push({ folderId: f.id, ordner, wer, art, text });
    if (f.paused) {
      p("hier", "fehler", "angehalten");
      continue;
    }
    const s = await getFolderStatus(ep, f.id).catch(() => null);
    const err = folderError(s);
    if (!s) p("hier", "fehler", "Stand nicht lesbar");
    else if (err) p("hier", "fehler", err);
    else if (s.needBytes > 0 || s.state === "syncing" || s.state === "scanning" || s.state.startsWith("scan"))
      p("hier", "laedt", s.needBytes > 0 ? `lädt hier noch ${groesse(s.needBytes)}` : "prüft noch");
    else if (s.errors > 0) p("hier", "fehler", `${s.errors} Datei(en) lassen sich hier nicht abgleichen`);
    else p("hier", "ok", "vollständig");

    const direkt = new Set<DeviceID>();
    for (const d of f.devices) {
      if (d.deviceID === myID) continue;
      direkt.add(d.deviceID);
      const istNas = hubs.has(d.deviceID);
      const c = await getRemoteCompletion(ep, f.id, d.deviceID).catch(() => null);
      if (!c || c.remoteState === "notSharing") {
        // Rechner, der das Abo (noch) nicht beidseitig eingetragen hat — siehe unten.
        if (istNas) p("NAS", "fehler", "NAS führt diesen Ordner nicht");
        else direkt.delete(d.deviceID);
        continue;
      }
      if (c.remoteState !== "valid") {
        if (istNas) p("NAS", "fehler", "NAS nicht verbunden — Änderungen von hier kommen nirgends an");
        else p(name(d.deviceID), "aus", "aus — nicht geprüft");
        continue;
      }
      if (c.completion >= 100 && c.needItems === 0 && c.needDeletes === 0) {
        p(name(d.deviceID), "ok", "hat alles von hier");
        continue;
      }
      const z = zeilen.find((x) => x.folderId === f.id);
      const haengt = istNas ? z?.zellen[myID]?.nasHaengt : z?.zellen[d.deviceID]?.haengt;
      const rest = `${c.needItems + c.needDeletes} Datei(en)${c.needBytes ? `, ${groesse(c.needBytes)}` : ""}`;
      if (haengt)
        p(
          name(d.deviceID),
          "fehler",
          istNas
            ? `übernimmt nichts mehr — ${rest} von hier hängen (NAS voll?)`
            : `kommt nicht voran — ${rest} fehlen`,
        );
      else p(name(d.deviceID), "laedt", `fehlen noch ${rest}`);
    }

    // Rechner mit demselben Abo, die (noch) nicht direkt verbunden sind:
    // ihr eigener Bericht über den internen Kanal.
    const z = zeilen.find((x) => x.folderId === f.id);
    if (z && z.art === "projekt") {
      for (const sp of spalten) {
        if (sp.ich || direkt.has(sp.id)) continue;
        const c = z.zellen[sp.id];
        if (!c || c.zustand === "nicht" || c.zustand === "unbekannt") continue;
        if (c.offline) p(sp.name, "aus", "aus — nicht geprüft");
        else if (c.zustand === "aktuell") p(sp.name, "ok", "meldet aktuell (nur über das NAS geprüft)");
        else if (c.zustand === "laedt") p(sp.name, "laedt", `lädt noch (${c.prozent ?? 0} %)`);
        else p(sp.name, "fehler", c.grund ? `angehalten — ${c.grund}` : "angehalten");
      }
    }
  }
  return punkte;
}

/** Alle Ordner neu scannen, dann prüfen, bis nichts mehr lädt (höchstens
 * `maxMs`). `zwischen` bekommt jeden Zwischenstand. */
export async function abgleichenUndPruefen(
  ep: Endpoint,
  folders: Folder[],
  myID: DeviceID,
  hubs: Set<DeviceID>,
  holeModell: () => { spalten: Spalte[]; zeilen: Zeile[] },
  zwischen: (e: PruefErgebnis) => void,
  maxMs = 3 * 60_000,
): Promise<PruefErgebnis> {
  const start = Date.now();
  zwischen({ zeit: start, fertig: false, punkte: [], ordner: folders.length });
  // Scan blockiert in Syncthing, bis der Ordner durch ist.
  for (const f of folders) await scanFolder(ep, f.id).catch((e) => console.warn(`[pruefen] scan ${f.id}`, e));
  // Den anderen kurz Zeit geben, den neuen Index zu holen.
  await new Promise((r) => setTimeout(r, 4000));
  let letzt: PruefErgebnis;
  for (;;) {
    const m = holeModell();
    const punkte = await standPruefen(ep, folders, myID, hubs, m.spalten, m.zeilen);
    const laeuft = punkte.some((p) => p.art === "laedt");
    const fertig = !laeuft || Date.now() - start >= maxMs;
    letzt = { zeit: Date.now(), fertig, punkte, ordner: folders.length };
    zwischen(letzt);
    if (fertig) return letzt;
    await new Promise((r) => setTimeout(r, 3000));
  }
}

export function zusammenfassung(e: PruefErgebnis): { art: PruefArt; satz: string } {
  const n = (a: PruefArt) => new Set(e.punkte.filter((p) => p.art === a).map((p) => p.folderId)).size;
  if (n("fehler") > 0) return { art: "fehler", satz: `Nicht synchron — ${n("fehler")} Ordner mit Problem.` };
  if (n("laedt") > 0) return { art: "laedt", satz: `${n("laedt")} Ordner noch nicht überall angekommen.` };
  if (n("aus") > 0)
    return { art: "aus", satz: `Alle verbundenen Rechner synchron — ${n("aus")} Ordner auf ausgeschalteten Rechnern nicht geprüft.` };
  return { art: "ok", satz: `Alles synchron — ${e.ordner} Ordner geprüft.` };
}
