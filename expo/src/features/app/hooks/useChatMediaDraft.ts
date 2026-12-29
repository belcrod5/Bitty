import { parseSlashCommandInput } from "../utils/statusText";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { AppState, NativeModules } from "react-native";
import * as Crypto from "expo-crypto";
import * as FileSystem from "expo-file-system/legacy";
import { getAgentBackendStatus } from "../../agent/client";
import { mediaScopeKey, parseMediaImages, type MediaImage, type MediaSend } from "../../agent/media";
import type { RunnerWebSocketManager } from "../../runnerWs/RunnerWebSocketManager";
import { requestChatMedia, uploadChatImage, type MediaConnection, type MediaDraftSnapshot, type MediaServer } from "../utils/chatMedia";
import type { PastedImage } from "./useComposerImagePaste";
import { createChatMediaRetry } from "../utils/chatMediaRetry";
import { chatMediaDraftFiles } from "../utils/chatMediaDraftFiles";
import { chatMediaLocalImagePath } from "../utils/chatMediaLocalPaths";

type Attachment = { uploadId: string; uri?: string; sourceUri?: string; mimeType: string; image?: MediaImage };
type LocalDraft = {
  draftId: string; revision: number; text: string; attachments: Attachment[];
  managed: boolean; operationId?: string; operationRevision?: number; operationText?: string; operationImages?: MediaImage[];
  conflict?: boolean; operationRetryAllowed?: boolean; admitted?: boolean;
};
type Binding = {
  connection: MediaConnection; backendId: string; scopeId: string; server: MediaServer;
  directory: string; file: string; local: LocalDraft; alive: boolean; queue: Promise<unknown>; ioQueue: Promise<unknown>; stagingQueue: Promise<unknown>;
  legacyRevision?: number; inputSupported: boolean;
  uploads: Promise<void>[]; preparing?: { consumer: symbol; cancel: () => void }; error?: string; savedText?: string;
  consumers: Map<symbol, () => void>; registryKey: string; generation: number;
  sendingOperationId?: string; check?: { key: string; promise: Promise<void> }; checkTimer?: ReturnType<typeof setTimeout>;
};

const activeBindings = new Map<string, Binding>();
const sentBindings = new WeakMap<MediaSend, Binding>();
const emptyDraft = { images: [] as Attachment[], busy: false, preparing: false, managed: false, supported: false, unknown: false, error: "" };

async function persist(binding: Binding) {
  const contents = JSON.stringify({ ...binding.local, attachments: binding.local.attachments.map((entry) => {
    const path = chatMediaLocalImagePath(entry.uri);
    if (entry.uri && !path) throw new Error("画像の保存先を確認できませんでした。");
    return { ...entry, uri: path, sourceUri: chatMediaLocalImagePath(entry.sourceUri) ?? entry.sourceUri };
  }) });
  const write = binding.ioQueue.then(async () => {
    await FileSystem.makeDirectoryAsync(binding.directory, { intermediates: true });
    await FileSystem.writeAsStringAsync(`${binding.file}.pending`, contents);
    await FileSystem.moveAsync({ from: `${binding.file}.pending`, to: binding.file });
  });
  binding.ioQueue = write.catch(() => {});
  return write;
}

export function useChatMediaDraft(options: MediaConnection & {
  backendId: string; scopeId: string; text: string; setText: (text: string) => void;
  manager?: RunnerWebSocketManager; setManaged?: (backendId: string, scopeId: string, managed: boolean) => void;
}) {
  const generation = useSyncExternalStore(options.manager?.subscribeSnapshot || (() => () => {}),
    () => {
      const snapshot = options.manager?.getSnapshot?.();
      return snapshot?.connectionState === "ready" ? snapshot.generation : null;
    });
  const latest = useRef(options); latest.current = options;
  const bindingRef = useRef<Binding | null>(null);
  const [retryInitialization, setRetryInitialization] = useState<() => void>();
  const initializationError = useRef("");
  const edits = useRef(0);
  const consumerId = useRef(Symbol("composer"));
  const currentBinding = () => {
    const binding = bindingRef.current;
    const current = latest.current;
    const snapshot = current.manager?.getSnapshot?.();
    return binding && binding.connection.runnerUrl === current.runnerUrl && binding.connection.runnerToken === current.runnerToken
      && binding.backendId === current.backendId && binding.scopeId === current.scopeId
      && snapshot?.connectionState === "ready" && binding.generation === snapshot.generation ? binding : null;
  };
  const [state, setState] = useState(emptyDraft);
  useEffect(() => chatMediaDraftFiles.maintain(), []);
  const publish = (binding: Binding, error?: string) => {
    if (error !== undefined) binding.error = error;
    for (const listener of binding.consumers.values()) listener();
  };
  const editDraft = (binding: Binding, text: string) => {
    if (text !== binding.local.text) binding.preparing?.cancel();
    binding.local.text = text;
    if (binding.local.managed) void persist(binding).catch((error) => publish(binding, String(error.message || error)));
  };
  const enqueue = <T,>(binding: Binding, task: () => Promise<T>): Promise<T> => {
    const result = binding.queue.then(task);
    binding.queue = result.catch(() => {});
    return result;
  };
  const save = async (binding: Binding, submittedText?: string) => {
    if (!binding.local.managed || binding.local.operationId) return;
    if (binding.local.conflict) throw new Error("別の端末の下書きと競合しています。再読込してください。");
    const local = binding.local;
    const text = submittedText ?? local.text;
    if (local.revision === 0) {
      const before = await requestChatMedia<MediaDraftSnapshot>(binding.connection,
        `/drafts?backendId=${encodeURIComponent(binding.backendId)}&scopeId=${encodeURIComponent(binding.scopeId)}`);
      if (before.draft && before.draft.draftId !== local.draftId) {
        local.conflict = true;
        throw new Error("別の端末で下書きが更新されました。画像は端末に保持しています。");
      }
      binding.legacyRevision = before.legacyDraft?.clientStateRevision;
    }
    let snapshot: MediaDraftSnapshot;
    try {
      snapshot = await requestChatMedia<MediaDraftSnapshot>(binding.connection, "/drafts", {
      backendId: binding.backendId, scopeId: binding.scopeId, draftId: local.draftId,
      expectedRevision: local.revision, text, mediaIds: local.attachments.flatMap((entry) => entry.image ? [entry.image.mediaId] : []),
      ...(local.revision === 0 && binding.legacyRevision !== undefined ? { expectedClientStateRevision: binding.legacyRevision } : {}),
      });
    } catch (error) {
      if ((error as { status?: number }).status === 409) { local.conflict = true; await persist(binding); }
      if ((error as Error).message === "media_not_ready") throw new Error("画像を利用できません。もう一度貼り付けてください。");
      throw error;
    }
    if (snapshot.storeId !== binding.server.storeId || snapshot.subjectId !== binding.server.subjectId || !snapshot.draft) {
      throw new Error("画像の保存先が変わりました。チャットを開き直してください。");
    }
    local.revision = snapshot.draft.revision;
    binding.savedText = text;
    await persist(binding); publish(binding);
    await releaseLocalCopies(binding, snapshot.draft);
  };
  const releaseLocalCopies = async (binding: Binding, remote: MediaDraftSnapshot["draft"]) => {
    const local = binding.local;
    if (!remote || local.operationId || remote.draftId !== local.draftId || remote.revision !== local.revision
      || remote.text !== local.text) return;
    const files = local.attachments.flatMap((entry) => entry.uri && entry.image
      && remote.mediaIds.includes(entry.image.mediaId)
      && remote.images.some((image) => image.mediaId === entry.image!.mediaId && image.status === "ready")
      ? [{ entry, uri: entry.uri, sourceUri: entry.sourceUri }] : []);
    if (!files.length) return;
    for (const file of files) { file.entry.uri = undefined; file.entry.sourceUri = undefined; }
    try { await persist(binding); }
    catch (error) {
      for (const file of files) { file.entry.uri = file.uri; file.entry.sourceUri = file.sourceUri; }
      throw error;
    }
    publish(binding);
    for (const file of files) await chatMediaDraftFiles.discard(file.uri);
  };
  useEffect(() => {
    let cancelled = false;
    let directoryLease: ReturnType<typeof chatMediaDraftFiles.protect> | undefined;
    const startEdits = edits.current;
    bindingRef.current = null;
    initializationError.current = "";
    setRetryInitialization(undefined);
    setState(emptyDraft);
    if (!options.runnerUrl || !options.runnerToken || !options.scopeId || !options.manager || generation === null) return;
    const connection = { runnerUrl: options.runnerUrl, runnerToken: options.runnerToken };
    let readingServer = true;
    const initialize = async () => {
      setRetryInitialization(undefined);
      const [server, status] = await Promise.all([
        requestChatMedia<MediaServer>(connection, ""), getAgentBackendStatus(options.manager!, options.backendId),
      ]);
      if (cancelled) return;
      if (!server.storeId || !server.subjectId) throw new Error("Missing media identity");
      const digest = await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, mediaScopeKey(server, options.backendId, options.scopeId));
      const directory = `${FileSystem.documentDirectory}chat-media-drafts/${digest}/`;
      const file = `${directory}draft.json`;
      if (cancelled) return;
      directoryLease = chatMediaDraftFiles.protect(directory);
      await directoryLease.ready;
      if (cancelled) return;
      const snapshot = await requestChatMedia<MediaDraftSnapshot>(connection,
        `/drafts?backendId=${encodeURIComponent(options.backendId)}&scopeId=${encodeURIComponent(options.scopeId)}`);
      if (!snapshot.storeId || !snapshot.subjectId) throw new Error("Missing draft identity");
      readingServer = false;
      let cached: LocalDraft | null = null;
      let localDraftFound = false;
      // legacy move replaces the destination in two operations. Recover a
      // complete pending manifest if the process stopped between them.
      for (const candidate of [`${file}.pending`, file]) {
        const info = await FileSystem.getInfoAsync(candidate);
        if (!info.exists) continue;
        localDraftFound = true;
        if ("size" in info && info.size > 2 * 1024 * 1024) continue;
        try {
          const value = JSON.parse(await FileSystem.readAsStringAsync(candidate));
          if (typeof value?.draftId !== "string" || typeof value.text !== "string"
            || !Number.isSafeInteger(value.revision) || value.revision < 0 || !Array.isArray(value.attachments)
            || value.attachments.length > 8 || !value.attachments.every((entry: Attachment) => {
              const path = chatMediaLocalImagePath(entry?.uri);
              const sourcePath = chatMediaLocalImagePath(entry?.sourceUri);
              return entry && typeof entry.uploadId === "string" && typeof entry.mimeType === "string"
                && (entry.uri === undefined || path?.startsWith(`chat-media-drafts/${digest}/`))
                && (entry.sourceUri === undefined || sourcePath?.startsWith("chat-media-staging/")
                  || (!sourcePath && typeof entry.sourceUri === "string" && entry.sourceUri.startsWith("file://")));
            })) continue;
          value.attachments = value.attachments.map((entry: Attachment) => {
            const path = chatMediaLocalImagePath(entry.uri);
            const sourcePath = chatMediaLocalImagePath(entry.sourceUri);
            return { ...entry, uri: path ? `${FileSystem.documentDirectory}${path}` : undefined,
              sourceUri: sourcePath ? `${FileSystem.documentDirectory}${sourcePath}` : entry.sourceUri };
          });
          const originals = value.attachments.flatMap((entry: Attachment) => entry.uri ? [entry.uri] : []);
          if (new Set(value.attachments.map((entry: Attachment) => entry.uploadId)).size !== value.attachments.length
            || new Set(originals).size !== originals.length) continue;
          cached = value; break;
        } catch {}
      }
      if (localDraftFound && !cached) throw Object.assign(new Error("端末の画像付き下書きを読み込めませんでした。"), { code: "invalid_local_media_draft" });
      if (snapshot.storeId !== server.storeId || snapshot.subjectId !== server.subjectId) throw new Error("保存先が変わりました。");
      const remote = snapshot.draft;
      const local: LocalDraft = cached || {
        draftId: remote?.draftId || Crypto.randomUUID(), revision: remote?.revision || 0,
        text: remote?.text ?? latest.current.text,
        attachments: parseMediaImages(remote?.images).map((image) => ({ uploadId: Crypto.randomUUID(), mimeType: image.mimeType, image })),
        managed: Boolean(remote),
      };
      for (const entry of local.attachments) if (entry.uri) {
        const info = await FileSystem.getInfoAsync(entry.uri);
        if (info.exists && "size" in info && "modificationTime" in info && Number.isFinite(info.modificationTime)) {
          try { await chatMediaDraftFiles.reserve(entry.uri, info.size, info.modificationTime * 1000); }
          catch (error) { if ((error as { code?: string }).code !== "local_media_full") throw error; }
        }
      }
      const conflict = Boolean(cached && remote && !local.operationId && (local.draftId !== remote.draftId || local.revision !== remote.revision));
      local.conflict = conflict;
      const registryKey = mediaScopeKey(server, options.backendId, options.scopeId);
      const binding: Binding = activeBindings.get(registryKey) || { connection, backendId: options.backendId, scopeId: options.scopeId,
        server, directory, file, local, alive: true, queue: Promise.resolve(), ioQueue: Promise.resolve(), stagingQueue: Promise.resolve(), registryKey, generation, consumers: new Map(),
        legacyRevision: snapshot.legacyDraft?.clientStateRevision, inputSupported: false, uploads: [] };
      if (cancelled) return;
      bindingRef.current = binding;
      binding.generation = generation;
      binding.connection = connection;
      binding.inputSupported = status?.capabilities?.mediaReferences?.version === 1 && status.capabilities.mediaReferences.input === true;
      if (edits.current !== startEdits) editDraft(binding, latest.current.text);
      activeBindings.set(registryKey, binding);
      binding.alive = true;
      binding.consumers.set(consumerId.current, () => {
        if (cancelled || currentBinding() !== binding) return;
        setState({ images: [...binding.local.attachments], managed: binding.local.managed,
          busy: Boolean(binding.uploads.length), preparing: Boolean(binding.preparing), error: binding.error || "",
          supported: binding.inputSupported && !binding.local.conflict, unknown: Boolean(binding.local.operationId) && !binding.local.admitted });
        latest.current.setManaged?.(binding.backendId, binding.scopeId, binding.local.managed);
        if (binding.local.managed && latest.current.text !== binding.local.text) latest.current.setText(binding.local.text);
      });
      publish(binding, binding.local.conflict ? "別の端末で下書きが更新されました。画像付き下書きを再読込してください。" : undefined);
      void enqueue(binding, () => releaseLocalCopies(binding, remote)).catch(() => {});
      if (binding.local.operationId) void checkOperation(binding).catch(() => {}).finally(() => scheduleChecking(binding));
      else if (binding.inputSupported && !binding.local.conflict && !binding.uploads.length && !binding.preparing
        && binding.local.attachments.some((entry) => !entry.image)) {
        // Only resume verified draft files automatically. A partially staged source needs explicit recovery.
        if (binding.local.attachments.some((entry) => entry.sourceUri)) {
          publish(binding, "画像の保存が中断されました。再試行してください。");
        } else void retry().catch(() => {});
      }
    };
    const onError = (error: unknown) => {
      if (cancelled) return;
      // Keep text-only compatibility while reporting the actual initialization
      // failure if the user tries to paste an image.
      const status = (error as { status?: number }).status;
      initializationError.current = (error as { code?: string }).code === "invalid_local_media_draft"
        ? "端末の画像付き下書きを読み込めませんでした。保存済みの下書きは保持しています。"
        : status === 404
        ? "接続先のRunnerが画像添付に対応していません。Runnerを更新してください。"
        : status === 401 || status === 403
          ? "画像の保存先への接続認証を確認してください。"
          : "画像の準備に失敗しました。接続を確認してチャットを開き直してください。";
      if (readingServer && status !== 401 && status !== 403 && status !== 404) {
        directoryLease?.release();
        directoryLease = undefined;
        recovery.failed(error);
      }
    };
    const recovery = createChatMediaRetry(() => { initializing = initialize().catch(onError); },
      (retry) => setRetryInitialization(() => retry));
    let initializing = initialize().catch(onError);
    return () => {
      cancelled = true;
      recovery.reset();
      const binding = bindingRef.current;
      if (binding) {
        binding.consumers.delete(consumerId.current);
        if (binding.preparing?.consumer === consumerId.current) binding.preparing.cancel();
        binding.alive = binding.consumers.size > 0;
        if (!binding.alive) { clearTimeout(binding.checkTimer); binding.checkTimer = undefined; }
        void Promise.allSettled([initializing, binding.ioQueue, binding.stagingQueue.then(() => binding.queue)]).then(() => {
          if (!binding.consumers.size && !binding.sendingOperationId && activeBindings.get(binding.registryKey) === binding) activeBindings.delete(binding.registryKey);
          directoryLease?.release();
        });
      } else void initializing.finally(() => directoryLease?.release());
    };
  }, [options.runnerUrl, options.runnerToken, options.backendId, options.scopeId, options.manager, generation]);

  const changeText = useCallback((text: string) => {
    edits.current += 1;
    latest.current.setText(text);
    const binding = currentBinding();
    if (binding) {
      editDraft(binding, text);
      if (binding.local.managed) publish(binding);
    }
  }, []);
  // CAS updates are debounced; local text is persisted immediately before upload/send.
  useEffect(() => {
    const binding = currentBinding();
    if (!binding || binding.local.operationId || state.busy || state.preparing) return;
    binding.local.text = options.text;
    if (!binding.local.managed || binding.local.attachments.some((entry) => !entry.image)) return;
    const timer = setTimeout(() => {
      void enqueue(binding, async () => {
        if (binding.savedText !== binding.local.text) await save(binding);
      }).catch((error) => publish(binding, String(error.message || error)));
    }, 600);
    return () => clearTimeout(timer);
  }, [options.text, state.managed, state.busy, state.preparing]);

  const uploadEntry = async (binding: Binding, entry: Attachment, verifyExisting = false) => {
    if (verifyExisting && entry.image && entry.uri) {
      let available = false;
      try {
        const uploaded = await requestChatMedia<{ image: unknown }>(binding.connection, `/uploads/${encodeURIComponent(entry.uploadId)}`);
        available = parseMediaImages([uploaded.image])[0]?.status === "ready";
      } catch (error) { if ((error as { status?: number }).status !== 404) throw error; }
      if (!available) {
        await chatMediaDraftFiles.assertFresh(entry.uri);
        entry.image = undefined;
        entry.uploadId = Crypto.randomUUID();
        await persist(binding);
      }
    }
    if (entry.image) return;
    if (!entry.uri) throw new Error("画像の原本が端末にありません。もう一度貼り付けてください。");
    await chatMediaDraftFiles.assertFresh(entry.uri, entry.sourceUri);
    const original = await FileSystem.getInfoAsync(entry.uri);
    if (!original.exists && !entry.sourceUri) throw new Error("画像の原本が端末にありません。もう一度貼り付けてください。");
    if (entry.sourceUri) {
      if (!original.exists) {
        const source = await FileSystem.getInfoAsync(entry.sourceUri);
        if (!source.exists || !("size" in source)) throw new Error("画像の原本を読み込めませんでした。");
        await chatMediaDraftFiles.reserve(entry.uri, source.size);
        await FileSystem.copyAsync({ from: entry.sourceUri, to: entry.uri });
      }
      NativeModules.BittyComposerPaste?.releaseStagedImage?.(entry.sourceUri);
      if (entry.sourceUri.startsWith(`${FileSystem.documentDirectory}chat-media-staging/`)) {
        await FileSystem.deleteAsync(entry.sourceUri, { idempotent: true });
      }
      entry.sourceUri = undefined;
      await persist(binding);
    }
    const uploaded = await uploadChatImage(binding.connection, entry.uploadId, entry.uri, entry.mimeType);
    if (uploaded.storeId !== binding.server.storeId || uploaded.subjectId !== binding.server.subjectId) throw new Error("画像の保存先が変わりました。");
    entry.image = uploaded.image;
    await persist(binding); publish(binding);
  };

  const queueUploads = (binding: Binding, entries: Attachment[]) => {
    const { uploads, local } = binding;
    // Allow two file transfers at once. Keep draft saves and submission in selection order.
    const tasks = entries.map((entry) => {
      const prior = uploads.at(-2) ?? Promise.resolve();
      const task = prior.then(() => uploadEntry(binding, entry));
      uploads.push(task.catch(() => {}));
      return task;
    });
    const hasOtherPending = local.attachments.some((entry) => !entry.image && !entries.includes(entry));
    publish(binding, hasOtherPending ? undefined : "");
    return enqueue(binding, async () => {
      try {
        const failed = (await Promise.allSettled(tasks)).find((result) => result.status === "rejected");
        if (failed) throw failed.reason;
        if (uploads.length === tasks.length && !binding.preparing && local.attachments.every((entry) => entry.image)) {
          await save(binding);
        }
      } catch (error) {
        publish(binding, String((error as Error).message || error));
        throw error;
      } finally {
        uploads.splice(0, tasks.length);
        publish(binding);
      }
    });
  };

  const paste = useCallback(async (image: PastedImage) => {
    const binding = currentBinding();
    if (!binding) {
      if (latest.current.manager?.getSnapshot?.().connectionState !== "ready") throw new Error("接続を確認しています。接続後にもう一度貼り付けてください。");
      throw new Error(initializationError.current || "画像を準備しています。少し待ってからもう一度貼り付けてください。");
    }
    if (binding.local.conflict) throw new Error("別の端末の下書きと競合しています。再読込してください。");
    if (!binding.inputSupported) throw new Error("この接続先では画像を送信できません。");
    if (binding.preparing || binding.local.operationId) throw new Error("前の画像送信の受付状態を確認してください。");
    if (binding.local.attachments.length >= binding.server.maxImages) throw new Error(`画像は${binding.server.maxImages}枚までです。`);
    if (!binding.server.supportedMimeTypes.includes(image.mimeType)) throw new Error("PNG・JPEG・WebP画像を貼り付けてください。");
    const info = await FileSystem.getInfoAsync(image.uri);
    if (!info.exists || ("size" in info && info.size > binding.server.maxBytes)) throw new Error("画像を読み込めないか、25MBを超えています。");
    const entry: Attachment = { uploadId: Crypto.randomUUID(), mimeType: image.mimeType, sourceUri: image.uri };
    entry.uri = `${binding.directory}${entry.uploadId}`;
    const stage = binding.stagingQueue.then(async () => {
      if (binding.preparing || binding.local.operationId || binding.local.conflict) throw new Error("送信または下書きの状態を確認してください。");
      if (binding.local.attachments.length >= binding.server.maxImages) throw new Error(`画像は${binding.server.maxImages}枚までです。`);
      if (!("size" in info)) throw new Error("画像の原本を読み込めませんでした。");
      await chatMediaDraftFiles.reserve(entry.uri!, info.size);
      binding.local.managed = true;
      binding.local.attachments.push(entry);
      // Reserve the destination and source in the manifest before copying. A
      // crash cannot leave an unrecorded durable original behind.
      await persist(binding);
      await FileSystem.copyAsync({ from: image.uri, to: entry.uri! });
      NativeModules.BittyComposerPaste?.releaseStagedImage?.(image.uri);
      if (image.uri.startsWith(`${FileSystem.documentDirectory}chat-media-staging/`)) {
        await FileSystem.deleteAsync(image.uri, { idempotent: true });
      }
      entry.sourceUri = undefined;
      await persist(binding);
      // The picker can stage the next selection as soon as this copy is durable.
      void queueUploads(binding, [entry]).catch(() => {});
    });
    binding.stagingQueue = stage.catch(() => {});
    await stage;
  }, []);

  const remove = useCallback((uploadId: string) => {
    const binding = currentBinding();
    if (!binding || binding.preparing || binding.uploads.length || binding.local.operationId) return;
    void enqueue(binding, async () => {
      const entry = binding.local.attachments.find((item) => item.uploadId === uploadId);
      binding.local.attachments = binding.local.attachments.filter((item) => item.uploadId !== uploadId);
      await persist(binding); publish(binding, binding.local.attachments.some((item) => !item.image) ? undefined : "");
      if (entry?.uri) await chatMediaDraftFiles.discard(entry.uri);
      await save(binding);
    }).catch((error) => publish(binding, String(error.message || error)));
  }, []);

  const cancelSend = useCallback(() => currentBinding()?.preparing?.cancel(), []);
  // undefined continues the text path. A cancelled reservation must stop both paths.
  const prepare = useCallback(async (text: string): Promise<MediaSend | null | undefined> => {
    text = text.trim();
    const binding = currentBinding();
    if (!binding?.local.managed) return;
    if (binding.preparing) throw new Error("画像付きメッセージの送信を待っています。");
    let cancel!: () => void;
    const cancelled = new Promise<null>((resolve) => {
      cancel = () => {
        if (binding.local.operationId) return;
        binding.preparing = undefined;
        resolve(null);
      };
    });
    const request = { consumer: consumerId.current, cancel };
    binding.preparing = request;
    publish(binding);
    const current = () => binding.preparing === request && currentBinding() === binding;
    const prepared = enqueue(binding, async () => {
      if (!current()) return null;
      if (binding.local.conflict) throw new Error("別の端末の下書きと競合しています。再読込してください。");
      if (binding.local.operationId) {
        if (!binding.local.operationRetryAllowed) throw new Error("前の画像送信の受付状態が不明です。再送を止めています。");
        binding.local.operationRetryAllowed = false;
        try { await persist(binding); } finally { scheduleChecking(binding); }
        binding.sendingOperationId = binding.local.operationId;
        publish(binding, "");
        const originalText = binding.local.operationText || "";
        const images = binding.local.operationImages || [];
        const send: MediaSend = { images, clientOperationId: binding.local.operationId,
          identity: { storeId: binding.server.storeId, subjectId: binding.server.subjectId },
          draft: { draftId: binding.local.draftId, scopeId: binding.scopeId, revision: binding.local.operationRevision || binding.local.revision },
          input: { blocks: [...(originalText ? [{ type: "text" as const, text: originalText }] : []),
            ...images.map((entry) => ({ type: "image" as const, mediaId: entry.mediaId }))] } };
        sentBindings.set(send, binding); return send;
      }
      if (binding.local.attachments.some((entry) => !entry.image)) throw new Error("画像のアップロードに失敗しました。再試行してください。");
      await save(binding, text);
      if (!current()) return null;
      const images = binding.local.attachments.flatMap((entry) => entry.image ? [entry.image] : []);
      if (!images.length && parseSlashCommandInput(text)) return;
      const clientOperationId = Crypto.randomUUID();
      binding.local.operationId = clientOperationId;
      binding.local.operationRevision = binding.local.revision;
      binding.local.operationText = text;
      binding.local.operationImages = images;
      binding.local.operationRetryAllowed = false;
      try { await persist(binding); } finally { scheduleChecking(binding); }
      binding.sendingOperationId = clientOperationId;
      publish(binding, "");
      const send: MediaSend = { images, clientOperationId, identity: { storeId: binding.server.storeId, subjectId: binding.server.subjectId }, draft: { draftId: binding.local.draftId, scopeId: binding.scopeId, revision: binding.local.revision },
        input: { blocks: [...(text ? [{ type: "text" as const, text }] : []), ...images.map((entry) => ({ type: "image" as const, mediaId: entry.mediaId }))] } };
      sentBindings.set(send, binding); return send;
    });
    return Promise.race([prepared, cancelled]).finally(() => {
      if (binding.preparing === request) binding.preparing = undefined;
      publish(binding);
    });
  }, []);
  const commandAccepted = useCallback(async (text: string) => {
    const binding = currentBinding();
    if (!binding?.local.managed || binding.local.operationId) return;
    await enqueue(binding, async () => {
      if (binding.local.text !== text && binding.local.text !== "") return;
      binding.local.text = "";
      await persist(binding); await save(binding, ""); publish(binding);
    });
  }, []);
  const admitted = useCallback(async (send: MediaSend) => {
    const sent = sentBindings.get(send);
    const binding = (sent && activeBindings.get(sent.registryKey)) || sent || currentBinding();
    if (!binding || binding.local.operationId !== send.clientOperationId) return;
    await enqueue(binding, async () => {
      if (binding.local.operationId !== send.clientOperationId) return;
      binding.local.admitted = true;
      binding.local.operationRetryAllowed = false;
      if (binding.local.text.trim() === binding.local.operationText) binding.local.text = "";
      await persist(binding); publish(binding, ""); scheduleChecking(binding);
    });
  }, []);
  const accepted = useCallback(async (send: MediaSend) => {
    const sent = sentBindings.get(send);
    const binding = (sent && activeBindings.get(sent.registryKey)) || sent || currentBinding();
    if (!binding || binding.local.operationId !== send.clientOperationId) return;
    await enqueue(binding, async () => {
      if (binding.local.operationId !== send.clientOperationId) return;
      const snapshot = await requestChatMedia<MediaDraftSnapshot>(binding.connection,
        `/drafts?backendId=${encodeURIComponent(binding.backendId)}&scopeId=${encodeURIComponent(binding.scopeId)}`);
      const remote = snapshot.draft;
      // The Runner consumes exactly the sent revision. A newer remote edit is
      // authoritative; never adopt its revision while clearing its attachments.
      const sentRevision = binding.local.operationRevision || send.draft.revision;
      const files = binding.local.attachments;
      const currentText = binding.local.text;
      const sentText = binding.local.operationText ?? "";
      const localTextChanged = Boolean(currentText) && currentText.trim() !== sentText;
      const remotelyChanged = remote && (remote.draftId !== send.draft.draftId || remote.revision > sentRevision + 1
        || remote.mediaIds.length > 0 || Boolean(remote.text));
      if (remotelyChanged && localTextChanged) {
        binding.local.conflict = true;
        binding.local.operationId = undefined;
        await persist(binding);
        publish(binding, "別の端末で下書きが更新されました。送信後の入力は端末に保持しています。");
        return;
      }
      binding.savedText = remote?.text;
      binding.local = {
        draftId: remote?.draftId || binding.local.draftId, revision: remote?.revision ?? sentRevision + 1,
        managed: true, text: remotelyChanged ? remote!.text : localTextChanged ? currentText : "",
        attachments: remotelyChanged ? parseMediaImages(remote!.images).map((image) => ({ uploadId: Crypto.randomUUID(), mimeType: image.mimeType, image })) : [],
      };
      await persist(binding); publish(binding, "");
      for (const file of files) if (file.uri) await chatMediaDraftFiles.discard(file.uri);
      if (localTextChanged && !remotelyChanged) await save(binding);
    });
  }, []);
  const checkOperation = (binding: Binding): Promise<void> => {
    const operationId = binding.local.operationId;
    if (!binding.alive || !operationId) return Promise.resolve();
    const connection = { ...binding.connection };
    const checkGeneration = binding.generation;
    const key = JSON.stringify([operationId, checkGeneration, connection.runnerUrl, connection.runnerToken]);
    const isCurrent = () => binding.alive && binding.local.operationId === operationId && binding.generation === checkGeneration
      && binding.connection.runnerUrl === connection.runnerUrl && binding.connection.runnerToken === connection.runnerToken
      && activeBindings.get(binding.registryKey) === binding;
    if (binding.check?.key === key) return binding.check.promise;
    const promise = (async () => {
      const operation = await requestChatMedia<{ status: string; nativeAccepted: boolean }>(connection,
        `/operations/${encodeURIComponent(operationId)}`);
      if (!isCurrent()) return;
      if (operation.nativeAccepted === true) {
        const send: MediaSend = { clientOperationId: operationId,
          draft: { scopeId: binding.scopeId, draftId: binding.local.draftId, revision: binding.local.operationRevision || binding.local.revision },
          images: binding.local.operationImages || [], input: { blocks: [{ type: "text", text: binding.local.operationText || "" }] } };
        sentBindings.set(send, binding); await accepted(send); return;
      }
      return enqueue(binding, async () => {
        if (!isCurrent()) return;
        if (operation.status === "not_started" || operation.status === "failed" || operation.status === "interrupted") {
          binding.local.operationId = undefined;
          binding.local.admitted = false; binding.local.operationRetryAllowed = true;
          if (!binding.local.text) binding.local.text = binding.local.operationText || "";
          await save(binding); await persist(binding);
          publish(binding, "送信できませんでした。"); return;
        }
        if (binding.sendingOperationId === operationId) return;
        if (operation.status === "missing" || operation.status === "prepared") {
          if (binding.local.admitted) return;
          binding.local.operationRetryAllowed = true; binding.local.admitted = false;
          await persist(binding); publish(binding, "送信できませんでした。"); return;
        }
        return;
      });
    })().finally(() => { if (binding.check?.promise === promise) binding.check = undefined; });
    binding.check = { key, promise }; return promise;
  };
  const scheduleChecking = (binding: Binding): void => {
    if (!binding.alive || !binding.local.operationId || binding.local.operationRetryAllowed
      || AppState.currentState === "inactive" || AppState.currentState === "background") {
      clearTimeout(binding.checkTimer); binding.checkTimer = undefined; return;
    }
    if (binding.checkTimer) return;
    binding.checkTimer = setTimeout(() => {
      binding.checkTimer = undefined;
      void checkOperation(binding).catch(() => {}).finally(() => scheduleChecking(binding));
    }, 2000);
  };
  const sendFinished = useCallback(async (send: MediaSend) => {
    const original = sentBindings.get(send);
    const binding = (original && activeBindings.get(original.registryKey)) || original;
    if (!binding || binding.sendingOperationId !== send.clientOperationId) return;
    binding.sendingOperationId = undefined;
    try {
      if (binding.local.operationId === send.clientOperationId) await checkOperation(binding);
    }
    finally {
      scheduleChecking(binding);
      if (!binding.alive && activeBindings.get(binding.registryKey) === binding) activeBindings.delete(binding.registryKey);
    }
  }, []);
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (status) => {
      const binding = currentBinding();
      if (!binding) return;
      if (status === "active") scheduleChecking(binding);
      else { clearTimeout(binding.checkTimer); binding.checkTimer = undefined; }
    });
    return () => subscription.remove();
  }, []);
  const retry = useCallback(async () => {
    const binding = currentBinding();
    if (!binding) return;
    if (binding.local.operationId) return checkOperation(binding);
    if (binding.uploads.length || binding.preparing || binding.local.conflict) return;
    await queueUploads(binding, binding.local.attachments.filter((entry) => !entry.image));
  }, []);
  const resolveConflict = useCallback(async (useRemote: boolean) => {
    const binding = currentBinding();
    if (!binding || binding.local.operationId) throw new Error("先に送信の受付状態を確認してください。");
    await enqueue(binding, async () => {
      const snapshot = await requestChatMedia<MediaDraftSnapshot>(binding.connection,
        `/drafts?backendId=${encodeURIComponent(binding.backendId)}&scopeId=${encodeURIComponent(binding.scopeId)}`);
      if (snapshot.storeId !== binding.server.storeId || snapshot.subjectId !== binding.server.subjectId) throw new Error("保存先が変わりました。");
      const remote = snapshot.draft;
      const previousFiles = binding.local.attachments;
      binding.savedText = remote?.text;
      binding.local = { ...binding.local, draftId: remote?.draftId || binding.local.draftId,
        revision: remote?.revision || 0, conflict: false,
        ...(useRemote ? { text: remote?.text || snapshot.legacyDraft?.text || "",
          attachments: parseMediaImages(remote?.images).map((image) => ({ uploadId: Crypto.randomUUID(), mimeType: image.mimeType, image })) } : {}),
      };
      await persist(binding);
      if (!useRemote) {
        for (const entry of binding.local.attachments) await uploadEntry(binding, entry, true);
        await save(binding);
      }
      publish(binding, "");
      if (useRemote) for (const entry of previousFiles) if (entry.uri) await chatMediaDraftFiles.discard(entry.uri);
    });
  }, []);
  const binding = currentBinding();
  const identity = binding?.alive && binding.generation === generation && binding.connection.runnerUrl === options.runnerUrl
    && binding.connection.runnerToken === options.runnerToken && binding.backendId === options.backendId && binding.scopeId === options.scopeId
    ? { storeId: binding.server.storeId, subjectId: binding.server.subjectId } : undefined;
  const selectionLimit = binding && state.supported && !state.busy && !state.preparing && !binding.local.operationId
    ? Math.max(0, binding.server.maxImages - state.images.length) : 0;
  return { ...state, identity, retryInitialization, selectionLimit, conflict: Boolean(binding?.local.conflict), retryReady: Boolean(binding?.local.operationRetryAllowed),
    pendingItemId: binding?.local.operationId && !binding.local.operationRetryAllowed ? `media-operation:${binding.local.operationId}` : undefined,
    pending: Boolean(binding?.local.operationId && binding.local.admitted),
    paste, remove, prepare, cancelSend, commandAccepted, admitted, accepted, sendFinished, retry, resolveConflict, changeText };
}
