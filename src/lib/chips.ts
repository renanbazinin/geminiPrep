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

/** A token, as the library writes it: ⟦1⟧. */
const TOKEN = /\u27e6\d+\u27e7/g;
/** Where Markdown starts a link by itself, with no brackets around the address. */
const BARE_ADDRESS = /https?:\/\/|www\./i;
const said = (text: string) => /[\p{L}\p{N}]/u.test(text);

/**
 * The text for Markdown to read: a token that follows an address gets a space before it.
 *
 * Markdown takes every character up to the next space into a bare address, and decides only at
 * that space which closing punctuation is not part of it. The library puts a token right after
 * the text it belongs to, so "https://example.com/pay.⟦1⟧ Next" would be a link to "pay." and a
 * token inside it, and an address in bold would lose its bold. With the space Markdown reads the
 * address as it does with no citation there. Only a token that touches such a run of characters
 * gets one: everywhere else the text is given as it is.
 */
export function awayFromAddresses(text: string): string {
  let apart = "";
  let from = 0;
  for (const found of text.matchAll(TOKEN)) {
    const before = text.slice(from, found.index);
    let run = before.length;
    while (run > 0 && !/\s/.test(before[run - 1]!)) run -= 1;
    apart += before + (BARE_ADDRESS.test(before.slice(run)) ? " " : "") + found[0];
    from = found.index + found[0].length;
  }
  return apart + text.slice(from);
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
 * An answer that was only chips, with nothing around them but punctuation ("⟦1⟧." or a list of
 * chips), would be left with no words: an empty text, which no request may carry, or a lone full
 * stop. It goes as its sources in words, "(app.log, line 250).", and a chip that has no words (the
 * model named no file) as "(a citation)". The words are English whatever the answer's language:
 * they are for the model. With no chip known (the answer was stopped before the first one came)
 * the text goes as it is, and when that is empty the caller leaves the message out.
 */
export function answerForHistory(message: Pick<ChatMessage, "role" | "content" | "citations" | "modelText">): { content: string; modelText?: string } {
  if (message.role !== "assistant" || message.citations === undefined) return { content: message.content };
  const text = withoutTokens(message.content);
  const inWords = said(text) ? text : textToCopy(message.content, message.citations, "en").trim();
  const content = said(inWords) || message.citations.length === 0 ? inWords : "(a citation)";
  return { content, ...(content.trim() && message.modelText ? { modelText: message.modelText } : {}) };
}
