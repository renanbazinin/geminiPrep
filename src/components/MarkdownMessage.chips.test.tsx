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

  it("a token whose chip is not known yet shows its number, with no list of sources", () => {
    const { container } = render(<MarkdownMessage citations={[]} complete={false}>{"Still writing⟦3⟧"}</MarkdownMessage>);
    expect(screen.getByRole("button", { name: "Sources: 3" }).textContent).toBe("3");
    expect(container.querySelector(".chip-sources")).toBeNull();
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
});
