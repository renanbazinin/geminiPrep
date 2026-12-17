import { AlertTriangle, Download, Images, LayoutTemplate, Play, Presentation } from "lucide-react";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import type { ChatPresentationCard } from "../../shared/contracts";
import type { TemplateLayouts } from "../../shared/presentations";
import { deckSlideUrl, fetchTemplateLayouts, templateLayoutUrl } from "../lib/presentations";
import { SlidePicture } from "./SlidePicture";
import { SlideStrip } from "./SlideStrip";
import { SlideWireframe } from "./SlideWireframe";

function fileSize(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** The boxes of a template's layouts, or nothing while they load or when the template is gone. */
function useLayouts(templateId: string): TemplateLayouts | null {
  const [layouts, setLayouts] = useState<TemplateLayouts | null>(null);
  useEffect(() => {
    let current = true;
    fetchTemplateLayouts(templateId).then(
      (loaded) => { if (current) setLayouts(loaded); },
      () => { if (current) setLayouts(null); },
    );
    return () => { current = false; };
  }, [templateId]);
  return layouts;
}

/** A layout as boxes: what is shown when the server has no picture of the slide. */
function LayoutBoxes({ templateId, layout }: { templateId: string; layout: string }) {
  const layouts = useLayouts(templateId);
  const pattern = layouts?.patterns[layout];
  if (!layouts || !pattern) return <span className="deck-thumb deck-thumb-empty" aria-hidden="true" />;
  return <SlideWireframe className="deck-thumb" aspectRatio={layouts.aspectRatio} shapes={pattern.shapes} label={`Layout ${layout}`} />;
}

function PlanCard({ card, pending, onApprove }: {
  card: Extract<ChatPresentationCard, { kind: "plan" }>;
  /** The plan is the last thing made: nothing was created from it, and no other plan replaced it. */
  pending: boolean;
  /** Set while the plan can be approved with a click. */
  onApprove?: () => void;
}) {
  return (
    <section className="deck-card deck-card-plan" aria-label={`Presentation plan: ${card.title}`}>
      <header className="deck-card-head">
        <span className="deck-card-icon"><LayoutTemplate size={17} /></span>
        <div>
          <p className="deck-card-kind">{pending ? "Plan · not created yet" : "Plan"}</p>
          <h3 dir="auto">{card.title}</h3>
          <p className="deck-card-meta">{card.slides.length} slides · template {card.templateName}{card.language ? ` · ${card.language}` : ""}</p>
        </div>
      </header>
      {card.summary ? <p className="deck-card-summary" dir="auto">{card.summary}</p> : null}
      <ol className="deck-plan-slides">
        {card.slides.map((slide) => (
          <li key={slide.number}>
            {/* The layout with the template's own filler words: the plan's text is not written yet.
                A free slide has no layout of the template to show: it is laid out when it is created. */}
            {slide.free ? <span className="deck-thumb deck-thumb-empty" aria-hidden="true" /> : (
              <SlidePicture
                className="deck-thumb"
                src={templateLayoutUrl(card.templateId, slide.layout)}
                alt={`Layout ${slide.layout}`}
                fallback={<LayoutBoxes templateId={card.templateId} layout={slide.layout} />}
              />
            )}
            <div>
              <strong><span className="deck-slide-number">{slide.number}</span>{slide.free ? "laid out for this slide" : slide.layout}</strong>
              <p dir="auto">{slide.purpose}</p>
              {slide.free && slide.description ? <p className="deck-plan-description">{slide.description}</p> : null}
            </div>
          </li>
        ))}
      </ol>
      {onApprove ? (
        <footer className="deck-card-actions">
          <button type="button" className="primary-button" onClick={onApprove}><Play size={15} /> Create presentation</button>
          <span>or say what to change</span>
        </footer>
      ) : null}
    </section>
  );
}

/**
 * A created deck's slides, drawn from the file: small pictures and nothing else, drifting across
 * the answer. Each opens larger in a tab of its own. It stands apart from the deck's card, so it
 * can be shown or left out on its own.
 */
function DeckSlides({ card, reveal }: {
  card: Extract<ChatPresentationCard, { kind: "deck" }>;
  /** The person asked for it: bring it into view. */
  reveal: boolean;
}) {
  return (
    <SlideStrip label={`Slides of ${card.title}`} reveal={reveal}>
      {card.slides.map((slide, index) => {
        const picture = deckSlideUrl(card.file, slide.number);
        const name = slide.title ? `${slide.number}. ${slide.title}` : `${slide.number}. ${slide.layout}`;
        return (
          <li key={slide.number} style={{ "--deck-slide-index": index } as CSSProperties}>
            <a href={picture} target="_blank" rel="noreferrer" aria-label={`Open slide ${name}`} draggable={false}>
              <SlidePicture
                className="deck-thumb"
                src={picture}
                alt={`Slide ${name}`}
                fallback={<LayoutBoxes templateId={card.templateId} layout={slide.layout} />}
              />
            </a>
          </li>
        );
      })}
    </SlideStrip>
  );
}

/** A created deck's card: what it is, its file, and what to check in it. */
function DeckCard({ card, onPreview }: {
  card: Extract<ChatPresentationCard, { kind: "deck" }>;
  /** Set while the slides are not shown: the card then offers to draw them. */
  onPreview?: () => void;
}) {
  const download = useRef<HTMLAnchorElement | null>(null);
  return (
    <section className="deck-card deck-card-file" aria-label={`Presentation: ${card.title}`}>
      <header className="deck-card-head">
        <span className="deck-card-icon"><Presentation size={17} /></span>
        <div>
          <p className="deck-card-kind">PowerPoint presentation</p>
          <h3 dir="auto">{card.title}</h3>
          <p className="deck-card-meta">{card.slides.length} slides · {fileSize(card.bytes)} · template {card.templateName}</p>
        </div>
        <div className="deck-card-buttons">
          {onPreview ? (
            <button
              type="button"
              className="secondary-button"
              onClick={(event) => {
                const focused = document.activeElement === event.currentTarget;
                onPreview();
                // The button goes away: the focus stays on the card, at its other button.
                if (focused) download.current?.focus({ preventScroll: true });
              }}
            >
              <Images size={15} /> Generate preview
            </button>
          ) : null}
          <a ref={download} className="primary-button deck-download" href={card.file} download>
            <Download size={15} /> Download
          </a>
        </div>
      </header>
      {card.summary ? <p className="deck-card-summary" dir="auto">{card.summary}</p> : null}
      {card.warnings?.length ? (
        <details className="deck-warnings">
          <summary><AlertTriangle size={14} /> {card.warnings.length} {card.warnings.length === 1 ? "thing" : "things"} to check in the file</summary>
          <ul>{card.warnings.map((warning, index) => <li key={index} dir="auto">{warning}</li>)}</ul>
        </details>
      ) : null}
    </section>
  );
}

/**
 * A created deck: its card, and under it its slides. The slides are drawn once, right after the
 * deck is made; in a conversation opened again the card offers "Generate preview", and the server
 * draws them only when asked.
 */
function DeckResult({ card, preview }: {
  card: Extract<ChatPresentationCard, { kind: "deck" }>;
  /** The deck was made in this visit to the conversation: its slides are shown at once. */
  preview: boolean;
}) {
  const [shown, setShown] = useState(preview);
  const [asked, setAsked] = useState(false);
  useEffect(() => {
    if (preview) setShown(true);
  }, [preview]);
  return (
    <>
      <DeckCard
        card={card}
        {...(shown ? {} : { onPreview: () => {
          setAsked(true);
          setShown(true);
        } })}
      />
      {shown ? <DeckSlides card={card} reveal={asked} /> : null}
    </>
  );
}

/** The plans and decks the presentation tools made in one answer. */
export function PresentationCards({ cards, pendingPlanId, canApprove = true, previews, onApprove }: {
  cards: ChatPresentationCard[];
  /** The plan the conversation is waiting on, if it is one of these. */
  pendingPlanId?: string;
  /** False while an answer is being written: the waiting plan then shows no button. */
  canApprove?: boolean;
  /**
   * The decks made in this visit to the conversation, whose slides are shown at once. Any other
   * deck offers "Generate preview".
   */
  previews?: ReadonlySet<string>;
  onApprove(): void;
}) {
  return (
    <div className="deck-cards">
      {cards.map((card) => card.kind === "plan"
        ? <PlanCard key={card.id} card={card} pending={card.id === pendingPlanId} {...(card.id === pendingPlanId && canApprove ? { onApprove } : {})} />
        : <DeckResult key={card.id} card={card} preview={previews?.has(card.id) ?? false} />)}
    </div>
  );
}
