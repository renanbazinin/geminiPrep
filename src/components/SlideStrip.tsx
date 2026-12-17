import { useEffect, useRef, type ReactNode } from "react";

/** How fast the row drifts, in pixels a second. */
const SPEED = 24;
/** How long it rests at each end before it moves on, and how long it takes to go back to the start. */
const REST_MS = 1600;
const RETURN_MS = 900;
/** A scroll further than this from where the drift put the row is the person's own. */
const OWN_SCROLL_PX = 2;
/** A press that moves further than this is a drag of the row, not a click on a slide. */
const DRAG_PX = 5;

type Phase = "rest-start" | "drift" | "rest-end" | "return";

/**
 * A bare row of small slide pictures (`<li>` children): no frame, no captions, no scrollbar. It
 * drifts slowly from left to right, rests at the end, goes back to the start, and drifts again,
 * until the person scrolls it sideways, drags it, swipes it, clicks in it or uses the keys on it:
 * from then on it stays where they put it. It holds still while the pointer, a finger or the
 * focus is on it, and sleeps while it is off screen or the pictures fit without scrolling. It
 * does not move for people who ask their system for less motion. With no scrollbar, the mouse drags it, and a side with more
 * pictures beyond it fades out (`data-more-before`, `data-more-after`).
 */
export function SlideStrip({ label, reveal = false, children }: {
  label: string;
  /** Bring the row into view when it appears, as when the person asked for it. */
  reveal?: boolean;
  children: ReactNode;
}) {
  const ref = useRef<HTMLOListElement | null>(null);

  useEffect(() => {
    if (reveal) ref.current?.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
  }, [reveal]);

  // The edges, and dragging with the mouse: for as long as the row is there.
  useEffect(() => {
    const strip = ref.current;
    if (!strip) return;
    const edges = () => {
      const end = strip.scrollWidth - strip.clientWidth;
      strip.toggleAttribute("data-more-before", strip.scrollLeft > 1);
      strip.toggleAttribute("data-more-after", strip.scrollLeft < end - 1);
    };
    let drag: { pointer: number; x: number; left: number; moved: boolean } | null = null;
    let swallowClick = false;
    const onPointerDown = (event: PointerEvent) => {
      swallowClick = false;
      // A finger scrolls the row by itself; a mouse or a pen drags it here.
      if (event.pointerType === "touch" || event.button !== 0) return;
      drag = { pointer: event.pointerId, x: event.clientX, left: strip.scrollLeft, moved: false };
    };
    const onPointerMove = (event: PointerEvent) => {
      if (!drag || event.pointerId !== drag.pointer) return;
      if ((event.buttons & 1) === 0) {
        // The button was let go where the row did not hear it.
        endDrag();
        return;
      }
      const moved = event.clientX - drag.x;
      if (!drag.moved) {
        if (Math.abs(moved) < DRAG_PX) return;
        drag.moved = true;
        strip.dataset.dragging = "true";
        try {
          strip.setPointerCapture?.(event.pointerId);
        } catch {
          // The pointer is gone already: the drag ends with its next event.
        }
      }
      strip.scrollLeft = drag.left - moved;
    };
    const endDrag = () => {
      drag = null;
      delete strip.dataset.dragging;
    };
    const onPointerEnd = (event: PointerEvent) => {
      if (!drag || event.pointerId !== drag.pointer) return;
      // A drag that ends over a slide is not a click on it.
      swallowClick = event.type === "pointerup" && drag.moved;
      endDrag();
    };
    // A press that leaves the row before it moved the row is not a drag of it.
    const onPointerLeave = () => {
      if (drag && !drag.moved) endDrag();
    };
    const onClick = (event: MouseEvent) => {
      if (!swallowClick) return;
      swallowClick = false;
      event.preventDefault();
      event.stopPropagation();
    };
    // A link or a picture would otherwise be dragged out of the page.
    const onDragStart = (event: DragEvent) => event.preventDefault();
    const listeners: Array<[string, EventListener, AddEventListenerOptions]> = [
      ["scroll", edges, { passive: true }],
      ["pointerdown", onPointerDown as EventListener, {}],
      ["pointermove", onPointerMove as EventListener, {}],
      ["pointerup", onPointerEnd as EventListener, {}],
      ["pointercancel", onPointerEnd as EventListener, {}],
      ["pointerleave", onPointerLeave, {}],
      ["click", onClick as EventListener, { capture: true }],
      ["dragstart", onDragStart as EventListener, {}],
    ];
    for (const [type, handler, options] of listeners) strip.addEventListener(type, handler, options);
    const resize = typeof ResizeObserver === "function" ? new ResizeObserver(edges) : undefined;
    resize?.observe(strip);
    edges();
    return () => {
      for (const [type, handler, options] of listeners) strip.removeEventListener(type, handler, options);
      resize?.disconnect();
    };
  }, []);

  // The drift, until the person moves the row themselves.
  useEffect(() => {
    const strip = ref.current;
    if (!strip || typeof window.requestAnimationFrame !== "function") return;
    const motion = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    if (motion?.matches) {
      strip.dataset.drift = "off";
      return;
    }
    strip.dataset.drift = "on";
    let frame = 0;
    let stopped = false;
    let last = 0;
    /** When the loop went to sleep: the time asleep does not count toward a rest or a return. */
    let asleepSince: number | null = null;
    let hovered = false;
    let focused = false;
    let visible = true;
    let phase: Phase = "rest-start";
    let since: number | null = null;
    let from = 0;
    let position = strip.scrollLeft;
    let written = strip.scrollLeft;
    const still = () => hovered || focused || !visible;

    const tick = (now: number) => {
      frame = 0;
      since ??= now;
      if (asleepSince !== null) {
        since += now - asleepSince;
        asleepSince = null;
        last = 0;
      }
      const gap = last ? now - last : 0;
      last = now;
      const elapsed = Math.min(gap, 100);
      // Time the page did not draw, as in a tab in the background, moves nothing on either.
      since += gap - elapsed;
      const end = strip.scrollWidth - strip.clientWidth;
      if (still() || end <= 1) {
        // Asleep until the hold ends, the row comes into view or it gets more to scroll.
        asleepSince = now;
        return;
      }
      if (phase === "rest-start" && now - since >= REST_MS) [phase, since] = ["drift", now];
      else if (phase === "drift") {
        position = Math.min(end, position + (SPEED * elapsed) / 1000);
        if (position >= end) [phase, since] = ["rest-end", now];
      } else if (phase === "rest-end" && now - since >= REST_MS) [phase, since, from] = ["return", now, position];
      else if (phase === "return") {
        const t = Math.min(1, (now - since) / RETURN_MS);
        position = from * (1 - (1 - (1 - t) ** 3));
        if (t >= 1) [phase, since, position] = ["rest-start", now, 0];
      }
      // The browser may keep whole pixels: the drift goes on from its own position, not from the row's.
      strip.scrollLeft = position;
      written = strip.scrollLeft;
      frame = window.requestAnimationFrame(tick);
    };
    const wake = () => {
      if (!stopped && !frame && !still()) frame = window.requestAnimationFrame(tick);
    };

    const stop = () => {
      stopped = true;
      window.cancelAnimationFrame(frame);
      frame = 0;
      strip.dataset.drift = "off";
      for (const [type, handler] of listeners) strip.removeEventListener(type, handler);
      motion?.removeEventListener?.("change", onMotion);
      observer?.disconnect();
      resize?.disconnect();
    };
    const onMotion = () => {
      if (motion?.matches) stop();
    };
    // Only a wheel that goes sideways moves the row; scrolling the page past it leaves it drifting.
    const onWheel = (event: Event) => {
      const wheel = event as WheelEvent;
      if (wheel.shiftKey || Math.abs(wheel.deltaX) > Math.abs(wheel.deltaY)) stop();
    };
    // A mouse or a pen pressed on the row takes it over. A finger only holds it while it is down
    // (pointerenter and pointerleave): a swipe across it scrolls it, which the scroll then tells.
    const onPointerDown = (event: Event) => {
      if ((event as PointerEvent).pointerType !== "touch") stop();
    };
    const onScroll = () => {
      const end = strip.scrollWidth - strip.clientWidth;
      if (written > end && strip.scrollLeft >= end - 1) {
        // The row got wider, and the browser moved it back within its new end: not the person.
        written = strip.scrollLeft;
        position = Math.min(position, written);
        return;
      }
      if (Math.abs(strip.scrollLeft - written) > OWN_SCROLL_PX) stop();
    };
    const onPointerEnter = () => {
      hovered = true;
    };
    const onPointerLeave = () => {
      hovered = false;
      wake();
    };
    const onFocusIn = () => {
      focused = true;
    };
    const onFocusOut = (event: Event) => {
      if (strip.contains((event as FocusEvent).relatedTarget as Node | null)) return;
      focused = false;
      wake();
    };
    const listeners: Array<[string, EventListener]> = [
      ["wheel", onWheel],
      ["pointerdown", onPointerDown],
      ["keydown", stop],
      ["scroll", onScroll],
      ["pointerenter", onPointerEnter],
      ["pointerleave", onPointerLeave],
      ["focusin", onFocusIn],
      ["focusout", onFocusOut],
    ];
    for (const [type, handler] of listeners) strip.addEventListener(type, handler, { passive: true });
    motion?.addEventListener?.("change", onMotion);
    const observer = typeof IntersectionObserver === "function"
      ? new IntersectionObserver((entries) => {
        const entry = entries[entries.length - 1];
        visible = entry ? entry.isIntersecting : true;
        wake();
      })
      : undefined;
    observer?.observe(strip);
    const resize = typeof ResizeObserver === "function" ? new ResizeObserver(wake) : undefined;
    resize?.observe(strip);
    wake();
    return stop;
  }, []);

  return (
    // The row moves from left to right whatever the page's direction.
    <ol ref={ref} className="deck-strip" aria-label={label} dir="ltr">
      {children}
    </ol>
  );
}
