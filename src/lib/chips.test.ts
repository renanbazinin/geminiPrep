import { describe, expect, it } from "vitest";
import type { AnswerChip } from "../../shared/contracts";
import { answerForHistory, awayFromAddresses, chipLanguage, textToCopy, withoutTokens } from "./chips";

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
    expect(answerForHistory({ role: "assistant", content: " \n", citations: [], modelText: " \n" })).toEqual({ content: "" });
  });

  it("sends chips with only punctuation around them in words too, never as a lone full stop or dashes", () => {
    expect(answerForHistory({ role: "assistant", content: "⟦1⟧.", citations: [chip(1, 250)], modelText: "[[app.log:L250]]." }))
      .toEqual({ content: "(app.log, line 250).", modelText: "[[app.log:L250]]." });
    expect(answerForHistory({ role: "assistant", content: "- ⟦1⟧\n- ⟦2⟧", citations: [chip(1, 250), chip(2, 500)], modelText: "- [[app.log:L250]]\n- [[app.log:L500]]" }))
      .toEqual({ content: "- (app.log, line 250)\n- (app.log, line 500)", modelText: "- [[app.log:L250]]\n- [[app.log:L500]]" });
    // The number or the letter of a list's item is no word of the answer: a numbered list of chips goes in words too.
    expect(answerForHistory({ role: "assistant", content: "1.⟦1⟧\n2.⟦2⟧", citations: [chip(1, 250), chip(2, 500)], modelText: "1. [[app.log:L250]]\n2. [[app.log:L500]]" }).content)
      .toBe("1. (app.log, line 250)\n2. (app.log, line 500)");
    expect(answerForHistory({ role: "assistant", content: "a)⟦1⟧\n b)⟦2⟧", citations: [chip(1, 250), chip(2, 500)] }).content)
      .toBe("a) (app.log, line 250)\n b) (app.log, line 500)");
    // Also past the ninth item, and with the letters and digits of any script.
    expect(answerForHistory({ role: "assistant", content: "9.⟦1⟧\n10.⟦2⟧", citations: [chip(1, 250), chip(2, 500)] }).content)
      .toBe("9. (app.log, line 250)\n10. (app.log, line 500)");
    expect(answerForHistory({ role: "assistant", content: "א.⟦1⟧\nב.⟦2⟧", citations: [chip(1, 250), chip(2, 500)] }).content)
      .toBe("א. (app.log, line 250)\nב. (app.log, line 500)");
    // A symbol is kept beside the words of its chip.
    expect(answerForHistory({ role: "assistant", content: "✅⟦1⟧", citations: [chip(1, 250)] }).content).toBe("✅ (app.log, line 250)");
    // A text with a letter or a digit that is no item's mark is an answer in its own words: only the tokens leave it.
    expect(answerForHistory({ role: "assistant", content: "42⟦1⟧", citations: [chip(1, 250)], modelText: "42 [[app.log:L250]]" }))
      .toEqual({ content: "42", modelText: "42 [[app.log:L250]]" });
    expect(answerForHistory({ role: "assistant", content: "1.5⟦1⟧", citations: [chip(1, 250)] }).content).toBe("1.5");
    // An item's mark is one number or one letter at the start of a line: a word and an abbreviation are none.
    expect(answerForHistory({ role: "assistant", content: "Yes.⟦1⟧", citations: [chip(1, 250)] }).content).toBe("Yes.");
    expect(answerForHistory({ role: "assistant", content: "p.m.⟦1⟧", citations: [chip(1, 250)] }).content).toBe("p.m.");
    // An answer that is one number and a full stop reads as an item's mark: it goes with its source in words, and whole.
    expect(answerForHistory({ role: "assistant", content: "20⟦1⟧.", citations: [chip(1, 250)] }).content).toBe("20 (app.log, line 250).");
    expect(answerForHistory({ role: "assistant", content: "1. Restart the pool⟦1⟧\n2. Watch it⟦2⟧", citations: [chip(1, 250), chip(2, 500)] }).content)
      .toBe("1. Restart the pool\n2. Watch it");
  });

  it("sends a chip that has no words as a citation, where it stood, and keeps what stands around it", () => {
    // The model named no file where two were in the chat: the chip is known, and the library has no name for its source.
    const nameless: AnswerChip = { anchor: { ...chip(1, 300).anchor, status: "ambiguous" }, sources: [{ ...chip(1, 300).sources[0], name: "", locators: [{ kind: "document" }] }] };
    expect(textToCopy("⟦1⟧", [nameless], "en")).toBe("");
    expect(answerForHistory({ role: "assistant", content: "⟦1⟧", citations: [nameless], modelText: "[[L300]]" })).toEqual({ content: "(a citation)", modelText: "[[L300]]" });
    expect(answerForHistory({ role: "assistant", content: "⟦1⟧.", citations: [nameless], modelText: "[[L300]]." })).toEqual({ content: "(a citation).", modelText: "[[L300]]." });
    // A symbol was the answer: it stays. And a chip with words beside one without keeps its own.
    expect(answerForHistory({ role: "assistant", content: "✅⟦1⟧", citations: [nameless], modelText: "✅ [[L300]]" })).toEqual({ content: "✅ (a citation)", modelText: "✅ [[L300]]" });
    expect(answerForHistory({ role: "assistant", content: "⟦1⟧,⟦2⟧.", citations: [nameless, chip(2, 600)] }).content).toBe("(a citation), (app.log, line 600).");
    // The page's Copy button gives such a chip no words, as before.
    expect(textToCopy("✅⟦1⟧", [nameless], "en")).toBe("✅");
  });

  it("puts a space before a token that follows a bare address, and nowhere else", () => {
    // Markdown would take the punctuation, the closing of the bold and the token into the address.
    expect(awayFromAddresses("It posts to https://api.example.com/v1/pay⟦1⟧.")).toBe("It posts to https://api.example.com/v1/pay ⟦1⟧.");
    expect(awayFromAddresses("POST https://api.example.com/v1/pay.⟦1⟧ Next.")).toBe("POST https://api.example.com/v1/pay. ⟦1⟧ Next.");
    expect(awayFromAddresses("(see www.example.com/runbook)⟦1⟧⟦2⟧.")).toBe("(see www.example.com/runbook) ⟦1⟧⟦2⟧.");
    expect(awayFromAddresses("**HTTPS://api.example.com/v1/pay**⟦1⟧,⟦2⟧")).toBe("**HTTPS://api.example.com/v1/pay** ⟦1⟧,⟦2⟧");
    // Every other text is given as it is: after a space, after words, in a link's own text.
    for (const text of [SHOWN, "See https://example.com/a ⟦1⟧ and [the guide⟦2⟧](https://example.com/guide).", "The code is **4471**⟦1⟧\n⟦2⟧ next", "No chips at https://example.com/a."]) {
      expect(awayFromAddresses(text)).toBe(text);
    }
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
