import type {
  ChatImageMimeType,
  ChatRequestFilePart,
  ChatStreamRequest,
  ChatToolId,
  MessageRole,
  ProviderId,
} from "../../shared/contracts.js";
import type { ModelOption, RegionOption } from "../../shared/contracts.js";
import { IMAGE_MODEL_ID, IMAGE_MODEL_REGION, isChatToolId, normalizeImageMimeType } from "../../shared/chat-tools.js";
import { parseInteractionOptions } from "../../shared/interactions.js";
import { gemini4RegionProblem, isGemini4Model } from "../../shared/gemini-4.js";
import { isDocumentId } from "../../packages/large-files/src/index.js";
import { PRESENTATION_TEMPLATE_ID } from "../../shared/presentations.js";

const MAX_HISTORY_MESSAGES = 200;
const MAX_TOTAL_CHARACTERS = 1_000_000;
const MAX_SYSTEM_CHARACTERS = 20_000;
const MAX_FILES_PER_MESSAGE = 10;
const MAX_FILES_PER_REQUEST = 30;
const MAX_TOTAL_INLINE_DATA_CHARACTERS = 28_000_000;
/**
 * Text of attached files, counted apart from typed text. The browser sends a file as it is up to
 * the large-file threshold (LARGE_FILES_SERVER_THRESHOLD_KB) and keeps up to 20 MB of files, so
 * this is that budget, like the inline PDF limit above.
 */
const MAX_TOTAL_TEXT_FILE_CHARACTERS = 21_000_000;
/**
 * The lowest token threshold for large files a request may carry (Settings → Large files, the
 * browser's MIN_INLINE_TOKENS): below it, almost every file would be searched.
 */
const MIN_LARGE_FILES_INLINE_TOKENS = 1_000;
const CACHED_CONTENT_PATTERN = /^projects\/[A-Za-z0-9._-]+\/locations\/([a-z0-9-]+)\/cachedContents\/[A-Za-z0-9_-]+$/;

function isRole(value: unknown): value is MessageRole {
  return value === "user" || value === "assistant";
}

function fail(message: string): never {
  throw new Error(message);
}

export function validateChatRequest(
  body: unknown,
  catalogs: { vertexModels: ModelOption[]; geminiModels: ModelOption[]; regions: RegionOption[] },
): ChatStreamRequest {
  if (!body || typeof body !== "object") fail("A JSON request body is required.");
  const input = body as Record<string, unknown>;
  const provider = input.provider;
  if (provider !== "vertex" && provider !== "gemini") {
    fail("provider must be either vertex or gemini.");
  }
  const providerId: ProviderId = provider;
  const interactions = input.interactions === undefined ? undefined : parseInteractionOptions(input.interactions);
  let interactionProject: string | undefined;
  if (input.interactionProject !== undefined) {
    if (!interactions || providerId !== "vertex" || typeof input.interactionProject !== "string" || !/^[A-Za-z0-9._-]+$/.test(input.interactionProject) || input.interactionProject.length > 128) fail("Invalid interactionProject.");
    interactionProject = input.interactionProject;
  }
  let previousInteractionId: string | undefined;
  if (input.previousInteractionId !== undefined) {
    if (!interactions?.stateful || !interactions.store) fail("previousInteractionId requires stored, stateful Interactions.");
    if (typeof input.previousInteractionId !== "string" || !input.previousInteractionId.trim() || input.previousInteractionId.length > 4096 || /[\s\x00-\x1f]/.test(input.previousInteractionId)) fail("Invalid previousInteractionId.");
    previousInteractionId = input.previousInteractionId;
    if (providerId === "vertex" && !interactionProject) fail("Vertex continuation requires its original interactionProject.");
  }
  let tool: ChatToolId | undefined;
  if (input.tool !== undefined && input.tool !== "") {
    tool = isChatToolId(input.tool) ? input.tool : fail("tool must be image, graph or presentation.");
  }
  let presentationTemplate: string | undefined;
  if (input.presentationTemplate !== undefined && input.presentationTemplate !== "") {
    if (typeof input.presentationTemplate !== "string" || !PRESENTATION_TEMPLATE_ID.test(input.presentationTemplate)) fail("Invalid presentationTemplate.");
    presentationTemplate = input.presentationTemplate;
  }

  // The user's own token threshold for large files. The planner never goes above the server's
  // own, so a larger value is the server's (see requestBudget in document-stream.ts).
  let largeFilesInlineTokens: number | undefined;
  if (input.largeFilesInlineTokens !== undefined) {
    const value = input.largeFilesInlineTokens;
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < MIN_LARGE_FILES_INLINE_TOKENS) {
      fail(`largeFilesInlineTokens must be an integer of at least ${MIN_LARGE_FILES_INLINE_TOKENS}.`);
    }
    largeFilesInlineTokens = value;
  }

  if (input.citationChips !== undefined && typeof input.citationChips !== "boolean") fail("citationChips must be true or false.");
  const citationChips = input.citationChips === true;

  if (typeof input.model !== "string" || !input.model.trim()) fail("model is required.");
  const models = providerId === "vertex" ? catalogs.vertexModels : catalogs.geminiModels;
  let model = input.model.trim();
  if (tool === "image") {
    model = IMAGE_MODEL_ID;
  } else if (!models.some((candidate) => candidate.id === model)) {
    fail(`Model ${model} is not configured for ${providerId}.`);
  }

  let region: string | undefined;
  if (providerId === "vertex") {
    if (typeof input.region !== "string" || !input.region.trim()) fail("region is required for Vertex AI.");
    if (!catalogs.regions.some((candidate) => candidate.id === input.region)) {
      fail(`Region ${input.region} is not configured.`);
    }
    if (interactions && input.region !== "global") fail("Vertex Interactions supports only the global endpoint.");
    region = interactions ? "global" : tool === "image" ? IMAGE_MODEL_REGION : input.region;
  }

  const temperature = Number(input.temperature);
  if (!Number.isFinite(temperature) || temperature < 0 || temperature > 2) {
    fail("temperature must be between 0 and 2.");
  }
  const maxOutputTokens = Number(input.maxOutputTokens);
  if (!Number.isInteger(maxOutputTokens) || maxOutputTokens < 1 || maxOutputTokens > 65_536) {
    fail("maxOutputTokens must be an integer between 1 and 65536.");
  }

  let thinkingLevel: "low" | "high" | undefined;
  if (tool !== "image" && input.thinkingLevel !== undefined) {
    if (input.thinkingLevel !== "low" && input.thinkingLevel !== "high") {
      fail("thinkingLevel must be low or high.");
    }
    thinkingLevel = input.thinkingLevel;
  }

  let cachedContent: string | undefined;
  if (!tool && input.cachedContent !== undefined && input.cachedContent !== "") {
    if (providerId !== "vertex") fail("cachedContent is only supported on Vertex AI.");
    if (typeof input.cachedContent !== "string" || !CACHED_CONTENT_PATTERN.test(input.cachedContent)) {
      fail("cachedContent must be a cachedContents resource name.");
    }
    const cacheRegion = CACHED_CONTENT_PATTERN.exec(input.cachedContent)?.[1];
    if (cacheRegion !== region) {
      fail(`cachedContent lives in ${cacheRegion}, which does not match the request region ${region}.`);
    }
    cachedContent = input.cachedContent;
  }

  if (isGemini4Model(model)) {
    const regionProblem = region ? gemini4RegionProblem(region) : null;
    if (regionProblem) fail(regionProblem);
    if (cachedContent) fail("Gemini 4 does not support explicit context caches. It caches repeated prompt prefixes automatically.");
  }

  const systemInstruction = typeof input.systemInstruction === "string"
    ? input.systemInstruction.trim()
    : "";
  if (systemInstruction.length > MAX_SYSTEM_CHARACTERS) {
    fail(`systemInstruction cannot exceed ${MAX_SYSTEM_CHARACTERS} characters.`);
  }
  if (!Array.isArray(input.messages) || input.messages.length === 0) {
    fail("messages must contain at least one message.");
  }
  if (input.messages.length > MAX_HISTORY_MESSAGES) {
    fail(`messages cannot contain more than ${MAX_HISTORY_MESSAGES} entries.`);
  }

  let totalCharacters = 0;
  let totalFiles = 0;
  let totalInlineDataCharacters = 0;
  let totalTextFileCharacters = 0;
  const messages = input.messages.map((candidate, index) => {
    if (!candidate || typeof candidate !== "object") fail(`messages[${index}] is invalid.`);
    const entry = candidate as Record<string, unknown>;
    if (!isRole(entry.role)) fail(`messages[${index}].role is invalid.`);
    if (typeof entry.content !== "string") fail(`messages[${index}].content is required.`);
    totalCharacters += entry.content.length;
    // An answer about files as the model wrote it, with its citation marks: the tool loop sends it
    // to the model in place of `content`. No request to a model holds both, so the longer of the
    // two is what counts toward the size of the history.
    let modelText: string | undefined;
    if (entry.modelText !== undefined) {
      if (typeof entry.modelText !== "string") fail(`messages[${index}].modelText must be text.`);
      if (entry.role === "assistant" && entry.modelText) {
        modelText = entry.modelText;
        totalCharacters += Math.max(modelText.length - entry.content.length, 0);
      }
    }
    let files: ChatRequestFilePart[] | undefined;
    if (entry.files !== undefined) {
      if (!Array.isArray(entry.files) || entry.files.length === 0 || entry.files.length > MAX_FILES_PER_MESSAGE) {
        fail(`messages[${index}].files must contain between 1 and ${MAX_FILES_PER_MESSAGE} files.`);
      }
      totalFiles += entry.files.length;
      files = entry.files.map((candidateFile, fileIndex) => {
        if (!candidateFile || typeof candidateFile !== "object") {
          fail(`messages[${index}].files[${fileIndex}] is invalid.`);
        }
        const file = candidateFile as Record<string, unknown>;
        if (typeof file.name !== "string" || !file.name.trim() || file.name.length > 255) {
          fail(`messages[${index}].files[${fileIndex}].name is invalid.`);
        }
        if (typeof file.mimeType !== "string" || !/^[\w.+-]+\/[\w.+-]+$/.test(file.mimeType)) {
          fail(`messages[${index}].files[${fileIndex}].mimeType is invalid.`);
        }
        if (file.kind === "text") {
          if (entry.role !== "user") {
            fail(`messages[${index}].files[${fileIndex}] text parts are only supported for user messages.`);
          }
          if (typeof file.text !== "string" || !file.text.trim()) {
            fail(`messages[${index}].files[${fileIndex}].text is required.`);
          }
          totalTextFileCharacters += file.text.length;
          return { kind: "text" as const, name: file.name, mimeType: file.mimeType, text: file.text };
        }
        if (file.kind === "inlineData") {
          const imageMime = normalizeImageMimeType(file.mimeType);
          if (file.mimeType !== "application/pdf" && !imageMime) {
            fail(`messages[${index}].files[${fileIndex}] inlineData must be a PDF or image.`);
          }
          if (file.mimeType === "application/pdf" && entry.role !== "user") {
            fail(`messages[${index}].files[${fileIndex}] PDFs are only supported on user messages.`);
          }
          if (typeof file.data !== "string" || !file.data || file.data.length % 4 !== 0 || /[^A-Za-z0-9+/=]/.test(file.data)) {
            fail(`messages[${index}].files[${fileIndex}].data must be valid base64.`);
          }
          totalInlineDataCharacters += file.data.length;
          return {
            kind: "inlineData" as const,
            name: file.name,
            mimeType: (imageMime ?? "application/pdf") as "application/pdf" | ChatImageMimeType,
            data: file.data,
          };
        }
        if (file.kind === "document") {
          if (entry.role !== "user") {
            fail(`messages[${index}].files[${fileIndex}] large files are only supported on user messages.`);
          }
          if (!isDocumentId(file.documentId)) fail(`messages[${index}].files[${fileIndex}].documentId is invalid.`);
          return { kind: "document" as const, name: file.name, mimeType: file.mimeType, documentId: file.documentId };
        }
        fail(`messages[${index}].files[${fileIndex}].kind is invalid.`);
      });
    }
    if (!entry.content.trim() && !files) fail(`messages[${index}].content is required.`);
    return { role: entry.role, content: entry.content, ...(modelText ? { modelText } : {}), ...(files ? { files } : {}) };
  });
  if (messages.at(-1)?.role !== "user") fail("The last message must be from the user.");
  if (previousInteractionId && messages.some((message) => message.role !== "user")) fail("A stored interaction continuation accepts only new user input, not replayed history.");
  if (totalCharacters > MAX_TOTAL_CHARACTERS) {
    fail(`Conversation history cannot exceed ${MAX_TOTAL_CHARACTERS} characters.`);
  }
  if (totalTextFileCharacters > MAX_TOTAL_TEXT_FILE_CHARACTERS) {
    fail("Text of attached files in the conversation cannot exceed the local 20 MB budget.");
  }
  if (totalFiles > MAX_FILES_PER_REQUEST) {
    fail(`Conversation history cannot contain more than ${MAX_FILES_PER_REQUEST} files.`);
  }
  if (totalInlineDataCharacters > MAX_TOTAL_INLINE_DATA_CHARACTERS) {
    fail("Inline PDF data in the conversation cannot exceed the local 20 MB request budget.");
  }

  return {
    ...(interactions ? { interactions } : {}),
    ...(interactionProject ? { interactionProject } : {}),
    ...(previousInteractionId ? { previousInteractionId } : {}),
    provider: providerId,
    model,
    ...(region ? { region } : {}),
    ...(systemInstruction ? { systemInstruction } : {}),
    temperature,
    maxOutputTokens,
    ...(thinkingLevel ? { thinkingLevel } : {}),
    ...(tool ? { tool } : {}),
    ...(cachedContent ? { cachedContent } : {}),
    ...(presentationTemplate ? { presentationTemplate } : {}),
    ...(largeFilesInlineTokens ? { largeFilesInlineTokens } : {}),
    ...(citationChips ? { citationChips } : {}),
    messages,
  };
}
