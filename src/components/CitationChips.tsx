// The chips of an answer about files: a numbered chip where each citation stood, a card with the
// file, the place and the cited lines, and the list of sources under the answer. The work between
// the library's result and these elements is `llm-large-files/client`'s (0.99.19).
import { useEffect, useState } from "react";
import { fetchSourceLines, sourceCard, sourcesList, tokenPieces, type CitedSource, type SourceLines } from "llm-large-files/client";
import type { AnswerChip, PageSource } from "../../shared/contracts";

export type ChipLanguage = "he" | "en";

/** Where the server mounts the preview route for a document (server/documents/routes.ts). */
const linesUrl = (documentId: string) => `/api/documents/${encodeURIComponent(documentId)}/lines`;

const WORDS = {
  en: { sources: "Sources", file: "a file", wholeFile: "the whole file", notShown: "The model did not read these lines in this answer.", removed: "This file was removed.", ambiguous: "The place is not certain.", unresolved: "The place could not be found.", changed: "The file was replaced since this answer.", refused: "The lines cannot be shown.", unavailable: "The lines could not be loaded.", loading: "Loading…" },
  he: { sources: "מקורות", file: "קובץ", wholeFile: "הקובץ כולו", notShown: "המודל לא קרא את השורות האלה בתשובה הזו.", removed: "הקובץ הוסר.", ambiguous: "המקום אינו ודאי.", unresolved: "המקום לא נמצא.", changed: "הקובץ הוחלף מאז התשובה.", refused: "אי אפשר להציג את השורות.", unavailable: "טעינת השורות נכשלה.", loading: "טוען…" },
};

type HastNode = { type: string; value?: string; tagName?: string; properties?: Record<string, unknown>; children?: HastNode[] };

/**
 * A rehype plugin: each ⟦n⟧ of the rendered text becomes a <cite-chip label="n"> element. It runs
 * after the sanitizer, which would remove the element.
 */
export function chipElements() {
  const visit = (node: HastNode): void => {
    if (!Array.isArray(node.children)) return;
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

/** A chip: its number, and a card with each source it opens, on hover, focus or tap. */
export function Chip({ label, citation, language }: { label: number; citation: AnswerChip | undefined; language: ChipLanguage }) {
  // The side the card opens to: away from the nearer edge of the window, so it is never cut.
  const [open, setOpen] = useState<false | "left" | "right">(false);
  const sideOf = (element: HTMLElement) => (element.getBoundingClientRect().left > window.innerWidth / 2 ? "right" : "left");
  const names = citation?.sources.map((source) => sourceCard(source, language).label).filter(Boolean).join("; ");
  return (
    <span className="chip-wrap" onMouseEnter={(event) => setOpen(sideOf(event.currentTarget))} onMouseLeave={() => setOpen(false)}>
      <button type="button" className="chip" aria-expanded={open !== false} aria-label={`${WORDS[language].sources}: ${names || label}`} onClick={(event) => { const side = sideOf(event.currentTarget); setOpen((was) => (was ? false : side)); }} onBlur={() => setOpen(false)}>
        <bdi>{label}</bdi>
      </button>
      {open && citation ? (
        <span className={`chip-card chip-card-${open}`} role="tooltip">
          {citation.sources.map((source) => <SourceView key={source.key} source={source} language={language} />)}
        </span>
      ) : null}
    </span>
  );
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
        {files.map((file) => (
          <li key={file.documentId ?? "?"}>
            <strong dir="auto">{file.title || words.file}</strong>
            {file.removed ? <em> {words.removed}</em> : null}
            <ul>
              {file.places.map((place) => (
                <li key={place.source.key}>
                  <bdi className="chip chip-static">{place.labels.join(", ")}</bdi> <span dir="auto">{place.card.place || words.wholeFile}</span>
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
    </details>
  );
}
