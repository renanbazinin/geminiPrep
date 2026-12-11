// The chips of an answer about files: a numbered chip where each citation stood, a card with the
// file, the place and the cited lines, and the list of sources under the answer. The work between
// the library's result and these elements is `llm-large-files/client`'s (0.99.19).
import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type Dispatch, type ReactNode, type SetStateAction } from "react";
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

/** A token inside an address: as Markdown wrote it there (percent-encoded), or as it stood. */
const TOKEN_IN_ADDRESS = /%E2%9F%A6\d+%E2%9F%A7|\u27e6\d+\u27e7/gi;

/**
 * A rehype plugin: each ⟦n⟧ of the rendered text becomes a <cite-chip label="n" order="i">
 * element, where `order` is its place among the chips of the answer. It runs after the sanitizer,
 * which would remove the element.
 *
 * Code is left as it is: the library writes no token there, so one that stands in code is the
 * code's own text. A chip never stands inside a link: Markdown takes a token that follows an
 * address ("https://example.com/pay⟦1⟧") into the link, so the token is cut out of the address,
 * and its chip is put after the link.
 */
export function chipElements() {
  return (tree: HastNode) => {
    let order = 0;
    const visit = (node: HastNode, afterLink?: HastNode[]): void => {
      if (!Array.isArray(node.children) || node.tagName === "code" || node.tagName === "pre") return;
      node.children = node.children.flatMap((child): HastNode[] => {
        if (child.type === "element" && child.tagName === "a") {
          const chips: HastNode[] = [];
          visit(child, chips);
          const address = child.properties?.href;
          if (typeof address === "string") child.properties = { ...child.properties, href: address.replace(TOKEN_IN_ADDRESS, "") };
          return [child, ...chips];
        }
        if (child.type === "element") visit(child, afterLink);
        if (child.type !== "text") return [child];
        return tokenPieces(child.value ?? "").flatMap((piece): HastNode[] => {
          if ("text" in piece) return [{ type: "text", value: piece.text }];
          const chip: HastNode = { type: "element", tagName: "cite-chip", properties: { label: piece.label, order: order++ }, children: [] };
          if (!afterLink) return [chip];
          afterLink.push(chip);
          return [];
        });
      });
    };
    visit(tree);
  };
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

/** Which chip of an answer shows its card, by the chip's place among the chips of the answer. */
type ShownChip = { hovered: number | null; pinned: number | null };
const NO_CHIP: ShownChip = { hovered: null, pinned: null };

const ChipsContext = createContext<{
  byLabel: ReadonlyMap<number, AnswerChip>;
  language: ChipLanguage;
  complete: boolean;
  shown: ShownChip;
  setShown: Dispatch<SetStateAction<ShownChip>>;
}>({ byLabel: new Map(), language: "en", complete: true, shown: NO_CHIP, setShown: () => undefined });

/**
 * Gives the chips of one answer to every `TokenChip` drawn inside it, and holds which of them
 * shows its card. That is kept here, for the whole answer, and not in each chip: so one card is
 * open at a time, and a card stays open when Markdown draws its chip anew as more text arrives.
 */
export function ChipsOfAnswer({ citations, language, complete, children }: { citations: readonly AnswerChip[]; language: ChipLanguage; complete: boolean; children: ReactNode }) {
  const [shown, setShown] = useState(NO_CHIP);
  const byLabel = useMemo(() => new Map(citations.map((citation) => [citation.anchor.label, citation])), [citations]);
  const value = useMemo(() => ({ byLabel, language, complete, shown, setShown }), [byLabel, language, complete, shown]);
  return <ChipsContext.Provider value={value}>{children}</ChipsContext.Provider>;
}

/**
 * What the Markdown renderer draws for a <cite-chip> element: the chip's number, and a card with
 * each source it opens. It is one component for every render, and reads the chips from the answer
 * around it: a renderer made anew when a citation arrives would be a new component, and React
 * would close every open card of the answer.
 *
 * The card is open while a mouse is over the chip or the card, and a click, a tap or the keyboard
 * pins it open. A click comes after the mouse has entered, so it never closes a card that the
 * mouse opened: it pins it. A second click or tap, Escape, a press anywhere else, or leaving the
 * chip with the keyboard closes a pinned card. A finger opens no card by passing over a chip: a
 * touch screen never says that the finger left, and the card would stay.
 */
export function TokenChip({ label, order }: { label?: number | string; order?: number | string }) {
  const { byLabel, language, complete, shown, setShown } = useContext(ChipsContext);
  const place = Number(order);
  const citation = byLabel.get(Number(label));
  const wrap = useRef<HTMLSpanElement>(null);
  // The side the card opens to: away from the nearer edge of the window, so it is never cut.
  const [side, setSide] = useState<"left" | "right">("left");
  // One card at a time: the one a mouse is over, else the pinned one.
  const open = citation !== undefined && (shown.hovered ?? shown.pinned) === place;
  const held = shown.hovered === place || shown.pinned === place;
  useLayoutEffect(() => {
    if (open && wrap.current) setSide(wrap.current.getBoundingClientRect().left > window.innerWidth / 2 ? "right" : "left");
  }, [open]);
  // A press anywhere else, and Escape, close the card. Nothing else does in every browser: after
  // a tap no pointer leaves, and some browsers give a clicked button no focus that it could lose.
  useEffect(() => {
    if (!held) return;
    const release = () => setShown((was) => (was.hovered !== place && was.pinned !== place ? was : {
      hovered: was.hovered === place ? null : was.hovered,
      pinned: was.pinned === place ? null : was.pinned,
    }));
    const pressed = (event: Event) => { if (!(event.target instanceof Node && wrap.current?.contains(event.target))) release(); };
    const key = (event: KeyboardEvent) => { if (event.key === "Escape") release(); };
    document.addEventListener("pointerdown", pressed);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("pointerdown", pressed);
      document.removeEventListener("keydown", key);
    };
  }, [held, place, setShown]);

  // An answer that ended without this chip's citation (it was stopped before it came): nothing to open, so nothing is drawn.
  if (!citation && complete) return null;
  const names = citation?.sources.map((source) => sourceCard(source, language).label).filter(Boolean).join("; ");
  return (
    <span
      ref={wrap}
      className="chip-wrap"
      onPointerEnter={(event) => { if (citation && event.pointerType !== "touch") setShown((was) => (was.hovered === place ? was : { ...was, hovered: place })); }}
      onPointerLeave={() => setShown((was) => (was.hovered === place ? { ...was, hovered: null } : was))}
    >
      <button
        type="button"
        className="chip"
        aria-expanded={open}
        aria-label={`${WORDS[language].sources}: ${names || Number(label)}`}
        onClick={() => { if (citation) setShown((was) => ({ ...was, pinned: was.pinned === place ? null : place })); }}
        // Focus that moves to another control: the keyboard left. A press on the card's own text moves it nowhere.
        onBlur={(event) => { if (event.relatedTarget instanceof Node && !wrap.current?.contains(event.relatedTarget)) setShown((was) => (was.pinned === place ? { ...was, pinned: null } : was)); }}
      >
        <bdi>{Number(label)}</bdi>
      </button>
      {open && citation ? (
        <span className={`chip-card chip-card-${side}`} role="tooltip">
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
