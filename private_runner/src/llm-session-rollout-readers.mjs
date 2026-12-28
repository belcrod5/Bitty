import { promises as fs } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { codexQuestionReplyText } from "./codex-user-input.mjs";
import { createLlmSessionHistoryPageReader } from "./llm-session-history-page-reader.mjs";
import { openLlmSessionRollout, withLlmSessionRollout } from "./llm-session-rollout-file.mjs";
import { parseLlmSessionRelationship } from "./llm-session-metadata.mjs";


export function createLlmSessionRolloutReaders(deps) {
  const {
    makeApiError,
    normalizeReasoningEffort,
    normalizeSessionUpdatedAt,
    normalizeTokenCount,
    parseOpenAICodexModelRef,
    sessionMessagesPageSize,
    sessionRolloutMaxReadBytes,
    sessionSummaryHeadMaxReadBytes,
    sessionSummaryTailMaxReadBytes,
  } = deps;

  function normalizeSessionMessagesLimit(rawLimit) {
    const value = String(rawLimit ?? "").trim();
    if (!value) return sessionMessagesPageSize;
    if (value.toLowerCase() === "all" || value === "0") {
      throw makeApiError(400, "invalid_limit", `limit must be between 1 and ${sessionMessagesPageSize}`);
    }
    const n = Number.parseInt(value, 10);
    if (!Number.isFinite(n) || n <= 0) {
      throw makeApiError(400, "invalid_limit", `limit must be between 1 and ${sessionMessagesPageSize}`);
    }
    return Math.min(sessionMessagesPageSize, n);
  }

  function extractSessionMessageTextChunksFromContent(rawContent) {
    if (typeof rawContent === "string") {
      const text = rawContent.trim();
      return text ? [text] : [];
    }
    const content = Array.isArray(rawContent) ? rawContent : [];
    const chunks = [];
    for (const item of content) {
      if (!item || typeof item !== "object") continue;
      const type = String(item?.type || "").trim().toLowerCase();
      if (type === "localimage") {
        continue;
      }
      const text = String(item?.text || item?.value || "").trim();
      if (!text) continue;
      chunks.push(text);
    }
    return chunks;
  }

  function normalizeSessionMessageRole(rawRole) {
    const role = String(rawRole || "").trim().toLowerCase();
    if (role === "user" || role === "assistant") return role;
    return "";
  }

  function shouldSkipSessionMessage(role, content) {
    const normalizedRole = normalizeSessionMessageRole(role);
    if (!normalizedRole) return true;
    const text = String(content || "").trim();
    if (!text) return true;
    return false;
  }

  function buildSessionToolMessageFromCallPayload(payload) {
    if (!payload || typeof payload !== "object") return "";
    const toolName = String(payload?.name || payload?.toolName || payload?.tool_name || "").trim();
    if (!toolName) return "";
    return `tool : ${toolName}`;
  }

  function parseSessionResponseItem(parsed) {
    if (String(parsed?.type || "") !== "response_item") return null;
    const payload = parsed?.payload && typeof parsed.payload === "object" ? parsed.payload : null;
    if (!payload) return null;
    const payloadType = String(payload?.type || "").trim().toLowerCase();
    const at = normalizeSessionUpdatedAt(parsed?.timestamp || payload?.timestamp) || "";
    if (["function_call_output", "custom_tool_call_output"].includes(payloadType) && Array.isArray(payload.output)) {
      const imageCount = payload.output.filter((block) => ["input_image", "inputImage", "image"].includes(block?.type)).length;
      if (!imageCount) return null;
      const nativeItemId = String(payload.call_id || payload.callId || "").trim();
      return { message: { role: "assistant", content: "", at, kind: "image",
        ...(nativeItemId ? { itemId: nativeItemId } : {}),
        imageItem: { id: nativeItemId, type: "mcpToolCall", result: {
          content: Array.from({ length: Math.min(8, imageCount) }, () => ({ type: "image" })),
        } } }, pairRole: "", confirmedUserText: false };
    }
    if (payloadType === "image_generation_call") {
      const nativeItemId = String(payload.id || "").trim();
      return { message: { role: "assistant", content: "", at, kind: "image",
        ...(nativeItemId ? { itemId: nativeItemId } : {}),
        imageItem: { id: nativeItemId, type: "imageGeneration", status: payload.status,
          ...(payload.saved_path ? { savedPath: payload.saved_path } : {}),
          ...(payload.file_id ? { fileId: payload.file_id } : {}) } }, pairRole: "", confirmedUserText: false };
    }
    if (payloadType === "status_log") {
      const content = String(payload?.message || payload?.text || "").trim();
      if (!content || shouldSkipSessionMessage("assistant", content)) return null;
      return {
        message: {
          role: "assistant",
          content,
          at,
          kind: "status_log",
          itemId: String(payload?.id || "").trim() || undefined,
        },
        pairRole: "",
        confirmedUserText: false,
      };
    }
    if (payloadType !== "message") return null;
    const blocks = Array.isArray(payload.content) ? payload.content : [];
    const framing = new Set();
    const framedPaths = [];
    // Codex serializes localImage as this exact three-block framing. A user's
    // ordinary text that resembles an image tag must remain ordinary text.
    if (payload.role === "user") for (let index = 0; index + 2 < blocks.length; index += 1) {
      const open = blocks[index];
      const image = blocks[index + 1];
      const close = blocks[index + 2];
      const match = open?.type === "input_text" && open.text?.match(/^<image name=\[Image #\d+\] path="([\s\S]+)">$/);
      if (match && image?.type === "input_image" && close?.type === "input_text" && close.text === "</image>") {
        framedPaths.push(match[1]);
        framing.add(index); framing.add(index + 2);
      }
    }
    const chunks = extractSessionMessageTextChunksFromContent(Array.isArray(payload.content)
      ? blocks.filter((_block, index) => !framing.has(index)) : payload.content);
    const nativeImagePaths = [...framedPaths, ...blocks
      .filter((block) => String(block?.type || "").toLowerCase() === "localimage" && typeof block.path === "string")
      .map((block) => block.path)].slice(0, 32);
    const content = chunks.join("\n\n").trim();
    if (!content && !nativeImagePaths.length) return null;
    const role = normalizeSessionMessageRole(payload?.role);
    if (!role) {
      return {
        message: {
          role: "assistant",
          content,
          at,
          kind: "unclassified_context",
          itemId: String(payload?.id || "").trim() || undefined,
          ...(nativeImagePaths.length ? { nativeImagePaths } : {}),
        },
        pairRole: "",
        confirmedUserText: false,
      };
    }
    if (shouldSkipSessionMessage(role, content) && !nativeImagePaths.length) return null;
    // Codex CLI 0.151 paginated rollouts can omit event_msg:user_message.
    // Injected context also uses role=user, so user.text is the authoritative
    // marker for a prompt that can stand alone without its historical event pair.
    const contentItemKinds = payload
      ?.internal_chat_message_metadata_passthrough?.content_item_kinds;
    return {
      message: {
        role,
        content,
        at,
        itemId: String(payload?.id || "").trim() || undefined,
        ...(nativeImagePaths.length ? { nativeImagePaths } : {}),
      },
      pairRole: role,
      confirmedUserText: role === "user"
        && Array.isArray(contentItemKinds)
        && contentItemKinds.includes("user.text"),
    };
  }

  function parseSessionMessageFromEventItem(parsed) {
    if (String(parsed?.type || "") !== "event_msg") return null;
    const payload = parsed?.payload && typeof parsed.payload === "object" ? parsed.payload : null;
    if (!payload) return null;
    const eventType = String(payload?.type || "").trim();
    if (eventType === "image_generation_end") {
      const nativeItemId = String(payload.call_id || "").trim();
      return { role: "assistant", content: "", at: normalizeSessionUpdatedAt(parsed.timestamp) || "", kind: "image",
        ...(nativeItemId ? { itemId: nativeItemId } : {}),
        imageItem: { id: nativeItemId, type: "imageGeneration", status: payload.status,
          ...(payload.saved_path ? { savedPath: payload.saved_path } : {}),
          ...(payload.file_id ? { fileId: payload.file_id } : {}) } };
    }
    if (eventType === "item_completed" && payload.item?.type === "UserMessage") {
      const content = codexQuestionReplyText(payload.item);
      return content && payload.item.id ? { role: "user", content, itemId: payload.item.id,
        at: normalizeSessionUpdatedAt(parsed.timestamp) || "" } : null;
    }
    if (eventType === "item_completed" && payload.item?.type === "AgentMessage" && payload.item.questions?.length) {
      const item = payload.item;
      return { role: "assistant", content: extractSessionMessageTextChunksFromContent(item.content).join("\n\n"),
        at: normalizeSessionUpdatedAt(parsed.timestamp) || "", itemId: item.id, questions: item.questions };
    }
    if (eventType !== "user_message" && eventType !== "agent_message") return null;
    const role = eventType === "user_message" ? "user" : "assistant";
    const content = String(payload?.message || "").trim();
    const nativeImagePaths = (Array.isArray(payload.local_images) ? payload.local_images : [])
      .map((value) => typeof value === "string" ? value : value?.path).filter((value) => typeof value === "string").slice(0, 32);
    if (shouldSkipSessionMessage(role, content) && !nativeImagePaths.length) return null;
    const at = normalizeSessionUpdatedAt(parsed?.timestamp || payload?.timestamp) || "";
    return {
      role,
      content,
      at,
      ...(nativeImagePaths.length ? { nativeImagePaths } : {}),
    };
  }

  function extractToolWorkingDirectory(parsed) {
    if (String(parsed?.type || "") !== "response_item") return "";
    const payload = parsed?.payload && typeof parsed.payload === "object" ? parsed.payload : null;
    const payloadType = String(payload?.type || "").trim().toLowerCase();
    if (!payload || (payloadType !== "custom_tool_call" && payloadType !== "function_call")) return "";
    const input = payload?.input ?? payload?.arguments;
    if (input && typeof input === "object") {
      return String(input?.workdir || input?.cwd || "").trim();
    }
    const inputText = String(input || "");
    const match = inputText.match(
      /[,{]\s*["']?(?:workdir|cwd)["']?\s*:\s*(?:"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)'|`((?:\\.|[^`\\])*)`)/
    );
    if (!match) return "";
    try {
      if (match[1] !== undefined) {
        return String(JSON.parse(`"${match[1]}"`) || "").trim();
      }
      return String(match[2] ?? match[3] ?? "")
        .replace(/\\(['`\\])/g, "$1")
        .trim();
    } catch {
      return "";
    }
  }

  async function resolveGitWorkingDirectory(rawDirectory) {
    const source = String(rawDirectory || "").trim();
    if (!source || !path.isAbsolute(source)) return { directory: source, isGitRoot: false };
    let current = path.resolve(source);
    try {
      if (!(await fs.stat(current)).isDirectory()) current = path.dirname(current);
    } catch {
      return { directory: current, isGitRoot: false };
    }
    while (true) {
      try {
        await fs.stat(path.join(current, ".git"));
        return { directory: current, isGitRoot: true };
      } catch {
        const parent = path.dirname(current);
        if (parent === current) {
          return { directory: path.resolve(source), isGitRoot: false };
        }
        current = parent;
      }
    }
  }

  async function readRolloutTail(filePath, maxBytes) {
    const handle = await openLlmSessionRollout(filePath);
    try {
      const size = Number((await handle.stat()).size || 0);
      const start = Math.max(0, size - maxBytes);
      const buffer = Buffer.alloc(size - start);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, start);
      // Skip a partial record at the start of the window.
      const newline = start > 0 ? buffer.indexOf(0x0a) : -1;
      if (start > 0 && newline < 0) return { text: "", truncated: true };
      return { text: buffer.toString("utf8", newline + 1, bytesRead), truncated: start > 0 };
    } finally {
      await handle.close().catch(() => {});
    }
  }

  async function readRolloutHeadTextWithByteLimit(filePath, maxBytes) {
    const handle = await openLlmSessionRollout(filePath);
    try {
      const readLength = Math.max(0, Math.min(Number((await handle.stat()).size || 0), maxBytes));
      if (readLength <= 0) return "";
      const buffer = Buffer.alloc(readLength);
      const { bytesRead } = await handle.read(buffer, 0, readLength, 0);
      if (!bytesRead) return "";
      return buffer.toString("utf8", 0, bytesRead);
    } finally {
      await handle.close().catch(() => {});
    }
  }

  const sessionHeaderCache = new Map();

  async function readSessionHeaderContext(handle, stat) {
    let cacheKey = "";
    let isSubagent = false;
    let parentSessionId = "";
    let lastTaskStartedAt = "";
    let boundaryTimestamp = "";
    let boundaryFound = false;
    let linesAfterBoundary = 0;
    let position = 0;
    let carry = "";
    let skippingOversizedLine = false;
    const decoder = new TextDecoder();
    const workingDirectoryCandidates = [];
    while (position < Number(stat.size || 0)) {
      const chunk = Buffer.alloc(Math.min(64 * 1024, Number(stat.size || 0) - position));
      const { bytesRead } = await handle.read(chunk, 0, chunk.length, position);
      if (!bytesRead) break;
      if (position === 0) {
        const headHash = createHash("sha256")
          .update(chunk.subarray(0, Math.min(bytesRead, 4096)))
          .digest("hex")
          .slice(0, 24);
        cacheKey = `${stat.dev}:${stat.ino}:${headHash}`;
        const cached = sessionHeaderCache.get(cacheKey);
        if (cached) return cached;
      }
      position += bytesRead;
      let decoded = decoder.decode(chunk.subarray(0, bytesRead), { stream: position < Number(stat.size || 0) });
      if (skippingOversizedLine) {
        const newline = decoded.indexOf("\n");
        if (newline < 0) continue;
        decoded = decoded.slice(newline + 1);
        skippingOversizedLine = false;
      }
      carry += decoded;
      let newline = carry.indexOf("\n");
      while (newline >= 0) {
        const line = carry.slice(0, newline).replace(/\r$/, "");
        carry = carry.slice(newline + 1);
        newline = carry.indexOf("\n");
        if (!line.trim() || Buffer.byteLength(line) > 256 * 1024) continue;
        let parsed;
        try {
          parsed = JSON.parse(line);
        } catch {
          continue;
        }
        if (String(parsed?.type || "") === "session_meta") {
          const payload = parsed?.payload && typeof parsed.payload === "object" ? parsed.payload : {};
          ({ isSubagent, parentSessionId } = parseLlmSessionRelationship(payload));
          if (!isSubagent) {
            const result = { isSubagent: false, parentSessionId: "", boundaryTimestamp: "", workingDirectory: "" };
            sessionHeaderCache.clear();
            sessionHeaderCache.set(cacheKey, result);
            return result;
          }
        }
        if (!isSubagent) continue;
        if (
          String(parsed?.type || "") === "event_msg"
          && String(parsed?.payload?.type || "") === "task_started"
          && !boundaryFound
        ) {
          lastTaskStartedAt = String(parsed?.timestamp || parsed?.payload?.timestamp || "");
        }
        const isChildBoundary = String(parsed?.type || "") === "inter_agent_communication";
        if (!boundaryFound && isChildBoundary) {
          boundaryFound = true;
          boundaryTimestamp = lastTaskStartedAt;
        }
        if (!boundaryFound) continue;
        linesAfterBoundary += 1;
        const workingDirectory = extractToolWorkingDirectory(parsed);
        if (workingDirectory) workingDirectoryCandidates.push(workingDirectory);
        if (workingDirectoryCandidates.length >= 16 || linesAfterBoundary >= 256) break;
      }
      if (workingDirectoryCandidates.length >= 16 || linesAfterBoundary >= 256) break;
      if (carry.length > 256 * 1024) {
        carry = "";
        skippingOversizedLine = true;
      }
    }
    let workingDirectory = "";
    if (workingDirectoryCandidates.length > 0) {
      const resolved = await Promise.all(workingDirectoryCandidates.map(resolveGitWorkingDirectory));
      workingDirectory = resolved.find((item) => item.isGitRoot)?.directory || resolved.at(-1)?.directory || "";
    }
    const result = {
      isSubagent,
      parentSessionId,
      boundaryTimestamp,
      workingDirectory,
    };
    sessionHeaderCache.clear();
    sessionHeaderCache.set(cacheKey, result);
    return result;
  }

  const readSessionMessagesFromRolloutFile = createLlmSessionHistoryPageReader({
    makeApiError,
    normalizeSessionMessagesLimit,
    normalizeSessionUpdatedAt,
    parseSessionMessageFromEventItem,
    parseSessionResponseItem,
    readSessionHeaderContext,
  });

  async function readSessionFirstUserMessageFromRolloutFile(filePath, opts = {}) {
    const maxBytes = Math.max(
      16 * 1024,
      Number(opts?.maxBytes || sessionSummaryHeadMaxReadBytes)
    );
    let text = "";
    try {
      text = await readRolloutHeadTextWithByteLimit(filePath, maxBytes);
    } catch (err) {
      if (String(err?.code || "").toUpperCase() === "ENOENT") {
        return "";
      }
      throw err;
    }
    if (!text) return "";
    const lines = text.split(/\r?\n/).filter((line) => line.trim().length > 0);
    let responseItemFallback = "";
    for (const line of lines) {
      let parsed = null;
      try {
        parsed = JSON.parse(line);
      } catch {
        continue;
      }
      const eventMessage = parseSessionMessageFromEventItem(parsed);
      if (eventMessage && eventMessage.role === "user") {
        return String(eventMessage.content || "").trim();
      }

      const responseItem = parseSessionResponseItem(parsed);
      if (!responseItemFallback && responseItem?.confirmedUserText) {
        responseItemFallback = String(responseItem.message.content || "").trim();
      }
    }
    // Prefer the historical event when both forms exist; the fallback keeps
    // saved sessions readable without requiring support for running an old CLI.
    return responseItemFallback;
  }

  function parseSessionMetaFromRolloutText(text, opts = {}) {
    const preferLastTurnContext = opts.preferLastTurnContext === true;
    if (!text) {
      return {
        sessionMetaModelProvider: "",
        sessionMetaModelRef: "",
        sessionMetaReasoningEffort: "",
        turnContextModelRef: "",
        turnContextReasoningEffort: "",
      };
    }
    const lines = text.split(/\r?\n/).filter((line) => line.trim().length > 0);
    let sessionMetaModelProvider = "";
    let sessionMetaModelRef = "";
    let sessionMetaReasoningEffort = "";
    let turnContextModelRef = "";
    let turnContextReasoningEffort = "";

    for (const line of lines) {
      if (!line.includes("\"session_meta\"") && !line.includes("\"turn_context\"")) continue;
      let parsed = null;
      try {
        parsed = JSON.parse(line);
      } catch {
        continue;
      }
      const type = String(parsed?.type || "").trim();
      if (type === "session_meta") {
        const payload = parsed?.payload && typeof parsed.payload === "object" ? parsed.payload : {};
        const modelProvider = String(payload?.model_provider || "").trim().toLowerCase();
        const modelRef = String(payload?.model_ref || "").trim();
        const reasoningEffort = normalizeReasoningEffort(payload?.reasoning_effort, { warnInvalid: false }) || "";
        if (modelProvider && !sessionMetaModelProvider) {
          sessionMetaModelProvider = modelProvider;
        }
        if (modelRef && !sessionMetaModelRef) {
          sessionMetaModelRef = modelRef;
        }
        if (reasoningEffort && !sessionMetaReasoningEffort) {
          sessionMetaReasoningEffort = reasoningEffort;
        }
        continue;
      }
      if (type !== "turn_context") continue;
      const payload = parsed?.payload && typeof parsed.payload === "object" ? parsed.payload : {};
      const rawModelRef = String(
        payload?.model
        || payload?.collaboration_mode?.settings?.model
        || ""
      ).trim();
      let parsedTurnModelRef = "";
      if (rawModelRef) {
        if (rawModelRef.includes("/")) {
          parsedTurnModelRef = rawModelRef;
        } else if (!sessionMetaModelProvider || sessionMetaModelProvider === "openai") {
          try {
            parsedTurnModelRef = parseOpenAICodexModelRef(rawModelRef).modelRef;
          } catch {
            parsedTurnModelRef = rawModelRef;
          }
        } else {
          parsedTurnModelRef = rawModelRef;
        }
      }
      if (parsedTurnModelRef && (preferLastTurnContext || !turnContextModelRef)) {
        turnContextModelRef = parsedTurnModelRef;
      }
      const parsedTurnReasoningEffort = normalizeReasoningEffort(
        payload?.effort ?? payload?.collaboration_mode?.settings?.reasoning_effort,
        { warnInvalid: false }
      ) || "";
      if (parsedTurnReasoningEffort && (preferLastTurnContext || !turnContextReasoningEffort)) {
        turnContextReasoningEffort = parsedTurnReasoningEffort;
      }
    }

    return {
      sessionMetaModelProvider,
      sessionMetaModelRef,
      sessionMetaReasoningEffort,
      turnContextModelRef,
      turnContextReasoningEffort,
    };
  }

  async function readSessionMetaFromRolloutFile(filePath, opts = {}) {
    const headMaxBytes = Math.max(
      16 * 1024,
      Number(opts?.maxBytes || sessionSummaryHeadMaxReadBytes)
    );
    const tailMaxBytes = Math.max(
      16 * 1024,
      Number(opts?.tailMaxBytes || sessionSummaryTailMaxReadBytes)
    );
    let headText = "";
    try {
      headText = await readRolloutHeadTextWithByteLimit(filePath, headMaxBytes);
    } catch (err) {
      if (String(err?.code || "").toUpperCase() === "ENOENT") {
        return { modelRef: "", reasoningEffort: "" };
      }
      throw err;
    }
    if (!headText) return { modelRef: "", reasoningEffort: "" };

    const headMeta = parseSessionMetaFromRolloutText(headText, { preferLastTurnContext: false });

    let rolloutFileSize = 0;
    try {
      const handle = await openLlmSessionRollout(filePath);
      try { rolloutFileSize = Number((await handle.stat()).size || 0); }
      finally { await handle.close(); }
    } catch {}

    const maxTailSearchBytes = Math.max(
      tailMaxBytes,
      Math.min(
        Math.max(tailMaxBytes, Number(opts?.tailSearchMaxBytes || sessionRolloutMaxReadBytes)),
        rolloutFileSize || 0
      )
    );
    const parseTailMeta = async (readBytes) => {
      let tailText = "";
      try {
        tailText = (await readRolloutTail(filePath, readBytes)).text;
      } catch {
        return parseSessionMetaFromRolloutText("", { preferLastTurnContext: true });
      }
      return parseSessionMetaFromRolloutText(tailText, { preferLastTurnContext: true });
    };

    let tailReadBytes = tailMaxBytes;
    let tailMeta = await parseTailMeta(tailReadBytes);
    while (
      (rolloutFileSize > tailReadBytes)
      && (tailReadBytes < maxTailSearchBytes)
      && !tailMeta.turnContextModelRef
      && !tailMeta.turnContextReasoningEffort
    ) {
      tailReadBytes = Math.min(maxTailSearchBytes, tailReadBytes * 2);
      tailMeta = await parseTailMeta(tailReadBytes);
    }

    const sessionMetaModelRef = headMeta.sessionMetaModelRef || tailMeta.sessionMetaModelRef;
    const sessionMetaReasoningEffort = (
      headMeta.sessionMetaReasoningEffort || tailMeta.sessionMetaReasoningEffort
    );
    const turnContextModelRef = tailMeta.turnContextModelRef || headMeta.turnContextModelRef;
    const turnContextReasoningEffort = (
      tailMeta.turnContextReasoningEffort || headMeta.turnContextReasoningEffort
    );

    if (!sessionMetaModelRef && !sessionMetaReasoningEffort && !turnContextModelRef && !turnContextReasoningEffort) {
      return { modelRef: "", reasoningEffort: "" };
    }

    return {
      modelRef: turnContextModelRef || sessionMetaModelRef,
      reasoningEffort: turnContextReasoningEffort || sessionMetaReasoningEffort,
    };
  }

  function parseSessionContextUsageFromTokenCountPayload(payload) {
    if (!payload || typeof payload !== "object") return null;
    if (String(payload?.type || "").trim() !== "token_count") return null;
    const info = payload?.info && typeof payload.info === "object" ? payload.info : null;
    if (!info) return null;
    const lastUsage = info?.last_token_usage && typeof info.last_token_usage === "object"
      ? info.last_token_usage
      : null;
    if (!lastUsage) return null;
    const contextWindowTokens = normalizeTokenCount(info?.model_context_window);
    if (contextWindowTokens <= 0) return null;
    const inputTokens = normalizeTokenCount(lastUsage?.input_tokens);
    const outputTokens = normalizeTokenCount(lastUsage?.output_tokens);
    const totalTokens = normalizeTokenCount(lastUsage?.total_tokens) || Math.max(0, inputTokens + outputTokens);
    if (totalTokens <= 0) return null;
    const cachedInputTokens = normalizeTokenCount(lastUsage?.cached_input_tokens);
    const reasoningOutputTokens = normalizeTokenCount(lastUsage?.reasoning_output_tokens);
    const usedRatio = Math.max(0, Math.min(1, totalTokens / contextWindowTokens));
    const usedPct = Math.max(0, Math.min(100, Math.round(usedRatio * 100)));
    return {
      inputTokens,
      outputTokens,
      totalTokens,
      cachedInputTokens,
      reasoningOutputTokens,
      contextWindowTokens,
      usedRatio,
      usedPct,
    };
  }

  function normalizeContextUsageSnapshot(rawUsage) {
    if (!rawUsage || typeof rawUsage !== "object") return null;
    const inputTokens = normalizeTokenCount(rawUsage?.inputTokens ?? rawUsage?.input_tokens);
    const outputTokens = normalizeTokenCount(rawUsage?.outputTokens ?? rawUsage?.output_tokens);
    const totalTokens = normalizeTokenCount(rawUsage?.totalTokens ?? rawUsage?.total_tokens)
      || Math.max(0, inputTokens + outputTokens);
    const cachedInputTokens = normalizeTokenCount(rawUsage?.cachedInputTokens ?? rawUsage?.cached_input_tokens);
    const reasoningOutputTokens = normalizeTokenCount(rawUsage?.reasoningOutputTokens ?? rawUsage?.reasoning_output_tokens);
    const contextWindowTokens = normalizeTokenCount(
      rawUsage?.contextWindowTokens
      ?? rawUsage?.context_window_tokens
      ?? rawUsage?.context_window
      ?? rawUsage?.modelContextWindow
      ?? rawUsage?.model_context_window
    );
    if (totalTokens <= 0 || contextWindowTokens <= 0) return null;
    const rawUsedRatio = Number(rawUsage?.usedRatio ?? rawUsage?.used_ratio);
    const usedRatio = Number.isFinite(rawUsedRatio)
      ? Math.max(0, Math.min(1, rawUsedRatio))
      : Math.max(0, Math.min(1, totalTokens / contextWindowTokens));
    const rawUsedPct = Number(rawUsage?.usedPct ?? rawUsage?.used_pct);
    const usedPct = Number.isFinite(rawUsedPct)
      ? Math.max(0, Math.min(100, Math.round(rawUsedPct)))
      : Math.max(0, Math.min(100, Math.round(usedRatio * 100)));
    return {
      inputTokens,
      outputTokens,
      totalTokens,
      cachedInputTokens,
      reasoningOutputTokens,
      contextWindowTokens,
      usedRatio,
      usedPct,
    };
  }

  function buildTokenCountPayloadFromContextUsage(rawUsage) {
    const usage = normalizeContextUsageSnapshot(rawUsage);
    if (!usage) return null;
    const tokenUsage = {
      input_tokens: usage.inputTokens,
      cached_input_tokens: usage.cachedInputTokens,
      output_tokens: usage.outputTokens,
      reasoning_output_tokens: usage.reasoningOutputTokens,
      total_tokens: usage.totalTokens,
    };
    return {
      type: "token_count",
      info: {
        total_token_usage: tokenUsage,
        last_token_usage: tokenUsage,
        model_context_window: usage.contextWindowTokens,
      },
    };
  }

  async function readSessionContextUsageFromRolloutFile(filePath, opts = {}) {
    const maxBytes = Math.max(
      16 * 1024,
      Number(opts?.maxBytes || sessionRolloutMaxReadBytes)
    );
    // Recent token_count records normally fit in one chunk. Keep the original
    // search bound for long tool output and records crossing the chunk boundary.
    let readBytes = Math.min(64 * 1024, maxBytes);
    while (true) {
      let tail;
      try {
        tail = await readRolloutTail(filePath, readBytes);
      } catch (err) {
        if (String(err?.code || "").toUpperCase() === "ENOENT") return null;
        throw err;
      }
      const lines = tail.text.split("\n");
      for (let i = lines.length - 1; i >= 0; i -= 1) {
        if (!lines[i].trim()) continue;
        let parsed;
        try {
          parsed = JSON.parse(lines[i]);
        } catch {
          continue;
        }
        if (String(parsed?.type || "").trim() !== "event_msg") continue;
        const contextUsage = parseSessionContextUsageFromTokenCountPayload(parsed?.payload);
        if (contextUsage) return contextUsage;
      }
      if (!tail.truncated || readBytes >= maxBytes) return null;
      readBytes = maxBytes;
    }
  }

  async function readCliSessionSummaryFromRolloutFile(filePath) {
    return withLlmSessionRollout(filePath, async (readablePath) => {
      const [firstUserMessage, contextUsage, meta] = await Promise.all([
        readSessionFirstUserMessageFromRolloutFile(readablePath, {
          maxBytes: sessionSummaryHeadMaxReadBytes,
        }),
        readSessionContextUsageFromRolloutFile(readablePath, {
          maxBytes: sessionSummaryTailMaxReadBytes,
        }),
        readSessionMetaFromRolloutFile(readablePath, {
          maxBytes: sessionSummaryHeadMaxReadBytes,
        }),
      ]);
      return {
        firstUserMessage: String(firstUserMessage || "").trim(),
        contextUsage: contextUsage || null,
        modelRef: String(meta?.modelRef || "").trim(),
        reasoningEffort: String(meta?.reasoningEffort || "").trim(),
      };
    });
  }

  return {
    buildTokenCountPayloadFromContextUsage,
    normalizeSessionMessagesLimit,
    readCliSessionSummaryFromRolloutFile,
    readSessionContextUsageFromRolloutFile,
    readSessionMetaFromRolloutFile,
    readSessionMessagesFromRolloutFile,
  };
}
