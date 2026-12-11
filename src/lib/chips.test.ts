import { describe, expect, it } from "vitest";
import type { AnswerChip } from "../../shared/contracts";
import { answerForHistory, chipLanguage, textToCopy, withoutTokens } from "./chips";

const chip = (label: number, line: number): AnswerChip => ({
  anchor: { at: 0, requestId: "req_1", sources: [`doc_1:${line}-${line}`], status: "resolved", label, kind: "removed" },
  sources: [{
    key: `doc_1:${line}-${line}`, documentId: "doc_1", name: "app.log", version: "v1", textVersion: 1, from: line, to: line, form: "line",
    lines: [line, line], locators: [{ kind: "line", line }], basis: "text", shown: true, seen: "shown",
  }],
});

const SHOWN = "There were 20 deadlocks, the first at tx 250⟦1⟧ and the second at tx 500⟦2⟧.";
const WRITTEN = "There were 20 deadlocks, the first at tx 250 [[app.log:L250]] and the second at tx 500 [[app.log:L500]].";

describe("an answer about files outside the page", () => {
  it("takes the tokens out of a text, and leaves a text without tokens as it is", () => {
    expect(withoutTokens(SHOWN)).toBe("There were 20 deadlocks, the first at tx 250 and the second at tx 500.");
    expect(withoutTokens("No chips here.")).toBe("No chips here.");
  });

  it("copies a chip as its source in words, and a token with no chip as nothing", () => {
    expect(textToCopy(SHOWN, [chip(1, 250), chip(2, 500)], "en")).toBe("There were 20 deadlocks, the first at tx 250 (app.log, line 250) and the second at tx 500 (app.log, line 500).");
    expect(textToCopy("הראשון ב-250⟦1⟧.", [chip(1, 250)], "he")).toBe("הראשון ב-250 (app.log, שורה 250).");
    expect(textToCopy("Still writing⟦3⟧", [], "en")).toBe("Still writing");
    // One space before the words, and none where they open the text or a line, or follow a space.
    expect(textToCopy("⟦1⟧ was the first.\n⟦2⟧ was the second, see ⟦1⟧⟦2⟧.", [chip(1, 250), chip(2, 500)], "en"))
      .toBe("(app.log, line 250) was the first.\n(app.log, line 500) was the second, see (app.log, line 250) (app.log, line 500).");
  });

  it("sends an answer about files without tokens, and the model's own text beside it", () => {
    expect(answerForHistory({ role: "assistant", content: SHOWN, citations: [chip(1, 250), chip(2, 500)], modelText: WRITTEN }))
      .toEqual({ content: "There were 20 deadlocks, the first at tx 250 and the second at tx 500.", modelText: WRITTEN });
  });

  it("sends a stopped answer, which has no text of the model's own, without its tokens", () => {
    // Stopped after the first chip came, and once more between a token and its citation event.
    expect(answerForHistory({ role: "assistant", content: "There were 20 deadlocks, the first at tx 250⟦1⟧ and the", citations: [chip(1, 250)] }))
      .toEqual({ content: "There were 20 deadlocks, the first at tx 250 and the" });
    expect(answerForHistory({ role: "assistant", content: "The first at tx 250⟦1⟧", citations: [] })).toEqual({ content: "The first at tx 250" });
  });

  it("sends an answer that was only chips as its sources in words, never as an empty text", () => {
    // The model answered with citation marks and nothing else: the page shows chips alone.
    expect(answerForHistory({ role: "assistant", content: "⟦1⟧", citations: [chip(1, 250)], modelText: "[[app.log:L250]]" }))
      .toEqual({ content: "(app.log, line 250)", modelText: "[[app.log:L250]]" });
    expect(answerForHistory({ role: "assistant", content: "⟦1⟧ ⟦2⟧\n", citations: [chip(1, 250), chip(2, 500)], modelText: "[[app.log:L250]] [[app.log:L500]]\n" }))
      .toEqual({ content: "(app.log, line 250) (app.log, line 500)", modelText: "[[app.log:L250]] [[app.log:L500]]\n" });
    // Stopped before the chip of its only token came: nothing to send, and the caller leaves the message out.
    expect(answerForHistory({ role: "assistant", content: "⟦1⟧", citations: [] })).toEqual({ content: "" });
  });

  it("leaves every other message as it is, such characters included", () => {
    const plain = "In this paper ⟦7⟧ is the meaning of term 7.";
    expect(answerForHistory({ role: "assistant", content: plain })).toEqual({ content: plain });
    expect(answerForHistory({ role: "user", content: plain, citations: [] })).toEqual({ content: plain });
    // Never the model's own text of a message that is no answer about files.
    expect(answerForHistory({ role: "assistant", content: plain, modelText: "other" })).toEqual({ content: plain });
  });

  it("words a card in Hebrew for Hebrew letters only", () => {
    expect(chipLanguage("הקוד הוא 4471")).toBe("he");
    expect(chipLanguage("The code is 4471")).toBe("en");
    expect(chipLanguage("الرمز هو 4471")).toBe("en");
  });
});
