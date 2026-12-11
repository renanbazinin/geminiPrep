// An answer about files, outside the place it is drawn. On screen its text holds a token, ⟦1⟧, where
// each chip stands. The token is the page's own: no model reads it and no reader of a copied text
// knows it, so it never leaves the page as it is.
import { sourceCard, tokenPieces, type CitedSource } from "llm-large-files/client";
import type { AnswerChip, ChatMessage } from "../../shared/contracts";

export type ChipLanguage = "he" | "en";

type Chips = ReadonlyArray<{ anchor: AnswerChip["anchor"]; sources: CitedSource[] }>;

/** The words of a chip's card: Hebrew for an answer with Hebrew letters, English for every other. */
export function chipLanguage(text: string): ChipLanguage {
  return /[\u0590-\u05ff]/.test(text) ? "he" : "en";
}

/** The text without its tokens: nothing stands where a chip stood. */
export function withoutTokens(text: string): string {
  return tokenPieces(text).map((piece) => ("text" in piece ? piece.text : "")).join("");
}

/**
 * The text for the clipboard: each chip as its sources in words, "(app.log, line 250)", and a
 * token whose chip is not known as nothing. The words follow the text after one space, unless
 * they open the text or a line.
 */
export function textToCopy(text: string, citations: readonly AnswerChip[], language: ChipLanguage): string {
  let copied = "";
  for (const piece of tokenPieces(text, citations as Chips)) {
    if ("text" in piece) {
      copied += piece.text;
      continue;
    }
    const names = (piece.citation?.sources ?? []).map((source) => sourceCard(source, language).label).filter(Boolean);
    if (names.length) copied += `${copied === "" || /\s$/.test(copied) ? "" : " "}(${names.join("; ")})`;
  }
  return copied;
}

/**
 * An earlier message as the next request carries it. An answer about files (one that has
 * `citations`, even none yet) goes without its tokens in `content`, which is what every path of
 * the server sends to a model that reads no citation marks; `modelText`, the answer as the model
 * wrote it, goes beside it for the tool loop, which does. An answer that was stopped has no
 * `modelText`: it goes as its text without tokens.
 *
 * An answer that was only chips would be left with no text, which no request may carry: it goes
 * as its sources in words, "(app.log, line 250)". With no chip known either (it was stopped before
 * the first one came), its `content` is empty, and the caller leaves the message out.
 */
export function answerForHistory(message: Pick<ChatMessage, "role" | "content" | "citations" | "modelText">): { content: string; modelText?: string } {
  if (message.role !== "assistant" || message.citations === undefined) return { content: message.content };
  const text = withoutTokens(message.content);
  const content = text.trim() ? text : textToCopy(message.content, message.citations, "en").trim();
  return { content, ...(content && message.modelText ? { modelText: message.modelText } : {}) };
}
