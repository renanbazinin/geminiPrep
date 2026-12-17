// PPTX Studio's API, and the download of decks the chat tools made.
//
// Mount before `express.json()`: a template arrives as the raw bytes of the pptx.
import express, { type ErrorRequestHandler, type NextFunction, type Request, type Response } from "express";
import {
  changeManifest,
  checkManifest,
  draftManifest,
  editManifest,
  patternVariants,
  prepareManifest,
  renderDeck,
  sampleDeck,
  storeKeys,
  type DeckSpec,
  type ManifestChange,
  type PreparedManifest,
  type Template,
} from "slotdeck";
import type { ProviderId } from "../../shared/contracts.js";
import type { DraftProgress, ManifestChangeOutcome, PreparedSummary, StudioModelChoice } from "../../shared/presentations.js";
import { resolveGeminiChatModels, resolveVertexChatModels, resolveVertexProject } from "../catalog.js";
import { resolvePresentationSettings } from "./config.js";
import { presentationModels } from "./models.js";
import { SlidePictures, type Picture } from "./previews.js";
import { TemplateError, displayName, isPublished, type StoredTemplate, type TemplateLibrary } from "./templates.js";

const PPTX_TYPE = "application/vnd.openxmlformats-officedocument.presentationml.presentation";
const MAX_CHANGES = 60;

/**
 * Sends a picture of a slide. It is drawn from a file somebody uploaded, so it is served as a
 * picture and nothing more: opened by itself in a tab, it may run no script and load nothing.
 */
function sendPicture(res: Response, picture: Picture | undefined): void {
  if (!picture) throw new TemplateError(404, "There is no picture of this slide.");
  res.setHeader("Content-Security-Policy", "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:");
  res.setHeader("X-Content-Type-Options", "nosniff");
  // Kept by the browser and asked about each time: a picture changes when the manifest does.
  res.setHeader("Cache-Control", "private, no-cache");
  res.type(picture.mimeType).send(picture.data);
}

/** The slide number of a picture's file name, such as "3.svg". */
function slideNumber(file: string): number {
  const number = Number(/^(\d{1,4})\.svg$/.exec(file)?.[1]);
  if (!Number.isInteger(number) || number < 1) throw new TemplateError(404, "There is no picture of this slide.");
  return number;
}

function headerText(value: string | string[] | undefined): string {
  const raw = Array.isArray(value) ? value[0] : value;
  if (!raw) return "";
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/** A file name a browser saves under, from a title in any language. */
export function downloadName(title: string, extension: string): string {
  const clean = title.replace(/[\\/:*?"<>|\x00-\x1f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 80);
  return `${clean || "presentation"}.${extension}`;
}

/** A path parameter as one string. */
function param(req: Request, name: string): string {
  const value = req.params[name];
  return typeof value === "string" ? value : "";
}

/**
 * Whether a manifest is fit to use: no error against its pptx, and its sample renders with the
 * fewest and the most items of every row. Worked out on the manifest as it is now, every time.
 */
export function fitToUse(template: Template, issues = checkManifest(template)): { fit: boolean; reason?: string } {
  const error = issues.find((issue) => issue.severity === "error");
  if (error) return { fit: false, reason: `${[error.pattern, error.slot].filter(Boolean).join(".") || "The manifest"} ${error.message}` };
  if (template.manifest.patterns.length === 0) return { fit: false, reason: "The template has no layouts yet." };
  try {
    for (const items of ["min", "max"] as const) {
      const { deck, assets } = sampleDeck(template, { items });
      renderDeck(template, deck, { assets, layout: "adaptive" });
    }
    return { fit: true };
  } catch (error) {
    return { fit: false, reason: `The sample deck does not render: ${error instanceof Error ? error.message : String(error)}` };
  }
}

function summaryOf(prepared: PreparedManifest): PreparedSummary {
  return {
    at: new Date().toISOString(),
    sound: prepared.sound,
    done: prepared.done.length,
    left: prepared.left,
    added: prepared.added,
    removed: prepared.removed,
    kept: prepared.kept,
  };
}

function attach(res: Response, filename: string): void {
  const ascii = filename.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  res.setHeader("Content-Disposition", `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`);
}

/** The model a studio action calls: one the chat could have picked, with the server's credentials. */
export function modelChoice(body: unknown): StudioModelChoice {
  const input = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  if (input.provider !== "vertex" && input.provider !== "gemini") throw new TemplateError(400, "provider must be either vertex or gemini.");
  const provider: ProviderId = input.provider;
  const models = provider === "vertex" ? resolveVertexChatModels() : resolveGeminiChatModels();
  if (typeof input.model !== "string" || !models.some((candidate) => candidate.id === input.model)) {
    throw new TemplateError(400, `Model ${String(input.model)} is not configured for ${provider}.`);
  }
  return { provider, model: input.model };
}

export function presentationRoutes(options: {
  library: TemplateLibrary;
  fetchImpl?: typeof fetch;
  /** Draws the pictures of slides. Defaults to Pagus, when PRESENTATIONS_PREVIEWS allows it. */
  pictures?: SlidePictures;
}) {
  const { library } = options;
  const pictures = options.pictures ?? new SlidePictures();
  /** Templates being prepared now. A second start for one of them is refused: a draft runs once. */
  const preparing = new Set<string>();
  const router = express.Router();
  const json = express.json({ limit: "2mb" });
  const run = (handler: (req: Request, res: Response) => Promise<void>) => (req: Request, res: Response, next: NextFunction) => {
    handler(req, res).catch(next);
  };
  const found = async (id: string | undefined): Promise<StoredTemplate> => {
    const stored = id ? await library.get(id) : undefined;
    if (!stored) throw new TemplateError(404, "This template is not on the server.");
    return stored;
  };
  const changeable = (stored: StoredTemplate): StoredTemplate => {
    if (stored.builtIn) throw new TemplateError(403, `"${displayName(stored)}" ships with the app and cannot be changed. Duplicate it and change the copy.`);
    return stored;
  };
  const models = (choice: StudioModelChoice) => presentationModels({
    ...choice,
    project: resolveVertexProject(null).project,
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
  });

  router.get("/templates", run(async (_req, res) => {
    const settings = resolvePresentationSettings();
    const templates = (await library.list()).map((stored) => library.summary(stored));
    res.json({ templates, defaultTemplate: settings.defaultTemplate, photos: settings.photos, pictures: await pictures.available() });
  }));

  router.post("/templates", express.raw({ type: () => true, limit: library.maxTemplateBytes }), run(async (req, res) => {
    const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    const sourceName = headerText(req.headers["x-file-name"]).trim();
    const name = headerText(req.headers["x-template-name"]).trim() || sourceName.replace(/\.pptx$/i, "");
    const stored = await library.create({
      name,
      bytes: new Uint8Array(body.buffer, body.byteOffset, body.byteLength),
      ...(sourceName ? { sourceName } : {}),
    });
    res.status(201).json(library.detail(stored));
  }));

  router.get("/templates/:id", run(async (req, res) => {
    res.json(library.detail(await found(param(req, "id"))));
  }));

  router.delete("/templates/:id", run(async (req, res) => {
    await found(param(req, "id"));
    await library.remove(param(req, "id"));
    res.json({ deleted: true });
  }));

  router.post("/templates/:id/duplicate", json, run(async (req, res) => {
    const name = typeof req.body?.name === "string" ? req.body.name : "";
    res.status(201).json(library.detail(await library.duplicate(param(req, "id"), name)));
  }));

  /**
   * Prepares a template in one step, which is what an upload leads to. A template without layouts
   * is drafted with a model once (one call about the deck, then one per slide, with the measured
   * shapes and no picture of a slide), then settled by slotdeck without a model: the suggestions
   * that are facts of the slides are taken, issues that have one answer are solved, and a short
   * summary is left for a person. A template that has layouts is never drafted again: only the
   * second half runs, and nothing a stored deck depends on is taken away. Nothing is published
   * here; a person publishes after reading the summary. Progress and the result are sent as
   * server-sent events, because a large template takes a minute or two.
   */
  const prepare = run(async (req, res) => {
    const stored = changeable(await found(param(req, "id")));
    const drafting = stored.template.manifest.patterns.length === 0;
    const choice = drafting ? modelChoice(req.body) : undefined;
    if (preparing.has(stored.id)) throw new TemplateError(409, "This template is being prepared already.");
    preparing.add(stored.id);
    const abort = new AbortController();
    res.on("close", () => abort.abort());
    res.status(200).set({ "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive" });
    res.flushHeaders();
    const send = (event: string, data: unknown) => {
      if (!abort.signal.aborted && !res.writableEnded) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };
    try {
      let manifest = stored.template.manifest;
      const patch: { skipped?: Array<{ slide: number; reason: string }>; draftedWith?: string } = {};
      if (choice) {
        const { llm, model } = models(choice);
        const total = library.inspect(stored).slides.length;
        send("progress", { done: 0, total, slide: 0 } satisfies DraftProgress);
        const draft = await draftManifest(stored.template.pkg, {
          llm,
          name: displayName(stored),
          onProgress: (event) => send("progress", event satisfies DraftProgress),
          signal: abort.signal,
        });
        if (draft.manifest.patterns.length === 0) throw new TemplateError(422, "No slide of this file could be made a layout.");
        manifest = draft.manifest;
        Object.assign(patch, { skipped: draft.skipped, draftedWith: model });
      }
      if (abort.signal.aborted) return;
      const icons = (await library.icons(stored)).length > 0;
      const prepared = prepareManifest({ ...stored.template, manifest }, {
        icons,
        // The chat plans with the adaptive layout (chat.ts), where an optional slot may be left out.
        layout: "adaptive",
        // A template in use keeps every layout stored decks were made with.
        remove: drafting,
        fields: stored.meta.fields ?? {},
      });
      // A manifest in use is replaced only by one that is no worse.
      const before = drafting ? { fit: false } : fitToUse(stored.template);
      const keep = drafting || prepared.sound || !before.fit;
      const saved = keep
        ? await library.saveManifest(stored.id, prepared.manifest, { ...patch, prepared: summaryOf(prepared) })
        : await library.saveMeta(stored.id, { prepared: summaryOf(prepared) });
      send("result", library.detail(saved));
    } catch (error) {
      if (!abort.signal.aborted) send("error", { message: error instanceof Error ? error.message : String(error) });
    } finally {
      preparing.delete(stored.id);
      res.end();
    }
  });
  router.post("/templates/:id/prepare", json, prepare);
  // The old name of the same operation: it drafts a template only once.
  router.post("/templates/:id/draft", json, prepare);

  /**
   * Lets the chat use a template. It is refused for a manifest that is not fit to use, worked out
   * again on the manifest as it is now: a summary from earlier says nothing about later changes.
   */
  router.post("/templates/:id/publish", json, run(async (req, res) => {
    const stored = changeable(await found(param(req, "id")));
    const check = fitToUse(stored.template, library.issues(stored));
    if (!check.fit) throw new TemplateError(409, `It cannot be published yet. ${check.reason}`);
    res.json(library.detail(isPublished(stored) ? stored : await library.saveMeta(stored.id, { published: true })));
  }));

  /** Changes made by hand in the studio. Each is checked against the pptx; what cannot work is refused. */
  router.post("/templates/:id/changes", json, run(async (req, res) => {
    const stored = changeable(await found(param(req, "id")));
    const changes: unknown = req.body?.changes;
    if (!Array.isArray(changes) || changes.length === 0 || changes.length > MAX_CHANGES
      || changes.some((change) => !change || typeof change !== "object" || typeof (change as { op?: unknown }).op !== "string")) {
      throw new TemplateError(400, `changes must be a list of 1 to ${MAX_CHANGES} operations.`);
    }
    const result = changeManifest(stored.template, changes as ManifestChange[]);
    const saved = result.applied.length > 0 ? await library.saveManifest(stored.id, result.manifest) : stored;
    res.json({
      template: library.detail(saved),
      applied: result.applied.map(({ index, message }) => ({ index, message })),
      rejected: result.rejected.map(({ index, reason }) => ({ index, reason })),
    } satisfies ManifestChangeOutcome);
  }));

  /** A change asked for in words. The model answers with the same operations, so the same checks apply. */
  router.post("/templates/:id/instruct", json, run(async (req, res) => {
    const stored = changeable(await found(param(req, "id")));
    const instruction = typeof req.body?.instruction === "string" ? req.body.instruction.trim() : "";
    if (!instruction) throw new TemplateError(400, "Say what to change.");
    if (instruction.length > 4_000) throw new TemplateError(400, "The instruction cannot exceed 4,000 characters.");
    if (stored.template.manifest.patterns.length === 0) throw new TemplateError(409, "This template has no layouts yet. Draft it first.");
    const { llm } = models(modelChoice(req.body));
    const abort = new AbortController();
    res.on("close", () => abort.abort());
    const result = await editManifest(stored.template, instruction, { llm, signal: abort.signal });
    const saved = result.applied.length > 0 ? await library.saveManifest(stored.id, result.manifest) : stored;
    res.json({
      template: library.detail(saved),
      applied: result.applied.map(({ index, message }) => ({ index, message })),
      rejected: result.rejected.map(({ index, reason }) => ({ index, reason })),
      ...(result.note ? { note: result.note } : {}),
    } satisfies ManifestChangeOutcome);
  }));

  /** Values for the texts that are the same on every slide of a deck. */
  router.put("/templates/:id/fields", json, run(async (req, res) => {
    const stored = changeable(await found(param(req, "id")));
    const input: unknown = req.body?.fields;
    if (!input || typeof input !== "object" || Array.isArray(input)) throw new TemplateError(400, "fields must be an object.");
    const fields: Record<string, string> = {};
    for (const [name, value] of Object.entries(input)) {
      if (!/^[A-Za-z][A-Za-z0-9]{0,63}$/.test(name) || typeof value !== "string" || value.length > 300) throw new TemplateError(400, `The value of "${name}" is not valid.`);
      if (value.trim()) fields[name] = value.trim();
    }
    res.json(library.detail(await library.saveMeta(stored.id, { fields })));
  }));

  /**
   * The whole manifest, as written by hand or brought from a file. It must be a manifest the
   * library can read; what does not match the pptx comes back in the template's checks.
   */
  router.put("/templates/:id/manifest", json, run(async (req, res) => {
    const stored = changeable(await found(param(req, "id")));
    res.json(library.detail(await library.importManifest(stored.id, req.body)));
  }));

  /** Another pptx in the template's place, with the manifest kept. */
  router.put("/templates/:id/pptx", express.raw({ type: () => true, limit: library.maxTemplateBytes }), run(async (req, res) => {
    const stored = changeable(await found(param(req, "id")));
    const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    const sourceName = headerText(req.headers["x-file-name"]).trim();
    const replaced = await library.replacePptx(stored.id, new Uint8Array(body.buffer, body.byteOffset, body.byteLength), sourceName || undefined);
    res.json(library.detail(replaced));
  }));

  router.get("/templates/:id/layouts", run(async (req, res) => {
    res.json(library.layouts(await found(param(req, "id"))));
  }));

  /** A picture of one of the template's own slides, as its designer left it. */
  router.get("/templates/:id/slides/:file", run(async (req, res) => {
    const stored = await found(param(req, "id"));
    sendPicture(res, await pictures.templateSlide(library, stored, slideNumber(param(req, "file"))));
  }));

  /** A picture of a layout as a deck will show it, with the template's filler words in its slots. */
  router.get("/templates/:id/patterns/:file", run(async (req, res) => {
    const stored = await found(param(req, "id"));
    const pattern = /^([a-z0-9][a-z0-9-]*)\.svg$/.exec(param(req, "file"))?.[1];
    if (!pattern || !stored.template.manifest.patterns.some((candidate) => candidate.id === pattern)) throw new TemplateError(404, "There is no such layout.");
    sendPicture(res, await pictures.layout(stored, pattern));
  }));

  /**
   * The variants the code can derive from a layout by itself (its mirror image, a text-only
   * version, a version without an optional text), each with what it would do or why it cannot.
   */
  router.get("/templates/:id/patterns/:pattern/variants", run(async (req, res) => {
    const stored = await found(param(req, "id"));
    const pattern = param(req, "pattern");
    if (!stored.template.manifest.patterns.some((candidate) => candidate.id === pattern)) throw new TemplateError(404, "There is no such layout.");
    res.json({ variants: patternVariants(stored.template, pattern) });
  }));

  router.get("/templates/:id/manifest.json", run(async (req, res) => {
    const stored = await found(param(req, "id"));
    attach(res, `${stored.id}.manifest.json`);
    res.type("application/json").send(JSON.stringify(stored.template.manifest, null, 2));
  }));

  router.get("/templates/:id/template.pptx", run(async (req, res) => {
    const stored = await found(param(req, "id"));
    attach(res, `${stored.id}.pptx`);
    res.type(PPTX_TYPE).send(Buffer.from(await library.pptx(stored)));
  }));

  /** Every layout once, every slot filled close to its budget: shows whether the budgets hold. */
  router.get("/templates/:id/sample.pptx", run(async (req, res) => {
    const stored = await found(param(req, "id"));
    if (stored.template.manifest.patterns.length === 0) throw new TemplateError(409, "This template has no layouts yet. Draft it first.");
    const items = req.query.items === "max" || req.query.items === "min" ? req.query.items : "drawn";
    let pptx: Uint8Array;
    try {
      const { deck, assets } = sampleDeck(stored.template, { items });
      pptx = renderDeck(stored.template, deck, { assets, layout: "adaptive" }).pptx;
    } catch (error) {
      throw new TemplateError(422, `The sample could not be rendered: ${error instanceof Error ? error.message : String(error)}`);
    }
    attach(res, `${stored.id}.sample.pptx`);
    res.type(PPTX_TYPE).send(Buffer.from(pptx));
  }));

  /** A deck the chat tools made. The file is kept with the template it was made from. */
  router.get("/files/:templateId/:file", run(async (req, res) => {
    const deckId = /^(deck_[A-Za-z0-9]{6,40})\.pptx$/.exec(param(req, "file"))?.[1];
    if (!deckId) throw new TemplateError(404, "This presentation is not on the server.");
    const store = library.store(param(req, "templateId"));
    const pptx = await store.get(storeKeys.pptx(deckId));
    if (!pptx) throw new TemplateError(404, "This presentation is no longer on the server. Ask for it to be created again.");
    let title = "";
    try {
      const deck = await store.get(storeKeys.deck(deckId));
      title = deck ? ((JSON.parse(Buffer.from(deck).toString("utf8")) as DeckSpec).title ?? "") : "";
    } catch { /* The file is still good without its title. */ }
    attach(res, downloadName(title, "pptx"));
    res.type(PPTX_TYPE).send(Buffer.from(pptx));
  }));

  /** A picture of one slide of such a deck, drawn from its file when first asked for. */
  router.get("/files/:templateId/:deckId/slides/:file", run(async (req, res) => {
    const deckId = param(req, "deckId");
    if (!/^deck_[A-Za-z0-9]{6,40}$/.test(deckId)) throw new TemplateError(404, "This presentation is not on the server.");
    const templateId = param(req, "templateId");
    const store = library.store(templateId);
    const pptx = await store.get(storeKeys.pptx(deckId));
    if (!pptx) throw new TemplateError(404, "This presentation is no longer on the server.");
    // The deck's reading direction, else its template's, as slotdeck takes it when it renders.
    let direction: "ltr" | "rtl" | undefined;
    try {
      const deck = await store.get(storeKeys.deck(deckId));
      direction = deck ? (JSON.parse(Buffer.from(deck).toString("utf8")) as DeckSpec).direction : undefined;
    } catch { /* Without it each paragraph is drawn by its first letter. */ }
    direction ??= (await library.get(templateId))?.template.manifest.direction;
    sendPicture(res, await pictures.deckSlide(`${templateId}/${deckId}`, pptx, slideNumber(param(req, "file")), direction));
  }));

  const errors: ErrorRequestHandler = (error, _req, res, next) => {
    if (res.headersSent) {
      next(error);
      return;
    }
    const status = error instanceof TemplateError ? error.status : typeof error?.status === "number" ? error.status : 500;
    const message = status === 413 && !(error instanceof TemplateError)
      ? `The file is larger than the ${Math.round(library.maxTemplateBytes / 1024 / 1024)} MB template limit.`
      : error instanceof Error ? error.message : "The request failed.";
    res.status(status).json({ error: message });
  };
  router.use(errors);
  return router;
}
