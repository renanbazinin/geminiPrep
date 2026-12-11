// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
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

  it("leaves such characters as text in a message that is no answer about files, and in code", () => {
    const plain = render(<MarkdownMessage>{"In this paper ⟦7⟧ is the meaning of term 7."}</MarkdownMessage>);
    expect(plain.container.querySelector(".chip")).toBeNull();
    expect(plain.container.textContent).toBe("In this paper ⟦7⟧ is the meaning of term 7.");
    plain.unmount();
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

  it("opens and closes a card by taps: a finger opens none by passing, and a second tap or a tap elsewhere closes", async () => {
    const user = userEvent.setup();
    render(<><MarkdownMessage citations={[chip(1, 2), chip(2, 3)]}>{"The code is 4471⟦1⟧, the battery 60⟦2⟧."}</MarkdownMessage><p>elsewhere</p></>);
    const [one, two] = [screen.getByRole("button", { name: "Sources: note.txt, line 2" }), screen.getByRole("button", { name: "Sources: note.txt, line 3" })];
    const tap = (target: Element) => user.pointer({ keys: "[TouchA]", target });
    const open = () => [one, two].map((each) => each.getAttribute("aria-expanded")).join(" ");
    await tap(one);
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
