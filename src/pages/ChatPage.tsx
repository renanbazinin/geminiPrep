import {
  ArrowUp,
  Check,
  Copy,
  Database,
  Download,
  FileJson,
  FileText,
  FileType2,
  Image as ImageIcon,
  LoaderCircle,
  Paperclip,
  Presentation,
  RotateCcw,
  Settings2,
  Share2,
  Sparkles,
  Square,
  Wrench,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { Link } from "react-router-dom";
import type {
  ChatMessage,
  ChatMessageDebug,
  ChatAttachment,
  ChatGeneratedImage,
  ChatPresentationCard,
  ChatStreamErrorData,
  ChatStreamEvent,
  ChatStreamRequest,
  ChatToolId,
  LargeFilesEvent,
  AnswerChip,
} from "../../shared/contracts";
import { citationsOf } from "llm-large-files/client";
import { IMAGE_MODEL_ID, IMAGE_MODEL_REGION, contentWithPresentationNotes } from "../../shared/chat-tools";
import { compactDebugValue } from "../../shared/debug";
import { EMPTY_LARGE_FILES_RUN, LargeFilesActivity, applyLargeFilesEvent } from "../components/LargeFilesActivity";
import { MarkdownMessage } from "../components/MarkdownMessage";
import { answerForHistory, chipLanguage, textToCopy } from "../lib/chips";
import { MessageDebugBubble } from "../components/MessageDebugBubble";
import { PresentationCards } from "../components/PresentationCards";
import { useApp } from "../contexts/AppContext";
import { useConfig } from "../contexts/ConfigContext";
import type { UploadProgress } from "../lib/api";
import { streamChatWithRecovery } from "../lib/interaction-recovery";
import {
  ATTACHMENT_ACCEPT,
  MAX_ATTACHMENTS_PER_MESSAGE,
  MAX_ATTACHMENT_BYTES,
  attachmentKind,
  attachmentToRequestPart,
  deleteAttachmentPayloads,
  describeUploadProgress,
  goesToServer,
  processAttachment,
} from "../lib/attachments";
import { effectiveLargeFilesLimits, requestInlineTokens } from "../lib/large-files-limits";
import {
  deleteGeneratedImages,
  generatedImageFilename,
  generatedImageObjectUrl,
  generatedImageToRequestPart,
  storeGeneratedImage,
} from "../lib/generated-images";
import { createId } from "../lib/storage";
import { selectInteractionHistory } from "../lib/interaction-history";
import { interactionApiVersion, usesInteractions } from "../../shared/interactions";
import { chatModelFor, gemini4RegionProblem, isGemini4Model } from "../../shared/gemini-4";
import { ProModelToggle } from "../components/ProModelToggle";

/** A suggestion that names a tool goes to it whatever the composer's tool choice is. */
const SUGGESTIONS: Array<{ text: string; tool?: ChatToolId }> = [
  { text: "Explain how Vertex AI regional endpoints differ from the global endpoint." },
  { text: "Help me design a safe model rollout checklist for an enterprise chatbot." },
  { text: "Make a 6-slide presentation that compares Gemini Flash and Pro for a customer-support assistant.", tool: "presentation" },
];

/** What the server does with an uploaded file, without counts: what a screen reader is told. */
const UPLOAD_STAGES: Record<UploadProgress["stage"], string> = {
  check: "checking the file",
  extract: "reading",
  pictures: "checking pictures",
  decode: "decoding the text",
  prepare: "preparing the text",
  index: "indexing the lines",
  store: "saving",
};

function localBytes(attachments: ChatAttachment[]): number {
  return attachments.filter((attachment) => !attachment.document).reduce((sum, attachment) => sum + attachment.size, 0);
}

function directionFor(text: string): "rtl" | "ltr" {
  return /[\u0590-\u08ff]/.test(text) ? "rtl" : "ltr";
}

async function messageHistory(messages: ChatMessage[]): Promise<ChatStreamRequest["messages"]> {
  return Promise.all(messages
    .filter((message) => message.status !== "error" && (
      // What the request will carry: an answer about files that was only tokens, with no chip known, has nothing to say.
      Boolean(answerForHistory(message).content.trim())
      || Boolean(message.attachments?.length)
      || Boolean(message.generatedImages?.length)
      || Boolean(message.presentations?.length)
    ))
    .map(async (message) => {
      const files = [
        ...(message.attachments?.length
          ? await Promise.all(message.attachments.map(attachmentToRequestPart))
          : []),
        ...(message.generatedImages?.length
          ? await Promise.all(message.generatedImages.map(generatedImageToRequestPart))
          : []),
      ];
      // An answer about files goes without the tokens of its chips, and with the model's own text beside it.
      const answer = answerForHistory(message);
      return {
        role: message.role,
        // A plan or deck made in this turn goes along as a note, so the model has its id later.
        content: contentWithPresentationNotes(answer.content, message.presentations),
        ...(answer.modelText ? { modelText: contentWithPresentationNotes(answer.modelText, message.presentations) } : {}),
        ...(files.length ? { files } : {}),
      };
    }));
}

/** No deck of the conversation on screen was made while it was open. */
const NO_DECKS: ReadonlySet<string> = new Set();

const TOOL_LABELS: Record<ChatToolId, string> = { image: "image", graph: "graph", presentation: "presentation" };

function fileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function compactCount(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 1_000) return `${Math.round(value / 1_000)}K`;
  return String(value);
}

/** How the server read a text file that was not UTF-8: "read as windows-1255 · 3 unreadable characters". */
function encodingDetail(document: NonNullable<ChatAttachment["document"]>): string {
  const replaced = document.replacedCharacters ?? 0;
  return [
    ...(document.encoding ? [`read as ${document.encoding}`] : []),
    ...(replaced > 0 ? [`${replaced.toLocaleString()} unreadable character${replaced === 1 ? "" : "s"}`] : []),
  ].join(" · ");
}

function attachmentDetail(attachment: ChatAttachment): string {
  const base = `${(attachment.document?.format ?? attachment.kind).toUpperCase()} · ${fileSize(attachment.size)}`;
  if (attachment.document) {
    const encoding = encodingDetail(attachment.document);
    return `${base} · ~${compactCount(attachment.document.estimatedTokens)} tokens · on server${encoding ? ` · ${encoding}` : ""}`;
  }
  return `${base}${attachment.extractedCharacters ? ` · ${attachment.extractedCharacters.toLocaleString()} chars` : ""}`;
}

function attachmentTitle(attachment: ChatAttachment): string {
  if (!attachment.document) return attachment.name;
  const replaced = attachment.document.replacedCharacters ?? 0;
  const encoding = attachment.document.encoding ? `\nThe server read it as ${attachment.document.encoding}, not UTF-8.` : "";
  const unreadable = replaced > 0
    ? `\n${replaced.toLocaleString()} character${replaced === 1 ? "" : "s"} could not be read in that encoding and show as \uFFFD.`
    : "";
  return `${attachment.name}\nKept on the server until ${new Date(attachment.document.expiresAt).toLocaleString()}. When it is too large to read at once, Gemini searches and reads parts of it.${encoding}${unreadable}`;
}

function AttachmentIcon({ attachment, size = 15 }: { attachment: ChatAttachment; size?: number }) {
  if (attachment.kind === "pptx") return <Presentation size={size} />;
  if (attachment.kind === "docx") return <FileType2 size={size} />;
  if (attachment.name.toLowerCase().endsWith(".json")) return <FileJson size={size} />;
  return <FileText size={size} />;
}

function MessageAttachments({ attachments }: { attachments: ChatAttachment[] }) {
  return (
    <div className="message-attachments" aria-label="Attached files">
      {attachments.map((attachment) => (
        <div className="message-attachment" key={attachment.id} title={attachmentTitle(attachment)}>
          <span><AttachmentIcon attachment={attachment} /></span>
          <div><strong>{attachment.name}</strong><small>{attachmentDetail(attachment)}</small></div>
        </div>
      ))}
    </div>
  );
}

function GeneratedImageCard({ image }: { image: ChatGeneratedImage }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let objectUrl: string | null = null;
    let cancelled = false;
    void generatedImageObjectUrl(image).then((next) => {
      if (cancelled) {
        if (next) URL.revokeObjectURL(next);
        return;
      }
      objectUrl = next;
      setUrl(next);
    });
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [image.storageKey]);
  if (!url) return <div className="generated-image generated-image-pending">Loading image…</div>;
  return (
    <figure className="generated-image">
      <img src={url} alt="Generated" />
      <a className="generated-image-download" href={url} download={generatedImageFilename(image)}>
        <Download size={14} />
        Download
      </a>
    </figure>
  );
}

function ComposerTools({
  selected,
  onSelect,
  disabled,
  interactionMode,
}: {
  selected: ChatToolId | null;
  onSelect(tool: ChatToolId | null): void;
  disabled: boolean;
  interactionMode: boolean;
}) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!open) return;
    function onPointer(event: MouseEvent) {
      if (!wrapRef.current?.contains(event.target as Node)) setOpen(false);
    }
    function onKey(event: globalThis.KeyboardEvent) {
      if (event.key === "Escape") setOpen(false);
    }
    document.addEventListener("mousedown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);
  const Icon = selected === "image" ? ImageIcon : selected === "graph" ? Share2 : selected === "presentation" ? Presentation : Wrench;
  const title = selected === "image" ? "Generate image" : selected === "graph" ? "Generate graph" : selected === "presentation" ? "Make a presentation"
    : interactionMode ? "Image, diagram and presentation tools" : "Tools (Auto)";
  return (
    <div className="composer-tools" ref={wrapRef}>
      <button
        type="button"
        className={`tool-button${selected ? " tool-button-active" : ""}`}
        aria-label={title}
        aria-haspopup="menu"
        aria-expanded={open}
        title={title}
        disabled={disabled}
        onClick={() => setOpen((value) => !value)}
      >
        <Icon size={18} />
      </button>
      {open ? (
        <div className="composer-tools-menu" role="menu">
          {([
            ["image", "Generate image", ImageIcon],
            ["graph", "Generate graph", Share2],
            ["presentation", "Make a presentation", Presentation],
          ] as const).map(([id, label, ItemIcon]) => (
            <button
              key={id}
              type="button"
              role="menuitemradio"
              aria-checked={selected === id}
              className={selected === id ? "is-selected" : undefined}
              onClick={() => {
                onSelect(selected === id ? null : id);
                setOpen(false);
              }}
            >
              <ItemIcon size={16} />
              {label}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function composerPlaceholder(tool: ChatToolId | null, hasAttachments: boolean): string {
  if (tool === "image") return "Describe the image…";
  if (tool === "graph") return "Describe the diagram…";
  if (tool === "presentation") return hasAttachments ? "What presentation should these files become?" : "Describe the presentation, or what to change…";
  if (hasAttachments) return "Ask about these files…";
  return "Message Gemini Prep…";
}

/**
 * The debug events with one more of the large-file library's. A whole-file read reports progress
 * many times, so only the latest progress of each call is kept; `text` never comes (it is `delta`).
 */
function withLargeFilesEvent(events: ChatStreamEvent[], event: LargeFilesEvent): ChatStreamEvent[] {
  const entry: ChatStreamEvent = { event: "largeFiles", data: event };
  if (event.type === "tool.progress") {
    let index = events.length - 1;
    while (index >= 0) {
      const candidate = events[index];
      if (candidate.event === "largeFiles" && candidate.data.type === "tool.progress" && candidate.data.callId === event.callId) break;
      index -= 1;
    }
    if (index >= 0) return [...events.slice(0, index), ...events.slice(index + 1), entry];
  }
  return [...events, entry];
}

function initialDebugTrace(request: ChatStreamRequest, startedAt: string): ChatMessageDebug {
  return {
    version: 1,
    request: {
      local: {
        method: "POST",
        url: "/api/chat/stream",
        headers: { "Content-Type": "application/json" },
        body: compactDebugValue(request, { maxStringCharacters: 4_000, maxArrayItems: 40 }),
      },
    },
    response: {
      status: "streaming",
      events: [],
      content: "",
      deltaEvents: 0,
      receivedCharacters: 0,
    },
    timing: { clientStartedAt: startedAt },
  };
}

function ProviderBadge() {
  const { settings } = useApp();
  const { config } = useConfig();
  const model = chatModelFor(settings);
  return (
    <Link className="provider-badge" to="/settings" title="Open model settings">
      <span className={`provider-dot provider-dot-${settings.provider}`} />
      <span>{settings.provider === "vertex" ? "Vertex AI" : "Gemini API"}</span>
      <span className="provider-model">{model}</span>
      {settings.provider === "vertex" ? <span className="provider-region">{usesInteractions(settings) ? "global" : settings.region}</span> : null}
      {!config?.providers[settings.provider].ready ? <span className="provider-warning">Setup needed</span> : null}
      <Settings2 size={14} />
    </Link>
  );
}

function MessageActions({
  message,
  allowRetry,
  onRetry,
}: {
  message: ChatMessage;
  allowRetry: boolean;
  onRetry(): void;
}) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    // A chip is copied as its source in words, "(app.log, line 250)": a token means nothing outside this page.
    await navigator.clipboard.writeText(message.citations ? textToCopy(message.content, message.citations, chipLanguage(message.content)) : message.content);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1400);
  }
  return (
    <div className="message-actions">
      {message.content ? (
        <button onClick={() => void copy()} aria-label="Copy response" title="Copy response">
          {copied ? <Check size={15} /> : <Copy size={15} />}
        </button>
      ) : null}
      {allowRetry ? (
        <button onClick={onRetry} aria-label="Retry response" title="Retry response">
          <RotateCcw size={15} />
        </button>
      ) : null}
    </div>
  );
}

export function ChatPage() {
  const {
    activeConversation,
    storageError,
    settings,
    appendMessages,
    updateMessage,
    removeMessage,
    clearInteractionReferences,
  } = useApp();
  const { config, loading: configLoading, error: configError } = useConfig();
  const [draft, setDraft] = useState("");
  const [running, setRunning] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const [processingFiles, setProcessingFiles] = useState(false);
  /** The file being prepared, and how far: "report.pdf — reading pages 120 of 400…". */
  const [fileProgress, setFileProgress] = useState<string | null>(null);
  /**
   * The same without counts ("report.pdf — reading"), for the live region: it changes only with the
   * file or the stage, where the counts change many times a second.
   */
  const [fileStage, setFileStage] = useState<string | null>(null);
  const [pendingAttachments, setPendingAttachments] = useState<ChatAttachment[]>([]);
  const [attachmentError, setAttachmentError] = useState<string | null>(null);
  const [cacheNotice, setCacheNotice] = useState<string | null>(null);
  const [selectedTool, setSelectedTool] = useState<ChatToolId | null>(null);
  /**
   * The decks made while their conversation was the one on screen, since it was last opened. Their
   * slides are drawn at once; any other deck, as in a conversation opened again or one that was
   * finished while another was open, offers "Generate preview" instead.
   */
  const [livePreviews, setLivePreviews] = useState<{ conversation: string; decks: ReadonlySet<string> }>(
    () => ({ conversation: activeConversation.id, decks: new Set() }),
  );
  const abortRef = useRef<AbortController | null>(null);
  const uploadAbortRef = useRef<AbortController | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const pendingAttachmentsRef = useRef<ChatAttachment[]>([]);
  const pendingConversationRef = useRef(activeConversation.id);
  useEffect(() => () => {
    abortRef.current?.abort();
    uploadAbortRef.current?.abort();
  }, []);

  const messageCount = activeConversation.messages.length;
  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [activeConversation.id, messageCount]);

  useEffect(() => {
    setLivePreviews((live) => live.conversation === activeConversation.id ? live : { conversation: activeConversation.id, decks: new Set() });
  }, [activeConversation.id]);

  useEffect(() => {
    if (pendingConversationRef.current === activeConversation.id) return;
    const stale = pendingAttachmentsRef.current;
    pendingAttachmentsRef.current = [];
    setPendingAttachments([]);
    setAttachmentError(null);
    pendingConversationRef.current = activeConversation.id;
    void deleteAttachmentPayloads(stale).catch(() => undefined);
  }, [activeConversation.id]);

  useEffect(() => {
    const handler = (event: globalThis.KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        textareaRef.current?.focus();
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, []);

  const activeModel = chatModelFor(settings);
  const providerReady = config?.providers[settings.provider].ready ?? false;
  // Interactions always runs on the global endpoint; only Generate Content uses the saved region.
  const proRegionProblem = settings.provider === "vertex" && !usesInteractions(settings) && isGemini4Model(activeModel)
    ? gemini4RegionProblem(settings.region)
    : null;
  // The server's limits with the user's own thresholds (Settings) in their place.
  const largeFilesLimits = useMemo(
    () => (config?.largeFiles ? effectiveLargeFilesLimits(config.largeFiles, settings.largeFiles) : undefined),
    [config?.largeFiles, settings.largeFiles],
  );
  const canSend = (draft.trim().length > 0 || pendingAttachments.length > 0)
    && !running && !preparing && !processingFiles && !configLoading && Boolean(config);

  async function addFiles(fileList: FileList | null) {
    if (!fileList?.length) return;
    setAttachmentError(null);
    const files = Array.from(fileList);
    if (pendingAttachments.length + files.length > MAX_ATTACHMENTS_PER_MESSAGE) {
      setAttachmentError(`You can attach up to ${MAX_ATTACHMENTS_PER_MESSAGE} files to one message.`);
      return;
    }
    // Only files kept in this browser count toward the inline limit; large ones go to the server.
    // Before reading them, only files whose fate is known count: a PDF goes by its size alone, while
    // text, DOCX and PPTX under the threshold still go when their text is long (checked after).
    const limits = largeFilesLimits;
    const surelyLocal = (file: File) => {
      const kind = attachmentKind(file);
      return !limits || !kind || (kind === "pdf" && !goesToServer(file, kind, limits));
    };
    const limitError = `Attachments kept in this browser cannot exceed ${MAX_ATTACHMENT_BYTES / 1024 / 1024} MB combined.`;
    const knownBytes = localBytes(pendingAttachments) + files.filter(surelyLocal).reduce((sum, file) => sum + file.size, 0);
    if (knownBytes > MAX_ATTACHMENT_BYTES) {
      setAttachmentError(limitError);
      return;
    }
    setProcessingFiles(true);
    const added: ChatAttachment[] = [];
    const controller = new AbortController();
    uploadAbortRef.current = controller;
    try {
      for (const [index, file] of files.entries()) {
        const name = files.length > 1 ? `${file.name} (${index + 1} of ${files.length})` : file.name;
        setFileProgress(`${name} — preparing…`);
        setFileStage(`${name} — preparing`);
        added.push(await processAttachment(file, {
          largeFiles: limits,
          signal: controller.signal,
          onProgress(progress) {
            setFileProgress(`${name} — ${describeUploadProgress(progress)}…`);
            setFileStage(`${name} — ${UPLOAD_STAGES[progress.stage] ?? progress.stage}`);
          },
        }));
      }
      // Now that each file's fate is known, the files actually kept here count toward the limit.
      if (localBytes(pendingAttachmentsRef.current) + localBytes(added) > MAX_ATTACHMENT_BYTES) throw new Error(limitError);
      const next = [...pendingAttachmentsRef.current, ...added];
      pendingAttachmentsRef.current = next;
      setPendingAttachments(next);
    } catch (error) {
      await deleteAttachmentPayloads(added).catch(() => undefined);
      setAttachmentError(error instanceof Error ? error.message : String(error));
    } finally {
      if (uploadAbortRef.current === controller) uploadAbortRef.current = null;
      setProcessingFiles(false);
      setFileProgress(null);
      setFileStage(null);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  }

  function removePendingAttachment(attachment: ChatAttachment) {
    const next = pendingAttachmentsRef.current.filter((candidate) => candidate.id !== attachment.id);
    pendingAttachmentsRef.current = next;
    setPendingAttachments(next);
    void deleteAttachmentPayloads([attachment]).catch(() => undefined);
  }

  async function run(
    conversationId: string,
    request: ChatStreamRequest,
    assistantId: string,
    initialDebug: ChatMessageDebug,
    rebuildMessages: () => Promise<ChatStreamRequest["messages"]>,
  ) {
    const controller = new AbortController();
    abortRef.current = controller;
    setRunning(true);
    let assembled = "";
    let thinkingSummary = "";
    const steps: string[] = [];
    let largeFiles = EMPTY_LARGE_FILES_RUN;
    // The chips of the answer so far: each `citation` event, then all of them with the result.
    let citations: AnswerChip[] = [];
    // Whether the message is marked as an answer about files: one whose text may hold tokens.
    let aboutFiles = false;
    const sources: NonNullable<ChatMessage["sources"]> = [];
    const searchSuggestions: string[] = [];
    let generatedImages: ChatGeneratedImage[] = [];
    const presentations: ChatPresentationCard[] = [];
    let debug = initialDebug;
    let recovering = false;
    const clientStartedMs = Date.parse(initialDebug.timing.clientStartedAt);
    function updateDebug(next: ChatMessageDebug, patch: Partial<ChatMessage> = {}) {
      debug = next;
      updateMessage(conversationId, assistantId, { ...patch, debug });
    }
    function finishTiming() {
      const completedAt = new Date().toISOString();
      return {
        ...debug.timing,
        completedAt,
        clientDurationMs: Math.max(0, Date.parse(completedAt) - clientStartedMs),
      };
    }
    try {
      await streamChatWithRecovery(request, {
        onGrounding(data) {
          for (const source of data.sources ?? []) {
            if (/^https?:\/\//i.test(source.url) && !sources.some((existing) => existing.url === source.url)) sources.push(source);
          }
          if (data.searchSuggestions && !searchSuggestions.includes(data.searchSuggestions)) searchSuggestions.push(data.searchSuggestions);
          updateMessage(conversationId, assistantId, { sources: [...sources], searchSuggestions: [...searchSuggestions] });
        },
        onThinking(text) {
          thinkingSummary += text;
          updateMessage(conversationId, assistantId, { thinkingSummary });
        },
        onActivity(text) {
          updateMessage(conversationId, assistantId, { activity: text });
        },
        onStep(text) {
          steps.push(text);
          updateDebug({
            ...debug,
            response: { ...debug.response, events: [...(debug.response.events ?? []), { event: "step", data: { text } }] },
          }, { steps: [...steps] });
        },
        onLargeFiles(event) {
          const next = applyLargeFilesEvent(largeFiles, event);
          const changed = next.calls !== largeFiles.calls || next.notes !== largeFiles.notes || next.usage !== largeFiles.usage;
          largeFiles = next;
          let chips: Partial<ChatMessage> = {};
          if (event.type === "citation") {
            citations = [...citations, { anchor: event.anchor, sources: event.sources }];
            chips = { citations };
          } else if (event.type === "run.finish") {
            if (event.result.anchors) citations = citationsOf(event.result);
            chips = { citations, ...(event.result.modelText ? { modelText: event.result.modelText } : {}) };
          } else if (!aboutFiles) {
            // The first event of the library: from here on a token in the text is a chip, with or without its card yet.
            chips = { citations };
          }
          aboutFiles = true;
          updateDebug({
            ...debug,
            response: { ...debug.response, events: withLargeFilesEvent(debug.response.events ?? [], event) },
          }, {
            ...(changed ? {
              ...(next.calls.length ? { largeFileCalls: next.calls } : {}),
              ...(next.notes.length ? { largeFileNotes: next.notes } : {}),
              ...(next.usage ? { largeFileUsage: next.usage } : {}),
            } : {}),
            ...chips,
          });
        },
        onOpen(response) {
          updateDebug({
            ...debug,
            response: { ...debug.response, http: response },
            timing: { ...debug.timing, responseOpenedAt: new Date().toISOString() },
          });
        },
        onMeta(meta) {
          updateDebug({
            ...debug,
            request: { ...debug.request, ...(meta.providerRequest ? { provider: meta.providerRequest } : {}) },
            response: {
              ...debug.response,
              meta,
              events: [...(debug.response.events ?? []), { event: "meta", data: meta }],
            },
          });
        },
        onDelta(text) {
          assembled += text;
          const firstDeltaAt = debug.timing.firstDeltaAt ?? new Date().toISOString();
          updateDebug({
            ...debug,
            response: {
              ...debug.response,
              content: assembled,
              events: [...(debug.response.events ?? []), { event: "delta", data: { text } }],
              deltaEvents: debug.response.deltaEvents + 1,
              receivedCharacters: assembled.length,
            },
            timing: {
              ...debug.timing,
              firstDeltaAt,
              clientTimeToFirstDeltaMs: Math.max(0, Date.parse(firstDeltaAt) - clientStartedMs),
            },
          }, { content: assembled });
        },
        async onImage(image) {
          const stored = await storeGeneratedImage(image);
          generatedImages = [...generatedImages, stored];
          const firstDeltaAt = debug.timing.firstDeltaAt ?? new Date().toISOString();
          updateDebug({
            ...debug,
            response: {
              ...debug.response,
              events: [...(debug.response.events ?? []), {
                event: "image",
                data: { mimeType: image.mimeType, data: `[${image.data.length} base64 characters omitted]` },
              }],
            },
            timing: {
              ...debug.timing,
              firstDeltaAt,
              clientTimeToFirstDeltaMs: Math.max(0, Date.parse(firstDeltaAt) - clientStartedMs),
            },
          }, { generatedImages });
        },
        onTool(toolEvent) {
          const firstDeltaAt = debug.timing.firstDeltaAt ?? new Date().toISOString();
          updateDebug({
            ...debug,
            response: {
              ...debug.response,
              events: [...(debug.response.events ?? []), { event: "tool", data: toolEvent }],
            },
            timing: {
              ...debug.timing,
              firstDeltaAt,
              clientTimeToFirstDeltaMs: Math.max(0, Date.parse(firstDeltaAt) - clientStartedMs),
            },
          }, {
            tool: toolEvent.id,
            request: {
              provider: request.provider,
              model: toolEvent.model ?? request.model,
              ...(toolEvent.region ?? request.region
                ? { region: toolEvent.region ?? request.region }
                : {}),
            },
          });
        },
        onPresentation(card) {
          presentations.push(card);
          if (card.kind === "deck") {
            setLivePreviews((live) => live.conversation === conversationId
              ? { conversation: conversationId, decks: new Set(live.decks).add(card.id) }
              : live);
          }
          updateDebug({
            ...debug,
            response: { ...debug.response, events: [...(debug.response.events ?? []), { event: "presentation", data: card }] },
          }, { presentations: [...presentations] });
        },
        onDone(done) {
          updateDebug({
            ...debug,
            response: {
              ...debug.response,
              status: "complete",
              content: assembled,
              done,
              events: [...(debug.response.events ?? []), { event: "done", data: done }],
            },
            timing: finishTiming(),
          }, { status: "complete", content: assembled, activity: undefined,
            ...(recovering ? { recoveryNotice: "Conversation restored from local history." } : {}),
            ...(done.interactionId && request.interactions ? { interaction: {
              id: done.interactionId, model: request.model, apiVersion: request.provider === "vertex" ? "v1beta1" : request.interactions.apiVersion,
              ...(done.interactionProject ? { project: done.interactionProject } : {}),
            } } : {}),
          });
        },
        onError(error) {
          updateDebug({
            ...debug,
            response: {
              ...debug.response,
              status: "error",
              content: assembled,
              error,
              events: [...(debug.response.events ?? []), { event: "error", data: error }],
            },
          });
        },
      }, controller.signal, {
        rebuildMessages,
        onRecover(error) {
          recovering = true;
          clearInteractionReferences(conversationId);
          updateDebug({ ...debug, response: { ...debug.response,
            events: [...(debug.response.events ?? []), { event: "error", data: error }],
          } }, { recoveryNotice: "Stored context is unavailable. Restoring this conversation from local history…" });
        },
        onRebuilt(rebuilt) {
          updateDebug({ ...debug, request: { ...debug.request,
            local: { ...debug.request.local, body: compactDebugValue(rebuilt, { maxStringCharacters: 4_000, maxArrayItems: 40 }) },
          } });
        },
      });
    } catch (error) {
      if (controller.signal.aborted) {
        updateDebug({
          ...debug,
          response: { ...debug.response, status: "stopped", content: assembled },
          timing: finishTiming(),
        }, { status: "stopped", content: assembled, interaction: undefined,
          ...(recovering ? { recoveryNotice: "Conversation restoration stopped. Your local history is preserved." } : {}),
        });
      } else {
        const streamError: ChatStreamErrorData = debug.response.error ?? {
          message: error instanceof Error ? error.message : String(error),
        };
        updateDebug({
          ...debug,
          response: {
            ...debug.response,
            status: "error",
            content: assembled,
            error: streamError,
            events: debug.response.error
              ? debug.response.events
              : [...(debug.response.events ?? []), { event: "error", data: streamError }],
          },
          timing: finishTiming(),
        }, {
          status: "error",
          content: assembled,
          error: streamError.message,
          interaction: undefined,
          ...(recovering ? { recoveryNotice: "Conversation restoration could not finish. Your local history is preserved." } : {}),
        });
      }
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      setRunning(false);
    }
  }

  function buildStreamRequest(
    messages: ChatStreamRequest["messages"],
    tool: ChatToolId | null,
    previousInteractionId?: string,
  ): ChatStreamRequest {
    const image = tool === "image";
    // The presentation tools run their own loop on Generate Content, whichever API is selected.
    const interactions = usesInteractions(settings) && tool !== "presentation";
    const model = image ? IMAGE_MODEL_ID : activeModel;
    const region = settings.provider === "vertex"
      ? (interactions ? "global" : image ? IMAGE_MODEL_REGION : settings.region)
      : undefined;
    const inlineTokens = requestInlineTokens(config?.largeFiles, settings.largeFiles);
    return {
      ...(interactions ? {
        interactions: settings.interactions,
        ...(settings.provider === "vertex" && config?.project ? { interactionProject: config.project } : {}),
        ...(previousInteractionId ? { previousInteractionId } : {}),
      } : {}),
      provider: settings.provider,
      model,
      ...(region ? { region } : {}),
      systemInstruction: settings.systemInstruction,
      temperature: settings.temperature,
      maxOutputTokens: settings.maxOutputTokens,
      ...(!image && !interactions ? { thinkingLevel: settings.thinkingLevel } : {}),
      ...(tool ? { tool } : {}),
      // Sent on every turn: with tools on Auto the model may hand any turn to the presentation tools.
      ...(!image && settings.presentationTemplate ? { presentationTemplate: settings.presentationTemplate } : {}),
      // The user's lower token threshold, so the server plans files as this browser routed them.
      ...(inlineTokens !== undefined ? { largeFilesInlineTokens: inlineTokens } : {}),
      // This page draws a chip for each citation of an answer about files.
      citationChips: true,
      messages,
    };
  }

  function requestSnapshot(request: ChatStreamRequest) {
    return {
      api: request.interactions ? "interactions" as const : "generateContent" as const,
      provider: request.provider,
      model: request.model,
      ...(request.region ? { region: request.region } : {}),
    };
  }

  /** `toolForTurn` sends this one turn to a tool without changing the composer's choice. */
  async function startWithText(text: string, toolForTurn?: ChatToolId) {
    const clean = text.trim() || (pendingAttachments.length > 0 ? "Please analyze the attached files." : "");
    if (!clean || running || preparing || processingFiles || !config) return;
    setPreparing(true);
    setAttachmentError(null);
    const conversationId = activeConversation.id;
    const now = new Date().toISOString();
    const attachments = [...pendingAttachmentsRef.current];
    const tool = toolForTurn ?? selectedTool;
    try {
      // Large server files are re-planned each turn, so they need the full history.
      const plan = attachments.some((attachment) => attachment.document)
        ? { messages: activeConversation.messages, previousInteractionId: undefined }
        : selectInteractionHistory(activeConversation.messages, settings, tool, config.project);
      const currentHistory = await messageHistory(plan.messages);
      const files = attachments.length
        ? await Promise.all(attachments.map(attachmentToRequestPart))
        : undefined;
      const messages = [...currentHistory, { role: "user" as const, content: clean, ...(files ? { files } : {}) }];
      const request = buildStreamRequest(messages, tool, plan.previousInteractionId);
      const debug = initialDebugTrace(request, now);
      const userMessage: ChatMessage = {
        id: createId(), role: "user", content: clean, createdAt: now, status: "complete",
        ...(tool ? { tool } : {}),
        ...(attachments.length ? { attachments } : {}),
      };
      const assistantMessage: ChatMessage = {
        id: createId(),
        role: "assistant",
        content: "",
        createdAt: now,
        status: "streaming",
        request: requestSnapshot(request),
        ...(tool ? { tool } : {}),
        debug,
      };
      appendMessages(conversationId, [userMessage, assistantMessage]);
      pendingAttachmentsRef.current = [];
      setPendingAttachments([]);
      setDraft("");
      void run(conversationId, request, assistantMessage.id, debug,
        () => messageHistory([...activeConversation.messages, userMessage]));
    } catch (error) {
      setAttachmentError(error instanceof Error ? error.message : String(error));
    } finally {
      setPreparing(false);
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (canSend) void startWithText(draft);
  }

  function handleComposerKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      if (canSend) void startWithText(draft);
    }
  }

  async function retryLast(message: ChatMessage) {
    if (running || preparing || !config) return;
    const index = activeConversation.messages.findIndex((candidate) => candidate.id === message.id);
    if (index < 1) return;
    const baseMessages = activeConversation.messages.slice(0, index);
    if (baseMessages.at(-1)?.role !== "user") return;
    setPreparing(true);
    setAttachmentError(null);
    try {
      const tool = message.tool ?? null;
      const plan = selectInteractionHistory(baseMessages, settings, tool, config.project);
      const messages = await messageHistory(plan.messages);
      const request = buildStreamRequest(messages, tool, plan.previousInteractionId);
      const startedAt = new Date().toISOString();
      const debug = initialDebugTrace(request, startedAt);
      const assistantMessage: ChatMessage = {
        id: createId(),
        role: "assistant",
        content: "",
        createdAt: startedAt,
        status: "streaming",
        request: requestSnapshot(request),
        ...(tool ? { tool } : {}),
        debug,
      };
      void deleteGeneratedImages(message.generatedImages ?? []).catch(() => undefined);
      removeMessage(activeConversation.id, message.id);
      appendMessages(activeConversation.id, [assistantMessage]);
      void run(activeConversation.id, request, assistantMessage.id, debug, () => messageHistory(baseMessages));
    } catch (error) {
      setAttachmentError(error instanceof Error ? error.message : String(error));
    } finally {
      setPreparing(false);
    }
  }

  const lastAssistantId = useMemo(
    () => [...activeConversation.messages].reverse().find((message) => message.role === "assistant")?.id,
    [activeConversation.messages],
  );
  // A plan waits for an answer while it is the last thing the presentation tools made.
  const pendingPlanId = useMemo(() => {
    const last = activeConversation.messages.flatMap((message) => message.presentations ?? []).at(-1);
    return last?.kind === "plan" ? last.id : undefined;
  }, [activeConversation.messages]);

  return (
    <div className="chat-page">
      {storageError ? <p className="panel-error" role="alert">{storageError}</p> : null}
      <div className="chat-topbar">
        <ProModelToggle disabled={running || preparing} />
        <ProviderBadge />
        {usesInteractions(settings) ? (
          <div className="interaction-session">
            <span>{settings.interactions.stateful ? "Stateful" : "Full history"} · Interactions {interactionApiVersion(settings)}{settings.provider === "vertex" ? ` · ${config?.project ?? "Project not configured"} · global` : ""}</span>
            {activeConversation.messages.some((message) => message.interaction) ? (
              <button className="secondary-button" disabled={running || preparing} onClick={() => {
                clearInteractionReferences(activeConversation.id);
                setCacheNotice("The next turn will rebuild Gemini's context from this chat's local history.");
              }}>Reconnect from local history</button>
            ) : null}
          </div>
        ) : null}
      </div>

      <div className={`messages${activeConversation.messages.length === 0 ? " messages-empty" : ""}`}>
        {activeConversation.messages.length === 0 ? (
          <section className="chat-empty-state">
            <img className="hero-logo" src="/favicon.svg" alt="" width={58} height={58} />
            <p className="eyebrow">GEMINI CONVERSATION LAB</p>
            <h1>What are you preparing for?</h1>
            <p className="hero-copy">
              Explore a model, plan an enterprise chatbot decision, or test how an endpoint behaves.
              Chat history is saved in this browser. Stateful mode also stores interactions with Gemini.
            </p>
            <div className="suggestion-grid">
              {SUGGESTIONS.map((suggestion) => (
                <button key={suggestion.text} onClick={() => void startWithText(suggestion.text, suggestion.tool)} disabled={!config || running || preparing}>
                  {suggestion.text}
                  <ArrowUp size={15} />
                </button>
              ))}
            </div>
          </section>
        ) : (
          <div className="message-column">
            {activeConversation.messages.map((message) => (
              <article className={`message message-${message.role}`} key={message.id}>
                <div className="message-avatar" aria-hidden="true">
                  {message.role === "assistant" ? <Sparkles size={16} /> : "You"}
                </div>
                <div className="message-body">
                  <div className="message-label">
                    <span>{message.role === "assistant" ? "Gemini" : "You"}</span>
                    {message.request ? (
                      <span className="message-meta">
                        {message.request.provider === "vertex" ? "Vertex" : "API"} · {message.request.model}
                        {message.request.region ? ` · ${message.request.region}` : ""}
                        {message.tool ? ` · ${TOOL_LABELS[message.tool]}` : ""}
                      </span>
                    ) : message.tool ? (
                      <span className="message-meta">{TOOL_LABELS[message.tool]}</span>
                    ) : null}
                  </div>
                  <div className="message-content" dir={directionFor(message.content)}>
                    {message.recoveryNotice ? <p className="conversation-recovery" role="status">{message.recoveryNotice}</p> : null}
                    {message.thinkingSummary ? <details className="thinking-summary"><summary>Thinking summary</summary><p>{message.thinkingSummary}</p></details> : null}
                    {message.largeFileCalls?.length || message.largeFileNotes?.length ? (
                      <LargeFilesActivity
                        calls={message.largeFileCalls ?? []}
                        {...(message.largeFileNotes ? { notes: message.largeFileNotes } : {})}
                        {...(message.steps ? { steps: message.steps } : {})}
                        streaming={message.status === "streaming"}
                      />
                    ) : message.steps?.length ? (
                      <details className="thinking-summary file-steps">
                        <summary>{message.tool === "presentation" ? "Presentation steps" : "Steps on large files"} ({message.steps.length})</summary>
                        <ol>{message.steps.map((step, index) => <li key={index}>{step}</li>)}</ol>
                      </details>
                    ) : null}
                    {message.status === "streaming" && message.activity ? <p className="interaction-activity" role="status">{message.activity}</p> : null}
                    {message.role === "assistant"
                      ? message.content
                        ? (
                          <MarkdownMessage
                            complete={message.status !== "streaming"}
                            wrapAsMermaid={message.tool === "graph"}
                            citations={message.citations}
                            language={chipLanguage(message.content)}
                          >
                            {message.content}
                          </MarkdownMessage>
                        )
                        : null
                      : <p>{message.content}</p>}
                    {message.status === "streaming" ? <span className="streaming-caret" aria-label="Generating" /> : null}
                  </div>
                  {message.sources?.length ? <div className="interaction-sources" aria-label="Sources">
                    {message.sources.filter((source) => /^https?:\/\//i.test(source.url)).map((source) => <a key={source.url} href={source.url} target="_blank" rel="noreferrer">{source.title}</a>)}
                  </div> : null}
                  {message.debug?.response.done?.finishReason === "MAX_TOKENS" ? <p className="interaction-activity">Response reached the token limit. Increase maximum output tokens in Settings, then retry.</p> : null}
                  {message.searchSuggestions?.map((html, index) => <iframe
                    key={index} className="search-suggestions" title={`Google Search suggestions ${index + 1}`}
                    sandbox="allow-popups allow-popups-to-escape-sandbox"
                    referrerPolicy="no-referrer"
                    srcDoc={`<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src https: data:; base-uri 'none'; form-action 'none'"><base target="_blank">${html}`}
                  />)}
                  {message.generatedImages?.length ? (
                    <div className="generated-images" aria-label="Generated images">
                      {message.generatedImages.map((image) => (
                        <GeneratedImageCard key={image.id} image={image} />
                      ))}
                    </div>
                  ) : null}
                  {message.presentations?.length ? (
                    <PresentationCards
                      cards={message.presentations}
                      previews={livePreviews.conversation === activeConversation.id ? livePreviews.decks : NO_DECKS}
                      {...(pendingPlanId ? { pendingPlanId } : {})}
                      canApprove={!running && !preparing}
                      onApprove={() => void startWithText("Approved. Create the presentation.", "presentation")}
                    />
                  ) : null}
                  {message.attachments?.length ? <MessageAttachments attachments={message.attachments} /> : null}
                  {message.error ?<div className="message-error" role="alert">{message.error}</div> : null}
                  {message.status === "stopped" ? <div className="message-state">Generation stopped</div> : null}
                  {message.role === "assistant" && message.debug ? <MessageDebugBubble debug={message.debug} {...(message.largeFileUsage ? { largeFileUsage: message.largeFileUsage } : {})} /> : null}
                  {message.role === "assistant" && message.status !== "streaming" ? (
                    <MessageActions
                      message={message}
                      allowRetry={message.id === lastAssistantId && !running}
                      onRetry={() => retryLast(message)}
                    />
                  ) : null}
                </div>
              </article>
            ))}
            <div ref={bottomRef} />
          </div>
        )}
      </div>

      <div className="composer-wrap">
        {configError ? <div className="composer-alert">Server setup unavailable: {configError}</div> : null}
        {attachmentError ? <div className="composer-alert" role="alert">{attachmentError}</div> : null}
        {cacheNotice ? (
          <div className="composer-cache-notice">
            <Database size={14} />
            <span>{cacheNotice}</span>
            <button type="button" className="text-button" onClick={() => setCacheNotice(null)}>Dismiss</button>
          </div>
        ) : null}
        {!configLoading && config && !providerReady ? (
          <div className="composer-alert">
            {config.providers[settings.provider].status}. <Link to="/settings">Review settings</Link>
          </div>
        ) : null}
        {proRegionProblem ? (
          <div className="composer-alert" role="alert">
            {proRegionProblem} <Link to="/settings">Open settings</Link>
          </div>
        ) : null}
        <form className="composer" onSubmit={submit}>
          {pendingAttachments.length > 0 || processingFiles ? (
            <div className="pending-attachments" aria-label="Files ready to attach">
              {pendingAttachments.map((attachment) => (
                <div className="pending-attachment" key={attachment.id} title={attachmentTitle(attachment)}>
                  <span className="pending-file-icon"><AttachmentIcon attachment={attachment} /></span>
                  <div><strong>{attachment.name}</strong><small>{attachmentDetail(attachment)}</small></div>
                  <button type="button" onClick={() => removePendingAttachment(attachment)} aria-label={`Remove ${attachment.name}`}><X size={14} /></button>
                </div>
              ))}
              {processingFiles ? (
                <div className="attachment-processing">
                  <LoaderCircle size={15} aria-hidden="true" />
                  {/* Announced: the file and the stage. The counts beside it are not, as they change many times a second. */}
                  <span className="visually-hidden" role="status">{fileStage ?? "Preparing files"}</span>
                  <span>{fileProgress ?? "Preparing files…"}</span>
                </div>
              ) : null}
            </div>
          ) : null}
          <div className="composer-main">
            <input
              ref={fileInputRef}
              className="file-input"
              type="file"
              multiple
              accept={ATTACHMENT_ACCEPT}
              onChange={(event) => void addFiles(event.target.files)}
              aria-label="Attach files"
              disabled={running || preparing || processingFiles}
            />
            <button
              type="button"
              className="attach-button"
              onClick={() => fileInputRef.current?.click()}
              disabled={running || preparing || processingFiles}
              aria-label="Choose files"
              title="Attach PDF, Markdown, JSON, text, log, CSV, DOCX, or PPTX to read. To make a PPTX into a template, use PPTX Studio"
            >
              {processingFiles ? <LoaderCircle className="spin" size={18} /> : <Paperclip size={18} />}
            </button>
            <ComposerTools
              interactionMode={usesInteractions(settings)}
              selected={selectedTool}
              onSelect={setSelectedTool}
              disabled={running || preparing}
            />
            <textarea
              ref={textareaRef}
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={handleComposerKeyDown}
              rows={1}
              placeholder={composerPlaceholder(selectedTool, pendingAttachments.length > 0)}
              aria-label="Message"
              disabled={running || preparing}
            />
            {running ? (
              <button type="button" className="send-button stop-button" onClick={() => abortRef.current?.abort()} aria-label="Stop generating">
                <Square size={15} fill="currentColor" />
              </button>
            ) : (
              <button type="submit" className="send-button" disabled={!canSend} aria-label="Send message">
                {preparing ? <LoaderCircle className="spin" size={17} /> : <ArrowUp size={19} />}
              </button>
            )}
          </div>
        </form>
        <p className="composer-footnote">
          Enter to send · Tools stay on until you switch · Attach up to 10 files
          {largeFilesLimits ? ` · Files up to ${Math.round(largeFilesLimits.maxUploadBytes / 1024 / 1024)} MB; large ones are searched on the server` : " / 20 MB"}
        </p>
      </div>
    </div>
  );
}
