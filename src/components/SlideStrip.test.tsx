// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SlideStrip } from "./SlideStrip";

/** A row of cards 1000 px wide in a strip 300 px wide, which jsdom does not lay out itself. */
function strip() {
  render(<SlideStrip label="Slides">{[1, 2, 3].map((n) => <li key={n}>Slide {n}</li>)}</SlideStrip>);
  const row = screen.getByRole("list", { name: "Slides" });
  Object.defineProperty(row, "scrollWidth", { configurable: true, value: 1000 });
  Object.defineProperty(row, "clientWidth", { configurable: true, value: 300 });
  Object.defineProperty(row, "scrollLeft", { configurable: true, writable: true, value: 0 });
  return row;
}

/** jsdom has no PointerEvent: a mouse event that carries a pointer's id and kind. */
function pointer(type: string, init: { clientX: number; pointerType?: string; buttons?: number }) {
  const buttons = init.buttons ?? (type === "pointerup" ? 0 : 1);
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, buttons, clientX: init.clientX });
  Object.defineProperty(event, "pointerId", { value: 1 });
  Object.defineProperty(event, "pointerType", { value: init.pointerType ?? "mouse" });
  return event;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame", "performance", "setTimeout"] });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("slide strip", () => {
  it("rests a moment, then drifts from left to right", () => {
    const row = strip();
    expect(row).toHaveAttribute("dir", "ltr");
    expect(row).toHaveAttribute("data-drift", "on");
    vi.advanceTimersByTime(1500);
    expect(row.scrollLeft).toBe(0);
    vi.advanceTimersByTime(2100);
    // About 24 px a second once the rest is over.
    expect(row.scrollLeft).toBeGreaterThan(30);
    expect(row.scrollLeft).toBeLessThan(70);
  });

  it("goes back to the start after it reaches the end, and drifts again", () => {
    const row = strip();
    Object.defineProperty(row, "scrollWidth", { configurable: true, value: 340 });
    vi.advanceTimersByTime(1600 + 2000);
    expect(row.scrollLeft).toBe(40);
    vi.advanceTimersByTime(1700 + 1000);
    expect(row.scrollLeft).toBe(0);
    vi.advanceTimersByTime(1600 + 1000);
    expect(row.scrollLeft).toBeGreaterThan(10);
  });

  it("stays where the person puts it once they scroll, drag or use the keys", () => {
    for (const interrupt of [
      (row: HTMLElement) => fireEvent.wheel(row, { deltaX: 30, deltaY: 4 }),
      (row: HTMLElement) => fireEvent.wheel(row, { deltaY: 30, shiftKey: true }),
      (row: HTMLElement) => fireEvent.pointerDown(row),
      (row: HTMLElement) => fireEvent.keyDown(row, { key: "ArrowRight" }),
      (row: HTMLElement) => {
        row.scrollLeft = 200;
        fireEvent.scroll(row);
      },
    ]) {
      const row = strip();
      vi.advanceTimersByTime(3000);
      interrupt(row);
      const at = row.scrollLeft;
      vi.advanceTimersByTime(5000);
      expect(row.scrollLeft).toBe(at);
      expect(row).toHaveAttribute("data-drift", "off");
      cleanup();
    }
  });

  it("goes on drifting when the page is scrolled past it", () => {
    const row = strip();
    vi.advanceTimersByTime(2600);
    fireEvent.wheel(row, { deltaY: 120 });
    const at = row.scrollLeft;
    vi.advanceTimersByTime(1000);
    expect(row.scrollLeft).toBeGreaterThan(at);
    expect(row).toHaveAttribute("data-drift", "on");
  });

  it("is dragged with the mouse, and a drag that ends on a slide does not open it", () => {
    render(
      <SlideStrip label="Slides">
        <li><a href="/slides/1.svg">Slide 1</a></li>
      </SlideStrip>,
    );
    const row = screen.getByRole("list", { name: "Slides" });
    Object.defineProperty(row, "scrollWidth", { configurable: true, value: 1000 });
    Object.defineProperty(row, "clientWidth", { configurable: true, value: 300 });
    Object.defineProperty(row, "scrollLeft", { configurable: true, writable: true, value: 100 });
    const link = screen.getByRole("link", { name: "Slide 1" });
    fireEvent(link, pointer("pointerdown", { clientX: 200 }));
    fireEvent(link, pointer("pointermove", { clientX: 197 }));
    expect(row.scrollLeft).toBe(100);
    fireEvent(link, pointer("pointermove", { clientX: 140 }));
    expect(row.scrollLeft).toBe(160);
    expect(row).toHaveAttribute("data-dragging", "true");
    fireEvent(link, pointer("pointerup", { clientX: 140 }));
    expect(row).not.toHaveAttribute("data-dragging");
    expect(fireEvent.click(link)).toBe(false);
    // The next click, with no drag, opens the slide.
    fireEvent(link, pointer("pointerdown", { clientX: 140 }));
    fireEvent(link, pointer("pointerup", { clientX: 140 }));
    expect(fireEvent.click(link)).toBe(true);
    // A finger scrolls the row by itself.
    fireEvent(link, pointer("pointerdown", { clientX: 200, pointerType: "touch" }));
    fireEvent(link, pointer("pointermove", { clientX: 100, pointerType: "touch" }));
    expect(row.scrollLeft).toBe(160);
  });

  it("forgets a press that was let go away from the row", () => {
    const row = strip();
    row.scrollLeft = 100;
    fireEvent(row, pointer("pointerdown", { clientX: 200 }));
    fireEvent(row, pointer("pointermove", { clientX: 202 }));
    fireEvent.pointerLeave(row);
    // Later the mouse crosses the row with no button held.
    fireEvent(row, pointer("pointermove", { clientX: 120, buttons: 0 }));
    expect(row.scrollLeft).toBe(100);
    expect(row).not.toHaveAttribute("data-dragging");
    // A press that left the row, then a text selection with the button held that crosses it.
    fireEvent(row, pointer("pointerdown", { clientX: 200 }));
    fireEvent.pointerLeave(row);
    fireEvent(row, pointer("pointermove", { clientX: 120 }));
    expect(row.scrollLeft).toBe(100);
    // Let go outside without leaving, as with a menu that took the release: the next move ends it.
    fireEvent(row, pointer("pointerdown", { clientX: 200 }));
    fireEvent(row, pointer("pointermove", { clientX: 120, buttons: 0 }));
    fireEvent(row, pointer("pointermove", { clientX: 60, buttons: 1 }));
    expect(row.scrollLeft).toBe(100);
  });

  it("fades a side only while there are more slides beyond it", () => {
    const row = strip();
    fireEvent.scroll(row);
    expect(row).not.toHaveAttribute("data-more-before");
    expect(row).toHaveAttribute("data-more-after");
    row.scrollLeft = 300;
    fireEvent.scroll(row);
    expect(row).toHaveAttribute("data-more-before");
    expect(row).toHaveAttribute("data-more-after");
    row.scrollLeft = 700;
    fireEvent.scroll(row);
    expect(row).toHaveAttribute("data-more-before");
    expect(row).not.toHaveAttribute("data-more-after");
  });

  it("rests for the rest of its pause after a hold, and does not count the hold", () => {
    const row = strip();
    vi.advanceTimersByTime(800);
    fireEvent.pointerEnter(row);
    vi.advanceTimersByTime(5000);
    fireEvent.pointerLeave(row);
    vi.advanceTimersByTime(600);
    expect(row.scrollLeft).toBe(0);
    vi.advanceTimersByTime(1400);
    expect(row.scrollLeft).toBeGreaterThan(5);
  });

  it("stays held while the focus is in it, though the pointer leaves", () => {
    render(
      <SlideStrip label="Slides">
        <li><a href="/slides/1.svg">Slide 1</a></li>
      </SlideStrip>,
    );
    const row = screen.getByRole("list", { name: "Slides" });
    Object.defineProperty(row, "scrollWidth", { configurable: true, value: 1000 });
    Object.defineProperty(row, "clientWidth", { configurable: true, value: 300 });
    Object.defineProperty(row, "scrollLeft", { configurable: true, writable: true, value: 0 });
    fireEvent.focusIn(screen.getByRole("link", { name: "Slide 1" }));
    fireEvent.pointerEnter(row);
    fireEvent.pointerLeave(row);
    vi.advanceTimersByTime(4000);
    expect(row.scrollLeft).toBe(0);
    fireEvent.focusOut(screen.getByRole("link", { name: "Slide 1" }), { relatedTarget: document.body });
    vi.advanceTimersByTime(2500);
    expect(row.scrollLeft).toBeGreaterThan(5);
  });

  it("goes on after a finger only rests on it, and when the page grows it back within its end", () => {
    const row = strip();
    vi.advanceTimersByTime(2600);
    fireEvent(row, pointer("pointerdown", { clientX: 100, pointerType: "touch" }));
    expect(row).toHaveAttribute("data-drift", "on");
    // The row got wider: the browser moved it back within its new end.
    Object.defineProperty(row, "clientWidth", { configurable: true, value: 990 });
    row.scrollLeft = 10;
    fireEvent.scroll(row);
    expect(row).toHaveAttribute("data-drift", "on");
  });

  it("sleeps while the pictures fit or the row is off screen", () => {
    let report: (entries: Array<{ isIntersecting: boolean }>) => void = () => undefined;
    vi.stubGlobal("IntersectionObserver", class {
      constructor(callback: typeof report) {
        report = callback;
      }
      observe() {}
      disconnect() {}
    });
    const row = strip();
    vi.advanceTimersByTime(2600);
    // The latest of two reports counts.
    report([{ isIntersecting: true }, { isIntersecting: false }]);
    vi.advanceTimersByTime(100);
    expect(vi.getTimerCount()).toBe(0);
    const at = row.scrollLeft;
    report([{ isIntersecting: true }]);
    vi.advanceTimersByTime(1000);
    expect(row.scrollLeft).toBeGreaterThan(at);
    Object.defineProperty(row, "scrollWidth", { configurable: true, value: 300 });
    vi.advanceTimersByTime(100);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("stops when the person asks for less motion while it moves", () => {
    let change: () => void = () => undefined;
    const query = { matches: false, media: "", addEventListener: (_: string, listener: () => void) => { change = listener; }, removeEventListener: () => undefined };
    vi.stubGlobal("matchMedia", () => query);
    const row = strip();
    vi.advanceTimersByTime(2600);
    query.matches = true;
    change();
    const at = row.scrollLeft;
    vi.advanceTimersByTime(2000);
    expect(row.scrollLeft).toBe(at);
    expect(row).toHaveAttribute("data-drift", "off");
  });

  it("holds still while the pointer is on it, and goes on after", () => {
    const row = strip();
    vi.advanceTimersByTime(2600);
    fireEvent.pointerEnter(row);
    const at = row.scrollLeft;
    vi.advanceTimersByTime(3000);
    expect(row.scrollLeft).toBe(at);
    fireEvent.pointerLeave(row);
    vi.advanceTimersByTime(1000);
    expect(row.scrollLeft).toBeGreaterThan(at);
  });

  it("does not move for people who ask for less motion", () => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("reduce"), media: query }));
    const row = strip();
    vi.advanceTimersByTime(6000);
    expect(row.scrollLeft).toBe(0);
    expect(row).toHaveAttribute("data-drift", "off");
  });
});
