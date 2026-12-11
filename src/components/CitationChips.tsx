// The chips of an answer about files: a numbered chip where each citation stood, a card with the
// file, the place and the cited lines, and the list of sources under the answer. The work between
// the library's result and these elements is `llm-large-files/client`'s (0.99.19).
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type Dispatch, type ReactNode, type SetStateAction } from "react";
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
 * A rehype plugin: each ⟦n⟧ of the rendered text becomes a <cite-chip label="n" place="n.i">
 * element. `place` names the chip among the chips of the answer: its label, and which of the
 * tokens with that label it is, in the order they are drawn. The library gives each chip a label
 * of its own, so the place stays the chip's own when more text arrives, also where Markdown moves
 * text (a footnote goes to the end of the answer). A label that stands twice can change places:
 * when one of the two is in a footnote, or when the earlier one stops being a chip as more text
 * arrives (it becomes code, or the text of an image). The plugin runs after the sanitizer, which
 * would remove the element.
 *
 * Code is left as it is: the library writes no token there, so one that stands in code is the
 * code's own text. A chip never stands inside a link, where it could not be pressed by itself:
 * the chip of a token in a link's text is put after the link. (A token after a bare address is
 * kept out of the link before Markdown reads the text: `awayFromAddresses`.)
 */
export function chipElements() {
  return (tree: HastNode) => {
    const met = new Map<number, number>();
    const visit = (node: HastNode, afterLink?: HastNode[]): void => {
      if (!Array.isArray(node.children) || node.tagName === "code" || node.tagName === "pre") return;
      node.children = node.children.flatMap((child): HastNode[] => {
        if (child.type === "element" && child.tagName === "a") {
          const chips: HastNode[] = [];
          visit(child, chips);
          return [child, ...chips];
        }
        if (child.type === "element") visit(child, afterLink);
        if (child.type !== "text") return [child];
        return tokenPieces(child.value ?? "").flatMap((piece): HastNode[] => {
          if ("text" in piece) return [{ type: "text", value: piece.text }];
          const nth = met.get(piece.label) ?? 0;
          met.set(piece.label, nth + 1);
          const chip: HastNode = { type: "element", tagName: "cite-chip", properties: { label: piece.label, place: `${piece.label}.${nth}` }, children: [] };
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
function SourceView({ source, language, drawn }: { source: PageSource; language: ChipLanguage; drawn: () => void }) {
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
  // The lines make the card wider. It is put in its place in the draw that shows them: the only
  // layout with the wide card where it was is the one that measures it here. No frame shows it
  // there, past the edge of the list, and the browser tells the observer nothing of the list.
  useLayoutEffect(drawn, [lines, drawn]);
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

/** Which chip of an answer shows its card, by the chip's `place` (see `chipElements`). */
type ShownChip = { hovered: string | null; pinned: string | null };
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

/** The room kept between a card and the edge of the box that cuts it, in pixels. */
const EDGE = 8;

/**
 * The element that cuts what leaves it: the nearest one around the chip that scrolls or hides its
 * overflow (the list of messages, which starts after the sidebar). With none, the window does.
 */
function cutterOf(chip: Element): Element | null {
  for (let around = chip.parentElement; around; around = around.parentElement) {
    const style = getComputedStyle(around);
    if (/auto|scroll|hidden|clip/.test(`${style.overflowX} ${style.overflowY}`)) return around;
  }
  return null;
}

/**
 * Puts a card under its chip: toward the side with more room, and moved and narrowed as far as it
 * must be to stay whole inside the box that would cut it. `left` is counted from the chip's own
 * left edge, and `--chip-room` is the most the card may be wide. Both are written to the element
 * itself, not kept as state: what is written here is in the frame the browser paints next.
 */
function putCard(chip: Element, card: HTMLElement): void {
  const cutter = cutterOf(chip);
  const left = cutter ? cutter.getBoundingClientRect().left + cutter.clientLeft : 0;
  const right = left + (cutter ? cutter.clientWidth || cutter.getBoundingClientRect().width : window.innerWidth);
  const room = Math.max(Math.round(right - left) - 2 * EDGE, 0);
  card.style.setProperty("--chip-room", `${room}px`);
  const at = chip.getBoundingClientRect();
  const width = Math.min(card.getBoundingClientRect().width, room);
  const start = (at.left + at.right) / 2 > (left + right) / 2 ? at.right - width : at.left;
  card.style.left = `${Math.round(Math.max(left + EDGE, Math.min(start, right - EDGE - width)) - at.left)}px`;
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
 * chip with the keyboard closes a pinned card. A finger opens no card while it is down (a scroll
 * that starts on a chip opens none): the click that a tap ends with pins the card.
 */
export function TokenChip({ label, place = "" }: { label?: number | string; place?: string }) {
  const { byLabel, language, complete, shown, setShown } = useContext(ChipsContext);
  const citation = byLabel.get(Number(label));
  const wrap = useRef<HTMLSpanElement>(null);
  const card = useRef<HTMLSpanElement>(null);
  // One card at a time: the one a mouse is over, else the pinned one.
  const open = citation !== undefined && (shown.hovered ?? shown.pinned) === place;
  const held = shown.hovered === place || shown.pinned === place;
  // An open card is put in its place after every draw of its chip (more text may have moved it)
  // and of its own lines (they come after it has opened, by a draw of the card alone), and when
  // its size changes for any other reason, when the box that would cut it does, and when the
  // window does.
  const putAgain = useCallback(() => {
    if (wrap.current && card.current) putCard(wrap.current, card.current);
  }, []);
  useLayoutEffect(() => {
    if (open && wrap.current && card.current) putCard(wrap.current, card.current);
  });
  useLayoutEffect(() => {
    const chip = wrap.current;
    const shownCard = card.current;
    if (!open || !chip || !shownCard) return;
    const put = () => putCard(chip, shownCard);
    window.addEventListener("resize", put);
    const resized = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(put);
    resized?.observe(shownCard);
    const cutter = cutterOf(chip);
    if (cutter) resized?.observe(cutter);
    return () => {
      window.removeEventListener("resize", put);
      resized?.disconnect();
    };
  }, [open]);
  // A press anywhere else, and Escape, close the card. Nothing else does in every browser: some
  // give a clicked button no focus that it could lose. And a mouse that is over anything else has
  // left: a chip that Markdown drew anew under the mouse is never told so by its own element.
  // The listeners are put on and taken off in the draw itself (a layout effect, not a later one):
  // when Markdown draws the chip anew, the listener of the element it was must be gone before the
  // browser says what is under the mouse now, or it would take the new chip for "anything else".
  useLayoutEffect(() => {
    if (!held) return;
    const outside = (event: Event) => !(event.target instanceof Node && wrap.current?.contains(event.target));
    const release = () => setShown((was) => (was.hovered !== place && was.pinned !== place ? was : {
      hovered: was.hovered === place ? null : was.hovered,
      pinned: was.pinned === place ? null : was.pinned,
    }));
    const pressed = (event: Event) => { if (outside(event)) release(); };
    const over = (event: Event) => { if (outside(event)) setShown((was) => (was.hovered === place ? { ...was, hovered: null } : was)); };
    const key = (event: KeyboardEvent) => { if (event.key === "Escape") release(); };
    document.addEventListener("pointerdown", pressed);
    document.addEventListener("pointerover", over);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("pointerdown", pressed);
      document.removeEventListener("pointerover", over);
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
        <span ref={card} className="chip-card" role="tooltip">
          {citation.sources.map((source) => <SourceView key={source.key} source={source} language={language} drawn={putAgain} />)}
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
