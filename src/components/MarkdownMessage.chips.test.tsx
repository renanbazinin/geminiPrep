// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import mermaid from "mermaid";
import { useLayoutEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AnswerChip } from "../../shared/contracts";
import { MarkdownMessage } from "./MarkdownMessage";

vi.mock("mermaid", () => ({ default: { initialize: vi.fn(), render: vi.fn() } }));

const chip = (label: number, line: number): AnswerChip => ({
  anchor: { at: 0, requestId: "req_1", sources: [`doc_1:${line}-${line}`], status: "resolved", label, kind: "removed" },
  sources: [{
    key: `doc_1:${line}-${line}`, documentId: "doc_1", name: "note.txt", version: "v1", textVersion: 1, from: line, to: line, form: "line",
    lines: [line, line], locators: [{ kind: "line", line }], basis: "text", shown: true, seen: "shown",
  }],
});

describe("MarkdownMessage with the chips of an answer about files", () => {
  let asked: string[] = [];
  beforeEach(() => {
    asked = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      asked.push(String(input));
      return Response.json({ document: { id: "doc_1", name: "note.txt" }, version: "v1", lines: [{ n: 2, text: "The door code changed to 4471." }], truncated: false });
    }));
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("draws a chip where each token stands, and the list of sources under the answer", () => {
    render(<MarkdownMessage citations={[chip(1, 2), chip(2, 3)]}>{"The code is **4471**⟦1⟧, and the battery is at 60 percent⟦2⟧."}</MarkdownMessage>);
    expect(screen.getByRole("button", { name: "Sources: note.txt, line 2" }).textContent).toBe("1");
    expect(screen.getByRole("button", { name: "Sources: note.txt, line 3" }).textContent).toBe("2");
    expect(document.body.textContent).not.toContain("⟦");
    expect(screen.getByText("Sources (1)")).toBeTruthy();
  });

  it("a token whose chip is not known yet shows its number and opens nothing; when the answer ends without it, it is not drawn", async () => {
    const user = userEvent.setup();
    const view = render(<MarkdownMessage citations={[]} complete={false}>{"Still writing⟦3⟧"}</MarkdownMessage>);
    const button = screen.getByRole("button", { name: "Sources: 3" });
    expect(button.textContent).toBe("3");
    expect(view.container.querySelector(".chip-sources")).toBeNull();
    await user.click(button);
    expect(button).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("tooltip")).toBeNull();
    // Its citation arrives: the same chip gets its name, and now it opens.
    view.rerender(<MarkdownMessage citations={[chip(3, 2)]} complete={false}>{"Still writing⟦3⟧"}</MarkdownMessage>);
    expect(screen.getByRole("button", { name: "Sources: note.txt, line 2" })).toBe(button);
    // The answer was stopped before the citation of its last token came: no chip that opens nothing is left.
    view.rerender(<MarkdownMessage citations={[chip(3, 2)]}>{"Still writing⟦3⟧ and⟦4⟧"}</MarkdownMessage>);
    expect(screen.getAllByRole("button").map((each) => each.textContent)).toEqual(["3"]);
    expect(view.container.textContent).not.toContain("⟦");
  });

  it("puts the chip of a citation that follows an address after the link, and keeps the address whole", () => {
    // Markdown makes a link of a bare address, and takes the token that follows it into the link.
    const { container } = render(<MarkdownMessage citations={[chip(1, 2), chip(2, 3)]}>{"It posts to https://api.example.com/v1/pay⟦1⟧. See also www.example.com/runbook⟦2⟧ and [the guide⟦1⟧](https://example.com/guide)."}</MarkdownMessage>);
    const links = [...container.querySelectorAll("a")];
    expect(links.map((link) => link.getAttribute("href"))).toEqual(["https://api.example.com/v1/pay", "http://www.example.com/runbook", "https://example.com/guide"]);
    expect(links.map((link) => link.textContent)).toEqual(["https://api.example.com/v1/pay", "www.example.com/runbook", "the guide"]);
    const chips = [...container.querySelectorAll("button.chip")];
    expect(chips.map((each) => each.textContent)).toEqual(["1", "2", "1"]);
    // No chip, and so no card, inside a link: a click on a cited line would open the address.
    expect(chips.every((each) => each.closest("a") === null)).toBe(true);
    expect(links.map((link) => link.nextElementSibling?.querySelector("button.chip")?.textContent)).toEqual(["1", "2", "1"]);
    expect(container.textContent).not.toContain("⟦");
  });

  it("ends an address where Markdown ends it with no citation there: before a full stop, a parenthesis, the closing of bold", () => {
    // The library puts the token right after the text it belongs to, punctuation included.
    const { container } = render(<MarkdownMessage citations={[chip(1, 2), chip(2, 3)]}>{"The call is POST https://api.example.com/v1/pay.⟦1⟧ Next (see https://api.example.com/v1/pay)⟦1⟧, or \"https://api.example.com/v1/pay\"⟦2⟧; the endpoint is **https://api.example.com/v1/pay**⟦2⟧."}</MarkdownMessage>);
    const links = [...container.querySelectorAll("a")];
    expect(links.map((link) => link.getAttribute("href"))).toEqual(Array(4).fill("https://api.example.com/v1/pay"));
    expect(links.map((link) => link.textContent)).toEqual(Array(4).fill("https://api.example.com/v1/pay"));
    expect(container.querySelector("strong")?.textContent).toBe("https://api.example.com/v1/pay");
    expect(container.querySelector("p")?.textContent).toBe("The call is POST https://api.example.com/v1/pay. 1 Next (see https://api.example.com/v1/pay) 1, or \"https://api.example.com/v1/pay\" 2; the endpoint is https://api.example.com/v1/pay 2.");
    expect([...container.querySelectorAll("button.chip")].every((each) => each.closest("a") === null)).toBe(true);
    // The same before the first chip has come: the answer is about files from its first character.
    const early = render(<MarkdownMessage citations={[]} complete={false}>{"Pay at https://example.com/pay.⟦1⟧ Next"}</MarkdownMessage>);
    expect(early.container.querySelector("a")?.getAttribute("href")).toBe("https://example.com/pay");
  });

  it("leaves an address as it was written, also one that holds the characters of a token", () => {
    const { container } = render(<MarkdownMessage citations={[chip(1, 2)]}>{"See [the log](https://example.com/a%E2%9F%A61%E2%9F%A7b)⟦1⟧."}</MarkdownMessage>);
    expect(container.querySelector("a")?.getAttribute("href")).toBe("https://example.com/a%E2%9F%A61%E2%9F%A7b");
    expect(container.querySelectorAll("button.chip")).toHaveLength(1);
  });

  it("leaves such characters as text in a message that is no answer about files, and in code", () => {
    const plain = render(<MarkdownMessage>{"In this paper ⟦7⟧ is the meaning of term 7."}</MarkdownMessage>);
    expect(plain.container.querySelector(".chip")).toBeNull();
    expect(plain.container.textContent).toBe("In this paper ⟦7⟧ is the meaning of term 7.");
    plain.unmount();
    // Also after an address: no space is added to a text that has no chips.
    const address = render(<MarkdownMessage>{"See https://example.com/a⟦7⟧ now."}</MarkdownMessage>);
    expect(address.container.textContent).toBe("See https://example.com/a⟦7⟧ now.");
    address.unmount();
    const code = render(<MarkdownMessage citations={[chip(1, 2)]}>{"The code⟦1⟧ prints `x⟦1⟧`:\n\n```\nrow ⟦1⟧ of the table\n```"}</MarkdownMessage>);
    expect(code.container.querySelectorAll("button.chip")).toHaveLength(1);
    expect(code.container.querySelector("p code")?.textContent).toBe("x⟦1⟧");
    expect(code.container.querySelector("pre")?.textContent).toContain("row ⟦1⟧ of the table");
  });

  it("opens a card with the file, the place and the cited lines from the preview route", async () => {
    const user = userEvent.setup();
    render(<MarkdownMessage citations={[chip(1, 2)]} language="he">{"הקוד הוא 4471⟦1⟧."}</MarkdownMessage>);
    await user.hover(screen.getByRole("button", { name: "מקורות: note.txt, שורה 2" }));
    expect(await screen.findByText("The door code changed to 4471.")).toBeTruthy();
    expect(screen.getByRole("tooltip").textContent).toContain("note.txt");
    expect(asked).toEqual(["/api/documents/doc_1/lines?from=2&to=2&version=v1"]);
  });

  it("a click on a chip leaves its card open after the pointer has gone, and a second click closes it", async () => {
    const user = userEvent.setup();
    render(<><MarkdownMessage citations={[chip(1, 2)]}>{"The code is 4471⟦1⟧."}</MarkdownMessage><p>elsewhere</p></>);
    const button = screen.getByRole("button", { name: "Sources: note.txt, line 2" });
    // A pointer enters a chip before it clicks it: the click must not close what the hover opened.
    await user.click(button);
    expect(button).toHaveAttribute("aria-expanded", "true");
    await user.unhover(button);
    expect(button).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("tooltip")).toBeTruthy();
    // The second click takes the pin off: the card stays while the pointer is there, and goes with it.
    await user.click(button);
    expect(button).toHaveAttribute("aria-expanded", "true");
    await user.unhover(button);
    expect(button).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("tooltip")).toBeNull();
    // By hover alone the card goes when the pointer does, and Escape closes a pinned one.
    await user.hover(button);
    expect(button).toHaveAttribute("aria-expanded", "true");
    await user.unhover(button);
    expect(button).toHaveAttribute("aria-expanded", "false");
    await user.click(button);
    await user.keyboard("{Escape}");
    expect(button).toHaveAttribute("aria-expanded", "false");
    // A card that only the mouse holds open: Escape closes it, and so does a press elsewhere with the mouse still there.
    await user.hover(button);
    await user.keyboard("{Escape}");
    expect(button).toHaveAttribute("aria-expanded", "false");
    await user.unhover(button);
    await user.hover(button);
    expect(button).toHaveAttribute("aria-expanded", "true");
    fireEvent.pointerDown(screen.getByText("elsewhere"));
    expect(button).toHaveAttribute("aria-expanded", "false");
  });

  it("closes a pinned card at a press anywhere else, at Escape and when the keyboard leaves, and not at a press on the card", async () => {
    const user = userEvent.setup();
    render(<><MarkdownMessage citations={[chip(1, 2)]}>{"The code is 4471⟦1⟧."}</MarkdownMessage><p>elsewhere</p><button type="button">next</button></>);
    const button = screen.getByRole("button", { name: "Sources: note.txt, line 2" });
    const pin = async () => {
      await user.click(button);
      await user.unhover(button);
      expect(button).toHaveAttribute("aria-expanded", "true");
    };
    // A press on a cited line (to select it) keeps the card, also after the pointer has left it.
    await pin();
    const line = await screen.findByText("The door code changed to 4471.");
    await user.click(line);
    await user.unhover(line);
    expect(button).toHaveAttribute("aria-expanded", "true");
    await user.click(screen.getByText("elsewhere"));
    expect(button).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("tooltip")).toBeNull();
    // Some browsers give a clicked button no focus: Escape must close the card all the same.
    await pin();
    button.blur();
    expect(button).toHaveAttribute("aria-expanded", "true");
    await user.keyboard("{Escape}");
    expect(button).toHaveAttribute("aria-expanded", "false");
    // With the keyboard: Enter opens, and Tab to the next control closes.
    button.focus();
    await user.keyboard("{Enter}");
    expect(button).toHaveAttribute("aria-expanded", "true");
    await user.tab();
    expect(button).not.toHaveFocus();
    expect(button).toHaveAttribute("aria-expanded", "false");
  });

  it("opens and closes a card by taps: a finger that is down opens none, and a second tap or a tap elsewhere closes", async () => {
    const user = userEvent.setup();
    render(<><MarkdownMessage citations={[chip(1, 2), chip(2, 3)]}>{"The code is 4471⟦1⟧, the battery 60⟦2⟧."}</MarkdownMessage><p>elsewhere</p></>);
    const [one, two] = [screen.getByRole("button", { name: "Sources: note.txt, line 2" }), screen.getByRole("button", { name: "Sources: note.txt, line 3" })];
    const tap = (target: Element) => user.pointer({ keys: "[TouchA]", target });
    const open = () => [one, two].map((each) => each.getAttribute("aria-expanded")).join(" ");
    // The finger is down on a chip (a scroll may start there): no card yet. It lifts: the tap's click pins the card.
    await user.pointer({ keys: "[TouchA>]", target: one });
    expect(open()).toBe("false false");
    await user.pointer({ keys: "[/TouchA]" });
    expect(open()).toBe("true false");
    await tap(one);
    expect(open()).toBe("false false");
    await tap(one);
    await tap(two);
    expect(open()).toBe("false true");
    expect(screen.getAllByRole("tooltip")).toHaveLength(1);
    await tap(screen.getByText("elsewhere"));
    expect(open()).toBe("false false");
  });

  it("shows one card at a time: the one the mouse is over, and the pinned one again when the mouse has left", async () => {
    const user = userEvent.setup();
    render(<MarkdownMessage citations={[chip(1, 2), chip(2, 3)]}>{"The code is 4471⟦1⟧⟦2⟧."}</MarkdownMessage>);
    const [one, two] = [screen.getByRole("button", { name: "Sources: note.txt, line 2" }), screen.getByRole("button", { name: "Sources: note.txt, line 3" })];
    const open = () => [one, two].map((each) => each.getAttribute("aria-expanded")).join(" ");
    await user.click(two);
    await user.hover(one);
    expect(open()).toBe("true false");
    expect(screen.getAllByRole("tooltip")).toHaveLength(1);
    await user.unhover(one);
    expect(open()).toBe("false true");
    // A click on the other chip moves the pin.
    await user.click(one);
    await user.unhover(one);
    expect(open()).toBe("true false");
    expect(screen.getAllByRole("tooltip")).toHaveLength(1);
  });

  it("keeps a card open while the answer goes on: more text, and the next citation", async () => {
    const user = userEvent.setup();
    const first = [chip(1, 2)];
    const view = render(<MarkdownMessage citations={first} complete={false}>{"The code is 4471⟦1⟧."}</MarkdownMessage>);
    await user.click(screen.getByRole("button", { name: "Sources: note.txt, line 2" }));
    expect(await screen.findByText("The door code changed to 4471.")).toBeTruthy();
    // More text, then a new list of chips (each citation event gives a new array), then the end of the answer.
    view.rerender(<MarkdownMessage citations={first} complete={false}>{"The code is 4471⟦1⟧. The battery is at 60 percent⟦2⟧"}</MarkdownMessage>);
    view.rerender(<MarkdownMessage citations={[chip(1, 2), chip(2, 3)]} complete={false}>{"The code is 4471⟦1⟧. The battery is at 60 percent⟦2⟧."}</MarkdownMessage>);
    view.rerender(<MarkdownMessage citations={[chip(1, 2), chip(2, 3)]}>{"The code is 4471⟦1⟧. The battery is at 60 percent⟦2⟧."}</MarkdownMessage>);
    expect(screen.getByRole("button", { name: "Sources: note.txt, line 2" })).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("The door code changed to 4471.")).toBeTruthy();
    // The card was drawn once: its lines were asked for once.
    expect(asked).toEqual(["/api/documents/doc_1/lines?from=2&to=2&version=v1"]);
  });

  it("keeps a card open when Markdown draws its chip anew, and a code block's Copied mark when the answer ends", async () => {
    const user = userEvent.setup();
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText: async () => undefined } });
    const citations = [chip(1, 2)];
    const view = render(<MarkdownMessage citations={citations} complete={false}>{"```\nls -la\n```\n\n- The code is **4471⟦1⟧"}</MarkdownMessage>);
    await user.click(screen.getByRole("button", { name: "Copy code" }));
    expect(await screen.findByText("Copied")).toBeTruthy();
    const before = screen.getByRole("button", { name: "Sources: note.txt, line 2" });
    await user.click(before);
    // The bold closes after the chip: the chip moves into a <strong>, which is a new element to React.
    view.rerender(<MarkdownMessage citations={citations} complete={false}>{"```\nls -la\n```\n\n- The code is **4471⟦1⟧**"}</MarkdownMessage>);
    const after = screen.getByRole("button", { name: "Sources: note.txt, line 2" });
    expect(after).not.toBe(before);
    expect(after).toHaveAttribute("aria-expanded", "true");
    expect(screen.getAllByRole("tooltip")).toHaveLength(1);
    // The answer ends: the code block is the same element, with its mark.
    view.rerender(<MarkdownMessage citations={citations}>{"```\nls -la\n```\n\n- The code is **4471⟦1⟧**"}</MarkdownMessage>);
    expect(screen.getByText("Copied")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Sources: note.txt, line 2" })).toHaveAttribute("aria-expanded", "true");
  });

  it("closes a card that only the mouse opened once the mouse is over something else, also when its chip was drawn anew", async () => {
    const user = userEvent.setup();
    const citations = [chip(1, 2)];
    const view = render(<><MarkdownMessage citations={citations} complete={false}>{"- The code is **4471⟦1⟧"}</MarkdownMessage><p>elsewhere</p></>);
    const before = screen.getByRole("button", { name: "Sources: note.txt, line 2" });
    await user.hover(before);
    expect(before).toHaveAttribute("aria-expanded", "true");
    // The bold closes: the chip is a new element, which no pointer ever entered or will leave.
    view.rerender(<><MarkdownMessage citations={citations} complete={false}>{"- The code is **4471⟦1⟧**"}</MarkdownMessage><p>elsewhere</p></>);
    const after = screen.getByRole("button", { name: "Sources: note.txt, line 2" });
    expect(after).not.toBe(before);
    expect(after).toHaveAttribute("aria-expanded", "true");
    // The mouse over the card keeps it; over anything else, it has left.
    fireEvent.pointerOver(screen.getByRole("tooltip"));
    expect(after).toHaveAttribute("aria-expanded", "true");
    fireEvent.pointerOver(screen.getByText("elsewhere"));
    expect(after).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("tooltip")).toBeNull();
  });

  it("keeps a hovered card when its chip is drawn anew under the mouse: the element it was hears nothing more", async () => {
    const user = userEvent.setup();
    const citations = [chip(1, 2)];
    // What the browser does once the new chip is on the page, before any later task of React's: it says what is under the mouse.
    let duringTheDraw = () => {};
    function Browser() {
      useLayoutEffect(() => duringTheDraw());
      return null;
    }
    const view = render(<><MarkdownMessage citations={citations} complete={false}>{"- The code is **4471⟦1⟧"}</MarkdownMessage><Browser /></>);
    const before = screen.getByRole("button", { name: "Sources: note.txt, line 2" });
    await user.hover(before);
    expect(before).toHaveAttribute("aria-expanded", "true");
    duringTheDraw = () => {
      const now = screen.getByRole("button", { name: "Sources: note.txt, line 2" });
      if (now !== before) fireEvent.pointerOver(now);
    };
    view.rerender(<><MarkdownMessage citations={citations} complete={false}>{"- The code is **4471⟦1⟧**"}</MarkdownMessage><Browser /></>);
    duringTheDraw = () => {};
    const after = screen.getByRole("button", { name: "Sources: note.txt, line 2" });
    expect(after).not.toBe(before);
    expect(after).toHaveAttribute("aria-expanded", "true");
    expect(screen.getAllByRole("tooltip")).toHaveLength(1);
  });

  it("keeps a pinned card with its chip when Markdown moves text: a chip in a footnote, and a later chip before it", async () => {
    const user = userEvent.setup();
    const citations = [chip(1, 2), chip(2, 3)];
    const view = render(<MarkdownMessage citations={citations} complete={false}>{"The code changed.[^1]\n\n[^1]: To 4471⟦1⟧"}</MarkdownMessage>);
    await user.click(screen.getByRole("button", { name: "Sources: note.txt, line 2" }));
    // Markdown puts every footnote at the end, so the chip that arrives now stands before the pinned one.
    view.rerender(<MarkdownMessage citations={citations} complete={false}>{"The code changed.[^1] The battery is at 60⟦2⟧\n\n[^1]: To 4471⟦1⟧"}</MarkdownMessage>);
    expect([...view.container.querySelectorAll("button.chip")].map((each) => `${each.textContent} ${each.getAttribute("aria-expanded")}`)).toEqual(["2 false", "1 true"]);
    expect(screen.getAllByRole("tooltip")).toHaveLength(1);
  });

  it("keeps a pinned card on the chip that was pressed when the same citation stands more than once", async () => {
    const user = userEvent.setup();
    const citations = [chip(1, 2)];
    const view = render(<MarkdownMessage citations={citations} complete={false}>{"The code changed⟦1⟧. It is 4471⟦1⟧"}</MarkdownMessage>);
    await user.click(screen.getAllByRole("button", { name: "Sources: note.txt, line 2" })[1]!);
    view.rerender(<MarkdownMessage citations={citations} complete={false}>{"The code changed⟦1⟧. It is 4471⟦1⟧, as the note says⟦1⟧.\n\n| Code | Seen |\n| --- | --- |\n| 4471 | ⟦1⟧ |"}</MarkdownMessage>);
    expect([...view.container.querySelectorAll("button.chip")].map((each) => each.getAttribute("aria-expanded"))).toEqual(["false", "true", "false", "false"]);
    expect(screen.getAllByRole("tooltip")).toHaveLength(1);
  });

  it("keeps a card whole inside the box that would cut it: next to a sidebar, and on a narrow screen", async () => {
    const user = userEvent.setup();
    // jsdom lays nothing out: each element is given the box it would have, by its class.
    const boxes: Record<string, { left: number; width: number }> = {};
    const rect = vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      const { left, width } = boxes[this.className.split(" ")[0]] ?? { left: 0, width: 0 };
      return { left, right: left + width, width, top: 0, bottom: 0, height: 0, x: left, y: 0, toJSON: () => ({}) };
    });
    const draw = () => render(<div className="list" style={{ overflowY: "auto" }}><MarkdownMessage citations={[chip(1, 2)]}>{"The code is 4471⟦1⟧."}</MarkdownMessage></div>);
    const cardOf = async (view: ReturnType<typeof draw>) => {
      await user.click(screen.getByRole("button", { name: "Sources: note.txt, line 2" }));
      const card = view.container.querySelector<HTMLElement>(".chip-card")!;
      return { left: card.style.left, room: card.style.getPropertyValue("--chip-room") };
    };
    try {
      // A laptop: the list of messages starts after a 280 px sidebar. A chip right of the list's middle opens its card
      // leftwards, and the card stops at the list's edge, not under the sidebar.
      Object.assign(boxes, { list: { left: 280, width: 1000 }, "chip-wrap": { left: 800, width: 20 }, "chip-card": { left: 0, width: 480 } });
      let view = draw();
      expect(await cardOf(view)).toEqual({ left: "-460px", room: "984px" });
      view.unmount();
      Object.assign(boxes, { "chip-wrap": { left: 700, width: 20 }, list: { left: 280, width: 620 } });
      view = draw();
      expect(await cardOf(view)).toEqual({ left: "-412px", room: "604px" });
      view.unmount();
      // A chip in the left half: the card starts at the chip.
      Object.assign(boxes, { "chip-wrap": { left: 300, width: 20 } });
      view = draw();
      expect(await cardOf(view)).toEqual({ left: "0px", room: "604px" });
      view.unmount();
      // A phone: the card is as wide as the room, and stands inside the screen wherever its chip is.
      Object.assign(boxes, { list: { left: 0, width: 375 }, "chip-wrap": { left: 200, width: 20 }, "chip-card": { left: 0, width: 300 } });
      view = draw();
      expect(await cardOf(view)).toEqual({ left: "-192px", room: "359px" });
      view.unmount();
      Object.assign(boxes, { "chip-card": { left: 0, width: 480 } });
      view = draw();
      expect(await cardOf(view)).toEqual({ left: "-192px", room: "359px" });
      view.unmount();
      // A chip in the left half of that phone: the card would pass the right edge, and is moved back inside.
      Object.assign(boxes, { "chip-wrap": { left: 100, width: 20 } });
      view = draw();
      expect(await cardOf(view)).toEqual({ left: "-92px", room: "359px" });
    } finally {
      rect.mockRestore();
    }
  });

  it("puts an open card in its place again: when its lines arrive, when the list or the window changes width, and when more text moves its chip", async () => {
    const user = userEvent.setup();
    const boxes: Record<string, { left: number; width: number }> = {};
    const rect = vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      const { left, width } = boxes[this.className.split(" ")[0]] ?? { left: 0, width: 0 };
      return { left, right: left + width, width, top: 0, bottom: 0, height: 0, x: left, y: 0, toJSON: () => ({}) };
    });
    // jsdom has no ResizeObserver: this one keeps what it was asked to watch, and the test tells it of a change.
    const watchers: Array<{ changed: () => void; watched: Element[] }> = [];
    vi.stubGlobal("ResizeObserver", class {
      watched: Element[] = [];
      constructor(public changed: () => void) { watchers.push(this); }
      observe(element: Element) { this.watched.push(element); }
      disconnect() { this.watched = []; }
    });
    // The cited lines come when the test says so.
    let arrive = () => {};
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((resolve) => {
      arrive = () => resolve(Response.json({ document: { id: "doc_1", name: "note.txt" }, version: "v1", lines: [{ n: 2, text: "The door code changed to 4471." }], truncated: false }));
    })));
    const draw = (text: string) => <div className="list" style={{ overflowY: "auto" }}><MarkdownMessage citations={[chip(1, 2)]} complete={false}>{text}</MarkdownMessage></div>;
    const placeOf = (card: HTMLElement) => ({ left: card.style.left, room: card.style.getPropertyValue("--chip-room") });
    try {
      // The card opens with "Loading…": narrow, and it ends at the right edge of its chip.
      Object.assign(boxes, { list: { left: 280, width: 1000 }, "chip-wrap": { left: 800, width: 20 }, "chip-card": { left: 0, width: 85 } });
      const view = render(draw("The code is 4471⟦1⟧."));
      await user.click(screen.getByRole("button", { name: "Sources: note.txt, line 2" }));
      const card = view.container.querySelector<HTMLElement>(".chip-card")!;
      expect(placeOf(card)).toEqual({ left: "-65px", room: "984px" });
      const watcher = watchers.find((each) => each.watched.includes(card))!;
      expect(watcher.watched).toEqual([card, view.container.querySelector(".list")]);
      // The cited lines arrive and the card grows: it is in its place in the draw that shows them,
      // before the browser has said anything of its size.
      boxes["chip-card"] = { left: 0, width: 480 };
      arrive();
      await screen.findByText("The door code changed to 4471.");
      expect(placeOf(card)).toEqual({ left: "-460px", room: "984px" });
      // The card changes size by itself (a line of it wraps another way): the browser tells.
      boxes["chip-card"] = { left: 0, width: 440 };
      watcher.changed();
      expect(placeOf(card)).toEqual({ left: "-420px", room: "984px" });
      boxes["chip-card"] = { left: 0, width: 480 };
      // The list gets narrower, and the line wraps so that the chip stands elsewhere.
      Object.assign(boxes, { list: { left: 280, width: 620 }, "chip-wrap": { left: 700, width: 20 } });
      watcher.changed();
      expect(placeOf(card)).toEqual({ left: "-412px", room: "604px" });
      // The window changes size.
      Object.assign(boxes, { list: { left: 280, width: 1000 } });
      fireEvent(window, new Event("resize"));
      expect(placeOf(card)).toEqual({ left: "0px", room: "984px" });
      // More text arrives, and the chip is drawn further right: no size changed, so only the draw itself tells.
      boxes["chip-wrap"] = { left: 1000, width: 20 };
      view.rerender(draw("A longer start. The code is 4471⟦1⟧."));
      expect(placeOf(view.container.querySelector<HTMLElement>(".chip-card")!)).toEqual({ left: "-460px", room: "984px" });
      // A closed card is watched no more.
      await user.keyboard("{Escape}");
      expect(view.container.querySelector(".chip-card")).toBeNull();
      expect(watcher.watched).toEqual([]);
      // And the window tells it nothing more.
      boxes["chip-wrap"] = { left: 300, width: 20 };
      fireEvent(window, new Event("resize"));
      expect(placeOf(card)).toEqual({ left: "-460px", room: "984px" });
    } finally {
      rect.mockRestore();
    }
  });

  it("puts a card in its place in the very draw that shows its lines: not while drawing, and not a moment later", async () => {
    const user = userEvent.setup();
    // The card's box follows what the card holds: narrow with "Loading…", wide with its lines.
    const boxes: Record<string, { left: number; width: number }> = { list: { left: 280, width: 1000 }, "chip-wrap": { left: 800, width: 20 } };
    const rect = vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      const name = this.className.split(" ")[0]!;
      const { left, width } = name === "chip-card" ? { left: 0, width: this.querySelector(".chip-lines") ? 480 : 85 } : boxes[name] ?? { left: 0, width: 0 };
      return { left, right: left + width, width, top: 0, bottom: 0, height: 0, x: left, y: 0, toJSON: () => ({}) };
    });
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
    // The cited lines come when the test says so, with no wait of the answer's own to read them.
    let arrive = () => {};
    const lines = { document: { id: "doc_1", name: "note.txt" }, version: "v1", lines: [{ n: 2, text: "The door code changed to 4471." }], truncated: false };
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((resolve) => {
      arrive = () => resolve({ ok: true, status: 200, headers: new Headers(), json: async () => lines } as Response);
    })));
    // A component of the test's own, drawn after the answer. Its layout effect runs in the draw itself:
    // after the answer's layout effects, and before any later effect, timer or microtask.
    const seen: string[] = [];
    function AfterTheAnswer({ draw }: { draw: number }) {
      useLayoutEffect(() => {
        const card = document.querySelector<HTMLElement>(".chip-card");
        if (card?.querySelector(".chip-lines")) seen.push(card.style.left);
      });
      return <span data-draw={draw} />;
    }
    // One element for the answer: React does not draw the chip again when only the test's component changes,
    // so the card is placed by the draw of its lines alone.
    const answer = <div className="list" style={{ overflowY: "auto" }}><MarkdownMessage citations={[chip(1, 2)]} complete={false}>{"The code is 4471⟦1⟧."}</MarkdownMessage></div>;
    try {
      const view = render(<>{answer}<AfterTheAnswer draw={0} /></>);
      await user.click(screen.getByRole("button", { name: "Sources: note.txt, line 2" }));
      const card = view.container.querySelector<HTMLElement>(".chip-card")!;
      expect(card.style.left).toBe("-65px");
      // The lines and the test's component are drawn in one draw.
      await act(async () => {
        arrive();
        await new Promise((done) => setTimeout(done, 0));
        view.rerender(<>{answer}<AfterTheAnswer draw={1} /></>);
      });
      expect(screen.getByText("The door code changed to 4471.")).toBeTruthy();
      expect(seen).toEqual(["-460px"]);
    } finally {
      rect.mockRestore();
    }
  });

  it("draws a Mermaid diagram only once the answer has ended: until then its source is a code block", async () => {
    vi.mocked(mermaid.render).mockClear().mockResolvedValue({ svg: "<svg data-drawn=\"yes\"></svg>", diagramType: "flowchart" });
    const diagram = "```mermaid\ngraph TD; A-->B;\n```";
    const view = render(<MarkdownMessage complete={false}>{diagram}</MarkdownMessage>);
    expect(view.container.querySelector("pre")?.textContent).toContain("graph TD; A-->B;");
    expect(mermaid.render).not.toHaveBeenCalled();
    view.rerender(<MarkdownMessage>{diagram}</MarkdownMessage>);
    await waitFor(() => expect(view.container.querySelector("[data-drawn]")).not.toBeNull());
    expect(mermaid.render).toHaveBeenCalledTimes(1);
    expect(view.container.querySelector("pre")).toBeNull();
  });

  it("lists a place without words by its chip alone, and only a citation of the file itself as the whole file", async () => {
    const user = userEvent.setup();
    // A citation of the file alone, as the library gives it (0.99.19): lines 0 to 0, and `whole`.
    const whole: AnswerChip = { anchor: { ...chip(1, 1).anchor, sources: ["doc_1:0-0"] }, sources: [{ ...chip(1, 1).sources[0], key: "doc_1:0-0", from: 0, to: 0, whole: true, locators: [] }] };
    const noWords: AnswerChip = { anchor: { ...chip(2, 7).anchor, sources: ["doc_1:7-7"] }, sources: [{ ...chip(2, 7).sources[0], locators: [] }] };
    const { container } = render(<MarkdownMessage citations={[whole, noWords]}>{"All of it⟦1⟧ and one place⟦2⟧."}</MarkdownMessage>);
    await user.click(screen.getByText("Sources (1)"));
    const places = [...container.querySelectorAll(".chip-sources ul ul li")].map((item) => item.textContent?.trim());
    expect(places).toEqual(["1 the whole file", "2"]);
  });
});
