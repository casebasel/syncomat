import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronRight, KeyRound, Loader2, Plus, RefreshCw, Search } from "lucide-react";
import { istGesperrt } from "../../lib/nasProjekte";
import { zeilenStand, type Spalte, type Zeile, type Zelle } from "../../lib/uebersicht";
import type { Wunsch } from "../../lib/wuensche";
import { ZellSymbol, zellText } from "./ZellSymbol";

type Filter = "alle" | "hier" | "stoerung" | "plugins";

/** Grösse in passender Einheit — nie „0 GB“ für ein paar hundert MB (Marlon 08.11.2026). */
const gb = (n: number | null) =>
  n == null
    ? "—"
    : n >= 1e12
      ? `${(n / 1e12).toFixed(1)} TB`
      : n >= 1e10
        ? `${Math.round(n / 1e9)} GB`
        : n >= 1e9
          ? `${(n / 1e9).toFixed(1)} GB`
          : n >= 1e6
            ? `${Math.round(n / 1e6)} MB`
            : n > 0
              ? `${Math.max(1, Math.round(n / 1e3))} KB`
              : "0 KB";
/** „14:32“ heute, sonst „7.11. 14:32“. */
function uhr(t: number): string {
  const d = new Date(t);
  const hm = d.toLocaleTimeString("de-CH", { hour: "2-digit", minute: "2-digit" });
  return d.toDateString() === new Date().toDateString() ? hm : `${d.getDate()}.${d.getMonth() + 1}. ${hm}`;
}

/** Stand über alle Rechner: Häkchen + „alle“ bzw. „2/3“ (Marlon 08.11.2026:
 * „dass ich weiss, dass alle auf dem neuesten Stand sind“). Ok ohne Farbe. */
function StandMarke({ z }: { z: Zeile }) {
  const st = zeilenStand(z);
  if (st.art === "keiner") return null;
  const zeit = z.zuletztGeaendert ? ` · zuletzt geändert ${uhr(z.zuletztGeaendert)}` : "";
  const abos = Object.values(z.zellen).filter((c) => c.zustand !== "nicht" && c.zustand !== "unbekannt");
  const laden = abos.filter((c) => c.zustand === "laedt");
  // Zusammenfassung mit denselben Zeichen: grün = alle bestätigt aktuell,
  // Kuchen = es lädt noch (kleinster Fortschritt), grau = einer ist aus.
  const sammel: Zelle =
    st.art === "alle"
      ? { zustand: "aktuell" }
      : laden.length > 0
        ? { zustand: "laedt", prozent: Math.min(...laden.map((c) => c.prozent ?? 0)) }
        : { zustand: "aktuell", offline: true };
  const text =
    st.art === "alle"
      ? `Alle ${st.anzahl} Rechner mit Abo sind bestätigt aktuell${zeit}`
      : `${st.aktuell} von ${st.anzahl} bestätigt aktuell${st.laedt ? ` · ${st.laedt} lädt` : ""}${st.aus ? ` · ${st.aus} aus` : ""}${zeit}`;
  return (
    <span className="shrink-0 inline-flex" title={text} aria-label={text}>
      <ZellSymbol z={sammel} size={12} />
    </span>
  );
}

/** Kurzwort für die Störung einer Zeile (wichtigstes zuerst). */
function stoerungText(z: Zeile): string {
  const zellen = Object.values(z.zellen);
  if (zellen.some((c) => c.verwaist)) return "nur noch hier";
  if (zellen.some((c) => c.nasHaengt)) return "NAS hängt";
  if (zellen.some((c) => /insufficient space.*database/i.test(c.grund ?? ""))) return "C: voll";
  if (zellen.some((c) => c.zustand === "angehalten")) return "angehalten";
  const k = zellen.reduce((a, c) => a + (c.konflikte ?? 0), 0);
  if (k > 0) return k === 1 ? "1 Konflikt" : `${k} Konflikte`;
  if (zellen.some((c) => c.haengt)) return "kommt nicht voran";
  return "Dateifehler";
}
/** „vor 5 min“, „vor 3 Std“, „vor 2 Tagen“ */
function seit(t: number): string {
  const m = Math.max(0, Math.round((Date.now() - t) / 60_000));
  if (m < 60) return `vor ${m} min`;
  const h = Math.round(m / 60);
  if (h < 48) return `vor ${h} Std`;
  return `vor ${Math.round(h / 24)} Tagen`;
}
const rolleKurz = (r: Spalte["rolle"]) => (r === "render" ? "Render" : r ? "Arbeitsplatz" : null);

/** Hauptansicht: Projekte × Rechner. Zeilen = Projekte auf dem NAS (und die
 * Plugins), Spalten = Rechner, „Dieser Rechner“ zuerst. */
/** Diesem Rechner nicht angeboten: das NAS (der Wächter) bietet das Projekt
 * hier gerade nicht an — abonnieren geht erst, wenn es wieder angeboten wird. */
const NICHT_ANGEBOTEN = "nicht angeboten — hier gerade nicht abonnierbar";

export function Uebersicht({
  spalten,
  projekte,
  plugins,
  lage,
  gewaehlt,
  gewaehltRechner,
  onZeile,
  onZelle,
  offeneWuensche,
  ausgeblendet,
  onAbonnieren,
  onRechner,
  onRechnerKoppeln,
  onCodeEinloesen,
  onNeuPruefen,
  pruefe,
}: {
  spalten: Spalte[];
  projekte: Zeile[];
  plugins: Zeile[];
  lage: { freiD: number | null; abosHier: number; stoerungen: number; ungesichert?: number };
  gewaehlt: string | null;
  /** gewählter Rechner im gewählten Projekt (Schnittpunkt) */
  gewaehltRechner: string | null;
  onZeile: (z: Zeile) => void;
  /** Klick auf einen Schnittpunkt Projekt × Rechner → Auswahlfeld */
  onZelle: (z: Zeile, s: Spalte) => void;
  /** Von hier gesendete, noch offene Wünsche (Markierung in der Zelle) */
  offeneWuensche: Wunsch[];
  /** in der Übersicht ausgeblendete Projekte (fertig) */
  ausgeblendet: Set<string>;
  onAbonnieren: (z: Zeile) => void;
  onRechner: (id: string) => void;
  onRechnerKoppeln: () => void;
  onCodeEinloesen: () => void;
  onNeuPruefen: () => void;
  pruefe: boolean;
}) {
  const [filter, setFilter] = useState<Filter>("alle");
  const [suche, setSuche] = useState("");
  const [zeigeAusgeblendete, setZeigeAusgeblendete] = useState(false);
  const [pluginsOffen, setPluginsOffenRoh] = useState(() => {
    try {
      return localStorage.getItem("syncomat.uebersicht.pluginsZu") !== "1";
    } catch {
      return true;
    }
  });
  const setPluginsOffen = (f: (o: boolean) => boolean) =>
    setPluginsOffenRoh((o) => {
      const n = f(o);
      try {
        localStorage.setItem("syncomat.uebersicht.pluginsZu", n ? "0" : "1");
      } catch {
        /* nur Bequemlichkeit */
      }
      return n;
    });
  const sucheRef = useRef<HTMLInputElement>(null);
  const tabelleRef = useRef<HTMLTableElement>(null);
  // ── Masse nach Fensterbreite (Marlon 26.11.2026, x3950 ~2000 px) ──
  // Rechner-Spalten wachsen mit dem Fenster (90–170 px), die Projekt-Spalte
  // nimmt den Rest (280–520 px), damit Namen ganz lesbar sind. Ab 1600 px
  // Tafelbreite wird die Tafel eine Stufe grösser (ganze Pixel, nie zoom).
  // Schmal bleibt es dicht, mit waagrechtem Scrollen statt Quetschen.
  const tafelRef = useRef<HTMLDivElement>(null);
  const [tafelBreite, setTafelBreite] = useState(0);
  useEffect(() => {
    const el = tafelRef.current;
    if (!el) return;
    const ro = new ResizeObserver((e) => setTafelBreite(Math.floor(e[0]!.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const gross = tafelBreite >= 1600;
  const masse = useMemo(() => {
    const n = Math.max(1, spalten.length);
    const W = tafelBreite || 0;
    const projMin = gross ? 320 : 280;
    const projMax = gross ? 560 : 520;
    const projStart = Math.min(projMax, Math.max(projMin, Math.round(W * 0.28)));
    const spalte = Math.max(gross ? 104 : 90, Math.min(gross ? 180 : 160, Math.floor((W - projStart) / n)));
    const projekt = Math.max(projMin, Math.min(projMax, W - n * spalte));
    return { projekt, spalte };
  }, [tafelBreite, spalten.length, gross]);
  const zeilenH = gross ? "h-10" : "h-9";
  const symbol = gross ? 16 : 14;
  const ich = spalten.find((s) => s.ich);

  // „/“ fokussiert die Suche
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (e.key === "/" && t?.tagName !== "INPUT" && t?.tagName !== "TEXTAREA") {
        e.preventDefault();
        sucheRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const passt = (z: Zeile) => {
    if (suche && !z.name.toLowerCase().includes(suche.toLowerCase())) return false;
    // Ausgeblendete nur zeigen, wenn gewünscht, gesucht oder gestört.
    if (ausgeblendet.has(z.folderId) && !zeigeAusgeblendete && !suche && !z.stoerung) return false;
    if (filter === "hier") return !!z.hier;
    if (filter === "stoerung") return z.stoerung;
    if (filter === "plugins") return z.art === "plugin";
    return true;
  };
  const sichtbar = useMemo(() => projekte.filter(passt), [projekte, filter, suche, ausgeblendet, zeigeAusgeblendete]); // eslint-disable-line react-hooks/exhaustive-deps
  const anzahlAusgeblendet = projekte.filter((z) => ausgeblendet.has(z.folderId)).length;
  const pluginsSichtbar = useMemo(() => plugins.filter(passt), [plugins, filter, suche]); // eslint-disable-line react-hooks/exhaustive-deps

  // Pfeiltasten zwischen den Zellen (data-r / data-c)
  const onTabelleKey = (e: React.KeyboardEvent) => {
    const el = e.target as HTMLElement;
    const r = Number(el.dataset.r);
    const c = Number(el.dataset.c);
    if (Number.isNaN(r) || Number.isNaN(c)) return;
    const d = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] }[e.key];
    if (!d) return;
    e.preventDefault();
    const next = tabelleRef.current?.querySelector<HTMLElement>(`[data-r="${r + d[0]}"][data-c="${c + d[1]}"]`);
    next?.focus();
  };

  // Signatur: Zellen, deren Zustand seit dem letzten Bild wechselte, heben
  // sich kurz ab (nicht beim ersten Laden).
  const prevRef = useRef<Map<string, string>>(new Map());
  const naechste = new Map<string, string>();
  useEffect(() => {
    prevRef.current = naechste;
  });

  let rowIndex = 0;
  const zeileRender = (z: Zeile) => {
    const r = rowIndex++;
    const istGewaehlt = gewaehlt === z.folderId;
    return (
      <tr
        key={z.folderId}
        className={`group border-b border-[var(--sm-linie-fein)] ${istGewaehlt ? "bg-[var(--sm-blau-flaeche)]" : "hover:bg-[var(--sm-flaeche)]"}`}
      >
        <th scope="row" className="sticky left-0 z-10 p-0 text-left font-normal bg-inherit">
          <button
            data-r={r}
            data-c={0}
            tabIndex={r === 0 ? 0 : -1}
            onClick={() => onZeile(z)}
            className={`w-full ${zeilenH} flex items-center gap-2.5 pl-0 pr-3 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--sm-blau)] ${istGewaehlt ? "bg-[var(--sm-blau-flaeche)]" : "bg-[var(--sm-grund)] group-hover:bg-[var(--sm-flaeche)]"}`}
          >
            <span
              aria-hidden
              className="self-stretch w-[3px] shrink-0"
              style={{ background: z.farbe ?? "transparent" }}
            />
            <span className={`min-w-0 truncate ${gross ? "text-[15px]" : "text-[14px]"} font-semibold ${ausgeblendet.has(z.folderId) ? "text-[var(--sm-text2)]" : "text-[var(--sm-text)]"}`} dir="auto">
              {z.name}
            </span>
            {z.stoerung && (
              <span className="shrink-0 inline-flex items-center gap-1 text-[12px] font-semibold text-[var(--sm-text)]">
                <span aria-hidden className="size-1.5 rounded-full bg-[var(--sm-ocker)]" />
                {stoerungText(z)}
              </span>
            )}
            <span className="ml-auto" />
            {!z.stoerung && <StandMarke z={z} />}
            {z.bytes != null && <span className="shrink-0 sm-zahl font-mono text-[12px] text-[var(--sm-text2)]">{gb(z.bytes)}</span>}
          </button>
        </th>
        {spalten.map((s, i) => {
          const zelle = z.zellen[s.id] ?? { zustand: "unbekannt" as const };
          const abonnierbar = s.ich && z.art === "projekt" && !z.hier && !!z.angebot;
          // Nicht abonniert UND nicht angeboten (nur für diesen Rechner bekannt):
          // anders zeigen als „angeboten, hier nicht abonniert“ (Schritt 3, 16.11.2026).
          const nichtAngeboten = s.ich && z.art === "projekt" && !z.hier && !z.angebot && zelle.zustand === "nicht";
          const text = nichtAngeboten ? NICHT_ANGEBOTEN : zellText(zelle);
          const k = `${z.folderId}|${s.id}`;
          const sig = `${zelle.zustand}:${zelle.teil ? 1 : 0}:${zelle.offline ? 1 : 0}`;
          const vorher = prevRef.current.get(k);
          naechste.set(k, sig);
          const gewechselt = vorher !== undefined && vorher !== sig;
          const istZelle = istGewaehlt && gewaehltRechner === s.id;
          const wunsch = z.art === "projekt" ? offeneWuensche.find((w) => w.ziel === s.id && w.folder_id === z.folderId) : undefined;
          // Läuft hier gerade etwas für dieses Projekt (Abonnieren, Auswahl ändern)?
          const arbeitet = s.ich && z.art === "projekt" && istGesperrt(z.folderId);
          return (
            <td key={`${s.id}:${sig}`} className={`p-0 text-center border-l border-[var(--sm-linie-fein)] ${s.ich ? "bg-[var(--sm-ich)]/60" : ""} ${gewechselt ? "sm-wechsel" : ""}`}>
              <button
                data-r={r}
                data-c={i + 1}
                tabIndex={-1}
                title={
                  abonnierbar
                    ? `${z.name} · angeboten, hier nicht abonniert — Klick: abonnieren`
                    : `${z.name} · ${s.name}: ${text}${wunsch ? " · Änderung gesendet, wartet" : ""}${z.art === "projekt" ? " — Klick: Auswahl festlegen" : ""}`
                }
                aria-label={`${z.name}, ${s.ich ? "dieser Rechner" : s.name}: ${abonnierbar ? "angeboten, hier nicht abonniert, abonnieren" : text}${wunsch ? ", Änderung gesendet" : ""}`}
                aria-pressed={z.art === "projekt" ? istZelle : undefined}
                onClick={() => (abonnierbar ? onAbonnieren(z) : z.art === "projekt" ? onZelle(z, s) : onZeile(z))}
                className={`relative w-full ${zeilenH} inline-flex items-center justify-center gap-1 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--sm-blau)] ${istZelle ? "ring-2 ring-inset ring-[var(--sm-blau)]" : ""}`}
              >
                {wunsch && (
                  <span aria-hidden className="absolute top-1.5 right-2 size-1.5 rounded-full bg-[var(--sm-blau)]" />
                )}
                {(zelle.ungesichert || zelle.konflikte || zelle.dateifehler) && (
                  <span
                    aria-hidden
                    title={[
                      zelle.konflikte ? `${zelle.konflikte} ${zelle.konflikte === 1 ? "Konflikt" : "Konflikte"}` : "",
                      zelle.dateifehler ? `${zelle.dateifehler} Datei(en) mit Fehler` : "",
                      zelle.ungesichert ? `${zelle.ungesichert.anzahl} Datei(en) nicht gesichert` : "",
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                    className="absolute top-1 left-2 text-[12px] font-bold leading-none text-[var(--sm-ocker-text)]"
                  >
                    !
                  </span>
                )}
                {arbeitet ? (
                  <Loader2 className="size-4 animate-spin text-[var(--sm-blau)]" aria-label="arbeitet" />
                ) : abonnierbar ? (
                  <span className="inline-flex items-center gap-1 text-[12px] font-semibold text-[var(--sm-text2)] group-hover:text-[var(--sm-blau)] [button:focus-visible_&]:text-[var(--sm-blau)]">
                    <Plus className="size-4" strokeWidth={2.25} />
                    <span className="hidden group-hover:inline [button:focus-visible_&]:inline">Abonnieren</span>
                  </span>
                ) : (
                  <>
                    {nichtAngeboten ? (
                      <span aria-hidden className="text-[12px] text-[var(--sm-text2)]">–</span>
                    ) : (
                      <ZellSymbol z={zelle} leer={z.art === "projekt"} size={symbol} />
                    )}
                    {zelle.zustand === "laedt" && (
                      <span className="sm-zahl font-mono text-[12px] text-[var(--sm-blau)]">{zelle.prozent ?? 0}%</span>
                    )}
                  </>
                )}
              </button>
            </td>
          );
        })}
        <td aria-hidden />
      </tr>
    );
  };

  return (
    <section className="flex-1 min-w-0 flex flex-col overflow-hidden bg-[var(--sm-grund)] text-[var(--sm-text)]">
      {/* Kopfzeile: Titel + zwei Zahlen */}
      <header className="h-12 shrink-0 px-5 flex items-center justify-between bg-[var(--sm-kopf)] text-[var(--sm-kopf-text)]">
        <h1 className="text-[15px] font-bold">Übersicht</h1>
        <p className="sm-zahl text-[14px]">
          <span className="font-semibold">{gb(lage.freiD)}</span>
          <span className="text-[var(--sm-kopf-text2)]">{/Win/i.test(navigator.userAgent) ? " frei auf D: · " : " frei · "}</span>
          <span className="font-semibold">{lage.abosHier}</span>
          <span className="text-[var(--sm-kopf-text2)]"> {lage.abosHier === 1 ? "Abo" : "Abos"} hier</span>
          {lage.stoerungen > 0 && (
            <span className="ml-3 inline-flex items-center gap-1.5 font-semibold">
              <span aria-hidden className="size-1.5 rounded-full bg-[var(--sm-kopf-warn)]" />
              {lage.stoerungen} mit Störung
            </span>
          )}
          {(lage.ungesichert ?? 0) > 0 && (
            <span className="ml-3 font-semibold text-[var(--sm-kopf-warn)]" title="Dateien in Projekten mit Teil-Auswahl, die ausserhalb der Auswahl liegen — sie werden nicht abgeglichen und nicht gesichert.">
              {lage.ungesichert} nicht gesichert
            </span>
          )}
        </p>
      </header>

      {/* Suche, Filter, Legende */}
      <div className="min-h-11 shrink-0 px-5 py-2 flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-[var(--sm-linie)] whitespace-nowrap">
        <label className="relative flex items-center">
          <Search className="absolute left-2 size-3.5 text-[var(--sm-text2)]" aria-hidden />
          <input
            ref={sucheRef}
            value={suche}
            onChange={(e) => setSuche(e.target.value)}
            placeholder="Projekt suchen   /"
            aria-label="Projekt suchen"
            className="w-40 xl:w-56 h-7 pl-7 pr-2 text-[14px] rounded-md bg-[var(--sm-flaeche)] border border-[var(--sm-linie)] placeholder:text-[var(--sm-text2)] outline-none focus:border-[var(--sm-blau)] focus:ring-2 focus:ring-[var(--sm-blau)]/25"
          />
        </label>
        <div role="radiogroup" aria-label="Filter" className="shrink-0 flex h-7 rounded-md border border-[var(--sm-linie)] overflow-hidden text-[13px]">
          {(
            [
              ["alle", "Alle"],
              ["hier", "Auf diesem Rechner"],
              ["stoerung", "Mit Störung"],
              ["plugins", "Plugins"],
            ] as const
          ).map(([k, label]) => (
            <button
              key={k}
              role="radio"
              aria-checked={filter === k}
              onClick={() => setFilter(k)}
              className={`px-2.5 border-r last:border-r-0 border-[var(--sm-linie)] outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--sm-blau)] ${
                filter === k ? "bg-[var(--sm-text)] text-[var(--sm-grund)] font-semibold" : "hover:bg-[var(--sm-flaeche)]"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
        <button
          onClick={onNeuPruefen}
          disabled={pruefe}
          title="Alle Ordner auf diesem Rechner neu prüfen"
          className="h-7 px-2.5 rounded-md border border-[var(--sm-linie)] text-[13px] inline-flex items-center gap-1.5 hover:bg-[var(--sm-flaeche)] disabled:opacity-50 outline-none focus-visible:ring-2 focus-visible:ring-[var(--sm-blau)]"
        >
          <RefreshCw className={`size-4 ${pruefe ? "animate-spin" : ""}`} />
          Neu prüfen
        </button>
        {anzahlAusgeblendet > 0 && (
          <button
            onClick={() => setZeigeAusgeblendete((v) => !v)}
            aria-pressed={zeigeAusgeblendete}
            className="h-7 px-2 text-[13px] text-[var(--sm-text2)] hover:text-[var(--sm-text)] underline-offset-2 hover:underline outline-none focus-visible:ring-2 focus-visible:ring-[var(--sm-blau)] rounded"
          >
            {zeigeAusgeblendete ? "Ausgeblendete verbergen" : `${anzahlAusgeblendet} ausgeblendet`}
          </button>
        )}
        {/* Immer sichtbar — nicht hinter den Rechner-Spalten (bei vielen
            Rechnern lagen die Knöpfe rechts ausserhalb, Marlon 07.11.2026). */}
        <span className="ml-auto inline-flex items-center gap-1">
          <button
            onClick={onRechnerKoppeln}
            title="Einen neuen Rechner ins Netz holen: Code anzeigen"
            className="h-7 px-2.5 rounded-md border border-[var(--sm-linie)] text-[13px] font-semibold text-[var(--sm-blau)] inline-flex items-center gap-1 hover:bg-[var(--sm-flaeche)] outline-none focus-visible:ring-2 focus-visible:ring-[var(--sm-blau)]"
          >
            <Plus className="size-4" strokeWidth={2.25} />
            Rechner koppeln
          </button>
          <button
            onClick={onCodeEinloesen}
            title="Code eines anderen Rechners eingeben"
            className="h-7 px-2.5 rounded-md text-[13px] font-semibold text-[var(--sm-text2)] inline-flex items-center gap-1 hover:bg-[var(--sm-flaeche)] hover:text-[var(--sm-text)] outline-none focus-visible:ring-2 focus-visible:ring-[var(--sm-blau)]"
          >
            <KeyRound className="size-4" />
            Code einlösen
          </button>
        </span>
      </div>


      {/* Tafel */}
      <div ref={tafelRef} className="flex-1 overflow-auto">
        <table
          ref={tabelleRef}
          onKeyDown={onTabelleKey}
          className={`border-collapse table-fixed ${gross ? "text-[15px]" : "text-[14px]"}`}
          style={{ width: Math.max(tafelBreite, masse.projekt + spalten.length * masse.spalte) }}
        >
          <colgroup>
            <col style={{ width: masse.projekt }} />
            {spalten.map((s) => (
              <col key={s.id} style={{ width: masse.spalte }} />
            ))}
            <col />
          </colgroup>
          <thead className="sticky top-0 z-20 bg-[var(--sm-grund)]">
            <tr className="border-b border-[var(--sm-linie)]">
              <th scope="col" className="sticky left-0 z-30 bg-[var(--sm-grund)] h-[60px] pl-3 pr-3 text-left align-bottom pb-2">
                <span className="text-[12px] font-bold uppercase tracking-wide text-[var(--sm-text2)]">Projekt</span>
              </th>
              {spalten.map((s) => (
                <th key={s.id} scope="col" className={`${gross ? "h-[66px]" : "h-[60px]"} px-0.5 align-bottom pb-1 border-l border-[var(--sm-linie-fein)] ${s.ich ? "bg-[var(--sm-ich)]" : ""}`}>
                  <button
                    onClick={() => onRechner(s.id)}
                    title={s.ich ? "Dieser Rechner" : `${s.name} — ${s.online ? "online" : "offline"}`}
                    className="w-full flex flex-col items-center gap-0.5 rounded px-1 py-0.5 outline-none hover:bg-[var(--sm-flaeche)] focus-visible:ring-2 focus-visible:ring-[var(--sm-blau)]"
                  >
                    <span className="flex items-center gap-1 max-w-full">
                      <span
                        aria-hidden
                        className={`size-1.5 rounded-full shrink-0 ${s.online ? "bg-[var(--sm-text)]" : "border border-[var(--sm-text2)]"}`}
                      />
                      <span className={`truncate ${gross ? "text-[14px]" : "text-[13px]"} ${s.ich ? "font-bold" : "font-semibold"}`}>{s.name}</span>
                    </span>
                    <span className="text-[12px] text-[var(--sm-text2)] truncate max-w-full">
                      {s.ich ? (
                        <span className="font-semibold text-[var(--sm-blau)]">hier</span>
                      ) : !s.online ? (
                        <span title={s.zuletzt ? `zuletzt verbunden ${new Date(s.zuletzt).toLocaleString("de-CH")}` : "nie verbunden"}>
                          {s.zuletzt ? `aus · ${seit(s.zuletzt)}` : "aus"}
                        </span>
                      ) : (
                        (rolleKurz(s.rolle) ?? "—")
                      )}
                    </span>
                    <span className="sm-zahl font-mono text-[12px] text-[var(--sm-text2)] truncate max-w-full">
                      {s.dFs && !/^(ntfs|apfs|hfs\+?)$/i.test(s.dFs) ? (
                        <span
                          className={/^exfat$/i.test(s.dFs) ? "" : "font-semibold text-[var(--sm-ocker-text)]"}
                          title={/^exfat$/i.test(s.dFs) ? `exFAT (ohne Journal)${s.freiD != null ? ` · ${gb(s.freiD)} frei` : ""}` : `Laufwerk ist ${s.dFs} — Abos brauchen NTFS, APFS oder exFAT`}
                        >
                          {/^exfat$/i.test(s.dFs) && s.freiD != null ? `${gb(s.freiD)} · exFAT` : s.dFs}
                        </span>
                      ) : s.freiD != null ? (
                        `${gb(s.freiD)} frei`
                      ) : s.ich ? (
                        /Win/i.test(navigator.userAgent) ? "kein D:" : "kein Projektordner"
                      ) : (
                        "\u00a0"
                      )}
                    </span>
                  </button>
                </th>
              ))}
              <th scope="col" aria-hidden />
            </tr>
          </thead>
          <tbody>
            {sichtbar.length > 0 && (
              <tr>
                <th colSpan={spalten.length + 2} className="sticky left-0 text-left pl-3 pt-3 pb-1 text-[12px] font-bold uppercase tracking-wide text-[var(--sm-text2)] bg-[var(--sm-grund)]">
                  Projekte auf dem NAS <span className="sm-zahl font-semibold normal-case tracking-normal">{sichtbar.length}</span>
                </th>
              </tr>
            )}
            {sichtbar.map(zeileRender)}
            {filter === "plugins" && pluginsSichtbar.length === 0 && (
              <tr>
                <td colSpan={spalten.length + 2} className="px-3 py-6 text-[14px] text-[var(--sm-text2)]">
                  Noch kein Ordner, der mit allen Rechnern abgeglichen wird. Links unter „Ordner“ lässt sich einer anlegen.
                </td>
              </tr>
            )}
            {sichtbar.length === 0 && filter !== "plugins" && (
              <tr>
                <td colSpan={spalten.length + 2} className="px-3 py-6 text-[14px] text-[var(--sm-text2)]">
                  {projekte.length === 0
                    ? "Der NAS bietet diesem Rechner noch keine Projekte an. Sobald er eins anbietet, erscheint es hier."
                    : filter === "stoerung"
                      ? "Kein Projekt hat eine Störung."
                      : filter === "hier"
                        ? "Auf diesem Rechner ist noch kein Projekt abonniert. Bei einem Projekt auf „Abonnieren“ klicken."
                        : `Kein Projekt passt zu „${suche}“.`}
                </td>
              </tr>
            )}
            {pluginsSichtbar.length > 0 && (
              <tr>
                <th colSpan={spalten.length + 2} className="sticky left-0 p-0 text-left bg-[var(--sm-grund)]">
                  <button
                    onClick={() => setPluginsOffen((o) => !o)}
                    aria-expanded={pluginsOffen}
                    className="flex items-center gap-1 pl-2 pt-4 pb-1 text-[12px] font-bold uppercase tracking-wide text-[var(--sm-text2)] outline-none focus-visible:ring-2 focus-visible:ring-[var(--sm-blau)]"
                  >
                    {pluginsOffen ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
                    Plugins und eigene Ordner, an alle
                    <span className="sm-zahl font-semibold normal-case tracking-normal ml-1">{pluginsSichtbar.length}</span>
                    {!pluginsOffen && pluginsSichtbar.some((p) => p.stoerung) && (
                      <span className="ml-2 normal-case tracking-normal text-[var(--sm-ocker-text)]">mit Störung</span>
                    )}
                  </button>
                </th>
              </tr>
            )}
            {(pluginsOffen || filter === "plugins") && pluginsSichtbar.map(zeileRender)}
          </tbody>
        </table>
      </div>
      <footer className="shrink-0 px-5 py-1.5 border-t border-[var(--sm-linie)] flex items-center gap-4">
        <ul className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-[var(--sm-text2)]" aria-label="Legende">
          {(
            [
              [{ zustand: "aktuell" }, "aktuell"],
              [{ zustand: "laedt", prozent: 40 }, "lädt"],
              [{ zustand: "aktuell", offline: true }, "aus (letzter Stand)"],
              [{ zustand: "aktuell", teil: true }, "nur Unterordner"],
              [{ zustand: "angehalten" }, "angehalten"],
              [{ zustand: "unbekannt" }, "unbekannt"],
              [{ zustand: "nicht" }, "nicht abonniert"],
            ] as const
          ).map(([z, t]) => (
            <li key={t} className="flex items-center gap-1">
              <ZellSymbol z={z as never} size={12} leer />
              {t}
            </li>
          ))}
          <li className="flex items-center gap-1" title="Angeboten, hier nicht abonniert — Klick: abonnieren">
            <Plus aria-hidden className="size-3" strokeWidth={2.25} />
            angeboten
          </li>
          <li className="flex items-center gap-1" title={NICHT_ANGEBOTEN}>
            <span aria-hidden className="inline-block w-3 text-center">–</span>
            nicht angeboten
          </li>
        </ul>
        <span className="ml-auto text-[12px] text-[var(--sm-text2)] hidden md:inline">
          <kbd className="font-mono">/</kbd> suchen · Pfeiltasten in der Tabelle · Enter öffnet
        </span>
      </footer>
      {ich && ich.freiD == null && (
        <p className="shrink-0 px-5 py-2 text-[12px] text-[var(--sm-text2)] border-t border-[var(--sm-linie)]">
          Dieser Rechner hat kein Laufwerk D: — Abonnieren geht nur auf den Windows-Rechnern mit D:.
        </p>
      )}
    </section>
  );
}
