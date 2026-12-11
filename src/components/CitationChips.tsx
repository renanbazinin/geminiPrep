// The chips of an answer about files: a numbered chip where each citation stood, a card with the
// file, the place and the cited lines, and the list of sources under the answer. The work between
// the library's result and these elements is `llm-large-files/client`'s (0.99.19).
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { fetchSourceLines, sourceCard, sourcesList, tokenPieces, type CitedSource, type SourceLines } from "llm-large-files/client";
import type { AnswerChip, PageSource } from "../../shared/contracts";
import type { ChipLanguage } from "../lib/chips";

/** Where the server mounts the preview route for a document (server/documents/routes.ts). */
const linesUrl = (documentId: string) => `/api/documents/${encodeURIComponent(documentId)}/lines`;

const WORDS = {
  en: { sources: "Sources", file: "a file", wholeFile: "the whole file", notShown: "The model did not read these lines in this answer.", removed: "This file was removed.", ambiguous: "The place is not certain.", unresolved: "The place could not be found.", changed: "The file was replaced since this answer.", refused: "The lines cannot be shown.", unavailable: "The lines could not be loaded.", loading: "Loading…" },
  he: { sources: "מקורות", file: "קובץ", wholeFile: "הקובץ כולו", notShown: "המודל לא קרא את השורות האלה בתשובה הזו.", removed: "הקובץ הוסר.", ambiguous: "המקום אינו ודאי.", unresolved: "המקום לא נמצא.", changed: "הקובץ הוחלף מאז התשובה.", refused: "אי אפשר להציג את השורות.", unavailable: "טעינת השורות נכשלה.", loading: "טוען…" },
};

type HastNode = { type: string; value?: string; tagName?: string; properties?: Record<string, unknown>; children?: HastNode[] };

/**
 * A rehype plugin: each ⟦n⟧ of the rendered text becomes a <cite-chip label="n"> element. It runs
 * after the sanitizer, which would remove the element. Code is left as it is: the library writes
 * no token there, so one that stands in code is the code's own text.
 */
export function chipElements() {
  const visit = (node: HastNode): void => {
    if (!Array.isArray(node.children) || node.tagName === "code" || node.tagName === "pre") return;
    node.children = node.children.flatMap((child): HastNode[] => {
      if (child.type === "element") visit(child);
      if (child.type !== "text") return [child];
      return tokenPieces(child.value ?? "").map((piece): HastNode => ("text" in piece
        ? { type: "text", value: piece.text }
        : { type: "element", tagName: "cite-chip", properties: { label: piece.label }, children: [] }));
    });
  };
  return (tree: HastNode) => visit(tree);
}

/** One source of a card: the file, the place, a note when the place is not sure, and the cited lines. */
function SourceView({ source, language }: { source: PageSource; language: ChipLanguage }) {
  const words = WORDS[language];
  const card = sourceCard(source, language);
  const [lines, setLines] = useState<SourceLines>();
  useEffect(() => {
    const stop = new AbortController();
    fetchSourceLines(source, { url: linesUrl, init: { credentials: "include" }, signal: stop.signal }).then(setLines, () => undefined);
    return () => stop.abort();
    // The source of a key and version is the same source.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source.key, source.version]);
  const note = card.state !== "ok" ? words[card.state] : !card.shown ? words.notShown : undefined;
  return (
    <span className="chip-source">
      <strong dir="auto">{card.title || words.file}</strong>
      {card.place ? <span className="chip-place" dir="auto">{card.place}</span> : null}
      {note ? <em className="chip-note">{note}</em> : null}
      {lines === undefined ? <span className="chip-note">{words.loading}</span> : null}
      {lines?.state === "lines" ? (
        <span className="chip-lines" dir="auto">
          {lines.lines.map((line) => <span key={line.n} className="chip-line">{line.text}</span>)}
          {lines.truncated ? <span className="chip-line">…</span> : null}
        </span>
      ) : null}
      {lines && lines.state !== "lines" && lines.state !== "none" ? <em className="chip-note">{words[lines.state]}</em> : null}
    </span>
  );
}

/**
 * A chip: its number, and a card with each source it opens. The card is open while the pointer is
 * over the chip or the card, and a click, a tap or the keyboard pins it open: a click comes after
 * the pointer has entered, so it must never close a card that the pointer opened. A second click,
 * Escape, or leaving the chip with the keyboard takes the pin off.
 */
export function Chip({ label, citation, language }: { label: number; citation: AnswerChip | undefined; language: ChipLanguage }) {
  const [hovered, setHovered] = useState(false);
  const [pinned, setPinned] = useState(false);
  // The side the card opens to: away from the nearer edge of the window, so it is never cut.
  const [side, setSide] = useState<"left" | "right">("left");
  const sideOf = (element: HTMLElement) => (element.getBoundingClientRect().left > window.innerWidth / 2 ? "right" : "left");
  const names = citation?.sources.map((source) => sourceCard(source, language).label).filter(Boolean).join("; ");
  const open = hovered || pinned;
  return (
    <span className="chip-wrap" onMouseEnter={(event) => { setSide(sideOf(event.currentTarget)); setHovered(true); }} onMouseLeave={() => setHovered(false)}>
      <button
        type="button"
        className="chip"
        aria-expanded={open}
        aria-label={`${WORDS[language].sources}: ${names || label}`}
        onClick={(event) => { setSide(sideOf(event.currentTarget)); setPinned((was) => !was); }}
        onKeyDown={(event) => { if (event.key === "Escape") { setPinned(false); setHovered(false); } }}
        onBlur={() => setPinned(false)}
      >
        <bdi>{label}</bdi>
      </button>
      {open && citation ? (
        <span className={`chip-card chip-card-${side}`} role="tooltip">
          {citation.sources.map((source) => <SourceView key={source.key} source={source} language={language} />)}
        </span>
      ) : null}
    </span>
  );
}

const ChipsContext = createContext<{ byLabel: ReadonlyMap<number, AnswerChip>; language: ChipLanguage }>({ byLabel: new Map(), language: "en" });

/** Gives the chips of one answer to every `TokenChip` drawn inside it. */
export function ChipsOfAnswer({ citations, language, children }: { citations: readonly AnswerChip[]; language: ChipLanguage; children: ReactNode }) {
  const value = useMemo(() => ({ byLabel: new Map(citations.map((citation) => [citation.anchor.label, citation])), language }), [citations, language]);
  return <ChipsContext.Provider value={value}>{children}</ChipsContext.Provider>;
}

/**
 * What the Markdown renderer draws for a <cite-chip> element. It is one component for every
 * render, and reads the chips from the answer around it: a renderer made anew when a citation
 * arrives would be a new component, and React would close every open card of the answer.
 */
export function TokenChip({ label }: { label?: number | string }) {
  const { byLabel, language } = useContext(ChipsContext);
  return <Chip label={Number(label)} citation={byLabel.get(Number(label))} language={language} />;
}

/** The list under the answer: each file once, with its places and the chips that open each. */
export function ChipSources({ citations, language }: { citations: readonly AnswerChip[]; language: ChipLanguage }) {
  const words = WORDS[language];
  const files = sourcesList(citations as ReadonlyArray<{ anchor: AnswerChip["anchor"]; sources: CitedSource[] }>, language);
  if (files.length === 0) return null;
  return (
    <details className="chip-sources">
      <summary>{words.sources} ({files.length})</summary>
      <ul>
        {files.map((file, index) => (
          <li key={file.documentId ?? `?${index}`}>
            <strong dir="auto">{file.title || words.file}</strong>
            {file.removed ? <em> {words.removed}</em> : null}
            <ul>
              {file.places.map((place) => (
                <li key={place.source.key}>
                  {/* A place the library has no words for is left out: only a citation of the file itself is "the whole file". */}
                  <bdi className="chip chip-static">{place.labels.join(", ")}</bdi> <span dir="auto">{place.card.place || (place.source.whole ? words.wholeFile : "")}</span>
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
    </details>
  );
}
