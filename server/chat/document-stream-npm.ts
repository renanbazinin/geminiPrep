import type { Response } from "express";
import type { AskEvent, LargeFiles } from "llm-large-files";
import { askGemini, GeminiRequestError, type GeminiContent } from "llm-large-files/gemini";
import type { ChatStreamEvent, ChatStreamRequest, LargeFilesEvent } from "../../shared/contracts.js";
import { gemini4OutputTokens, isGemini4Model } from "../../shared/gemini-4.js";
import { resolveLargeFilesSettings } from "../documents/config.js";
import { toGenerateContentUrl } from "../special-group/model-loop.js";
import { getVertexAccessToken } from "../vertex-auth.js";
import { createUpstreamRequest, describeUpstreamRequest } from "./upstream.js";

type UpstreamBody = {
  contents: GeminiContent[];
  systemInstruction?: { parts?: Array<{ text?: string }> };
  generationConfig?: Record<string, unknown>;
  tools?: unknown;
  toolConfig?: unknown;
};

function documentIds(request: ChatStreamRequest): string[] {
  return request.messages.flatMap((message) => (message.files ?? [])
    .flatMap((file) => (file.kind === "document" ? [file.documentId] : [])));
}

/**
 * Takes the document references out of the history. askGemini puts each file's text or card at the
 * start of the first user message, where it stays as the conversation grows (so Gemini's prompt
 * cache can reuse it). A file attached in a later message leaves a short note where it was.
 */
export function withoutDocuments(request: ChatStreamRequest): ChatStreamRequest {
  const first = request.messages.findIndex((message) => message.role === "user");
  return {
    ...request,
    messages: request.messages.map((message, index) => {
      const documents = (message.files ?? []).filter((file) => file.kind === "document");
      if (documents.length === 0) return message;
      const rest = (message.files ?? []).filter((file) => file.kind !== "document");
      const notes = index === first ? [] : documents.map((file) => `(Attached file: ${file.name}. Its text or summary card is at the start of this conversation.)`);
      return {
        role: message.role,
        content: [message.content, ...notes].filter((text) => text.trim()).join("\n\n"),
        ...(rest.length ? { files: rest } : {}),
      };
    }),
  };
}

/**
 * The history as the model reads it: an earlier answer about files goes back as the model wrote it
 * (`modelText`, with its citation marks), not as the page showed it (with tokens where its chips
 * stand). A model that reads its own answers without their marks stops writing marks.
 */
export function withModelText(request: ChatStreamRequest): ChatStreamRequest {
  return { ...request, messages: request.messages.map(({ modelText, ...message }) => (message.role === "assistant" && typeof modelText === "string" && modelText ? { ...message, content: modelText } : message)) };
}

/** How often a quiet stream gets a comment, so that a proxy does not close it during a long whole-file read. */
const KEEP_ALIVE_MS = 15_000;

/**
 * An event of askGemini as the browser gets it (`largeFiles`), or undefined for one it does not
 * get. `text` is left out: the answer comes in `delta`. The result of `run.finish`, and the partial
 * result of `run.error`, keep only what the page shows: not the tool rounds (they hold the text of
 * the documents), the plan's documents, the budget or the provider's usage object. A tool result
 * is never sent (eventResults is off; it is dropped here too, should it come).
 */
export function largeFilesEventOf(event: AskEvent): LargeFilesEvent | undefined {
  switch (event.type) {
    case "text":
      return undefined;
    case "run.finish": {
      const { answered, finishReason, blockReason, steps, evidence, turns, usage, anchors, sources, modelText } = event.result;
      return {
        ...event,
        result: {
          answered,
          ...(finishReason === undefined ? {} : { finishReason }),
          ...(blockReason === undefined ? {} : { blockReason }),
          steps,
          evidence,
          turns,
          usage,
          // The chips and what they open, without the quotes (text of the files), and the model's own text for the history.
          ...(anchors?.length ? { anchors } : {}),
          ...(sources?.length ? { sources: sources.map(({ quote: _quote, ...source }) => source) } : {}),
          ...(answered && typeof modelText === "string" ? { modelText } : {}),
        },
      };
    }
    case "run.error": {
      const { partial, ...rest } = event;
      return partial ? { ...rest, partial: { steps: partial.steps, evidence: partial.evidence, usage: partial.usage } } : rest;
    }
    case "tool.end": {
      const { result: _result, ...rest } = event;
      return rest;
    }
    default:
      return event;
  }
}

/**
 * The npm engine's tool loop: llm-large-files' askGemini, streamed to the browser with the same
 * events as the original loop (meta, activity, step, delta, done, error), and beside them the
 * library's own typed events (`largeFiles`), for a page that shows each tool call as it goes.
 */
export async function streamWithPackage(options: {
  request: ChatStreamRequest;
  project: string | null;
  response: Response;
  files: LargeFiles;
  /** Budget fields for this question in place of the library's (the user's token threshold, see `requestBudget`). */
  budget?: { inlineTokens: number };
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
}): Promise<void> {
  const { project, response, files, budget, signal, fetchImpl = fetch } = options;
  // Tool calling runs on Generate Content, whichever chat API is selected.
  const { interactions: _i, interactionProject: _p, previousInteractionId: _id, cachedContent: _c, ...request } = options.request;
  const startedMs = Date.now();
  const vertexToken = request.provider === "vertex" ? await getVertexAccessToken() : undefined;
  const upstream = createUpstreamRequest({ request: withoutDocuments(withModelText(request)), project, vertexToken, geminiApiKey: process.env.GEMINI_API_KEY });
  const headers = upstream.init.headers as Record<string, string>;
  const body = JSON.parse(upstream.init.body as string) as UpstreamBody;
  // Only the document tools, which askGemini declares: an image or diagram specialist could not see what they found.
  delete body.tools;
  delete body.toolConfig;
  // A message that was only a file has an empty text part, which Gemini refuses. In the first user
  // message askGemini puts the text of the files in its place; a later one holds the note above.
  const first = body.contents.find((content) => content.role === "user");
  if (first) first.parts = first.parts.filter((part) => !(Object.keys(part).length === 1 && typeof part.text === "string" && !part.text.trim()));

  const send = (event: ChatStreamEvent) => {
    if (!signal?.aborted && !response.writableEnded) response.write(`event: ${event.event}\ndata: ${JSON.stringify(event.data)}\n\n`);
  };
  response.status(200).set({
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    // nginx and the like would otherwise hold the events back until the answer is done.
    "X-Accel-Buffering": "no",
  });
  response.flushHeaders();
  send({ event: "meta", data: {
    api: "generateContent",
    provider: request.provider,
    model: request.model,
    ...(request.region ? { region: request.region } : {}),
    startedAt: new Date(startedMs).toISOString(),
    providerRequest: describeUpstreamRequest({ url: upstream.url, init: { ...upstream.init, body: JSON.stringify(body) } }),
  } });

  const settings = resolveLargeFilesSettings();
  // LARGE_FILES_EXPLORER_MODEL: a second model does the searching and reading, and the model
  // picked in the chat writes the answer. It is reached the way the picked model is: the same
  // provider, region and credentials. Naming the picked model itself is naming none.
  const explorerModel = settings.explorerModel && settings.explorerModel !== request.model ? settings.explorerModel : undefined;
  const explorer = explorerModel
    ? createUpstreamRequest({ request: { ...request, model: explorerModel, messages: [] }, project, vertexToken, geminiApiKey: process.env.GEMINI_API_KEY })
    : undefined;
  // Its settings are the chat's, worked out for that model (Gemini 4 takes no temperature, for one).
  const explorerConfig = explorer ? (JSON.parse(explorer.init.body as string) as UpstreamBody).generationConfig : undefined;
  // Gemini 2.5 refuses a thinking level: HTTP 400, "thinking_level is not supported by this model".
  const explorerTakesNoLevel = explorerModel !== undefined && /^gemini-2\./.test(explorerModel);
  if (explorerConfig && explorerTakesNoLevel) delete explorerConfig.thinkingConfig;
  // A whole file is read in parts by the explorer when there is one, so those settings are for it.
  const gemini4 = isGemini4Model(explorerModel ?? request.model);
  let textCharacters = 0;
  let deltaCount = 0;
  let firstTokenMs: number | undefined;
  // A whole-file read can send nothing for minutes. An SSE comment, which every client skips, keeps
  // the connection open meanwhile.
  const keepAlive = setInterval(() => {
    if (!signal?.aborted && !response.writableEnded) response.write(": keep-alive\n\n");
  }, KEEP_ALIVE_MS);
  keepAlive.unref();
  try {
    const result = await askGemini({
      files,
      endpoint: {
        url: toGenerateContentUrl(upstream.url),
        streamUrl: upstream.url,
        // Asked for with every request since 0.5.0: a whole-file read can outlast a Vertex token.
        headers: request.provider === "vertex" ? async () => ({ ...headers, Authorization: `Bearer ${await getVertexAccessToken()}` }) : headers,
        ...(explorer ? { explorerUrl: toGenerateContentUrl(explorer.url) } : {}),
      },
      documentIds: documentIds(request),
      contents: body.contents,
      // For a page that draws chips, each citation mark leaves the text and a token, ⟦1⟧, stands
      // where it was. Any other page gets each citation in words, "(app.log L250)": it would show a token as text.
      citationMarkers: request.citationChips ? "token" : "keep",
      system: body.systemInstruction?.parts?.map((part) => part.text ?? "").join("\n") || undefined,
      ...(body.generationConfig ? { generationConfig: body.generationConfig } : {}),
      ...(explorerConfig ? { explorerGenerationConfig: explorerConfig } : {}),
      // The most requests for one answer, the last of them without tools.
      maxToolTurns: settings.maxToolTurns,
      ...(budget ? { budget } : {}),
      // view_pages: the model asks for pages of a kept PDF and gets them as a small PDF.
      viewPages: settings.keepPdfs,
      toolFilePlacement: settings.pagePlacement,
      analysisConfig: (maxOutputTokens) => ({
        ...(gemini4 ? {} : { temperature: 0.2 }),
        maxOutputTokens: gemini4 ? gemini4OutputTokens(maxOutputTokens) : maxOutputTokens,
        ...(request.thinkingLevel && !explorerTakesNoLevel ? { thinkingConfig: { thinkingLevel: "low" } } : {}),
      }),
      onText: (text) => {
        deltaCount++;
        firstTokenMs ??= Date.now() - startedMs;
        textCharacters += text.length;
        send({ event: "delta", data: { text } });
      },
      onActivity: (text) => send({ event: "activity", data: { text } }),
      onStep: (text) => send({ event: "step", data: { text } }),
      onEvent: (event) => {
        // Two notices say how the text itself was shown, and are no note for the user. A page that
        // sends no `citationChips` is one from before them: it would show each as a note over the answer.
        if (!request.citationChips && event.type === "notice" && (event.code === "remark" || event.code === "citations_only")) return;
        const data = largeFilesEventOf(event);
        if (data) send({ event: "largeFiles", data });
      },
      fetch: fetchImpl,
      ...(signal ? { signal } : {}),
    });
    if (process.env.LARGE_FILES_DEBUG === "1") {
      console.log(`[large-files npm] turns=${result.turns} steps=${result.steps.length} text=${result.text.length} finish=${result.finishReason ?? "?"}${explorerModel ? ` explorer=${explorerModel}` : ""} usage=${JSON.stringify(result.usage)}`);
    }
    // No answer: the prompt was blocked, or the last turn came back empty. Text from before a tool
    // call ("Let me check…") may already be on screen; it is not the answer.
    if (!result.answered) {
      const reason = result.blockReason
        ? `The request was blocked (${result.blockReason}).`
        : `The model finished without an answer${result.finishReason ? ` (${result.finishReason})` : ""}. Try asking more specifically.`;
      send({ event: "delta", data: { text: `${result.text.trim() ? "\n\n" : ""}${reason}` } });
    }
    send({ event: "done", data: {
      ...(result.finishReason ? { finishReason: result.finishReason } : {}),
      // Gemini's own usageMetadata of the last response, as before llm-large-files 0.5.0, where
      // result.usage became the total of the whole question (requests, inputTokens, byModel, …).
      ...(result.lastUsage ? { usage: result.lastUsage } : {}),
      providerStatus: 200,
      finishedAt: new Date().toISOString(),
      durationMs: Date.now() - startedMs,
      ...(firstTokenMs === undefined ? {} : { timeToFirstTokenMs: firstTokenMs }),
      chunkCount: deltaCount,
      textCharacters,
    } });
  } catch (error) {
    if (signal?.aborted) throw error;
    send({ event: "error", data: {
      message: error instanceof Error ? error.message : String(error),
      // Status 0 is a connection that failed (since 0.5.0), not an HTTP status to show.
      ...(error instanceof GeminiRequestError && error.status > 0 ? { status: error.status } : {}),
      finishedAt: new Date().toISOString(),
      durationMs: Date.now() - startedMs,
    } });
  } finally {
    clearInterval(keepAlive);
  }
  response.end();
}
