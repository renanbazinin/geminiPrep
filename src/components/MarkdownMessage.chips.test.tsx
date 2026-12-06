// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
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

  it("a token whose chip is not known yet shows its number, and text with no token is as before", () => {
    const { container } = render(<MarkdownMessage citations={[]} complete={false}>{"Still writing⟦3⟧"}</MarkdownMessage>);
    expect(screen.getByRole("button", { name: "Sources: 3" }).textContent).toBe("3");
    expect(container.querySelector(".chip-sources")).toBeNull();
    const plain = render(<MarkdownMessage>{"No chips here."}</MarkdownMessage>);
    expect(plain.container.querySelector(".chip")).toBeNull();
  });

  it("opens a card with the file, the place and the cited lines from the preview route", async () => {
    const asked: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      asked.push(String(input));
      return Response.json({ document: { id: "doc_1", name: "note.txt" }, version: "v1", lines: [{ n: 2, text: "The door code changed to 4471." }], truncated: false });
    }));
    render(<MarkdownMessage citations={[chip(1, 2)]} language="he">{"הקוד הוא 4471⟦1⟧."}</MarkdownMessage>);
    fireEvent.click(screen.getByRole("button", { name: "מקורות: note.txt, שורה 2" }));
    expect(await screen.findByText("The door code changed to 4471.")).toBeTruthy();
    expect(screen.getByRole("tooltip").textContent).toContain("note.txt");
    expect(asked).toEqual(["/api/documents/doc_1/lines?from=2&to=2&version=v1"]);
  });
});
