import type { TranscriptMessage } from "./types.js";

export const DEFAULT_TRANSCRIPT_PAGE_LIMIT = 100;
export const MAX_TRANSCRIPT_PAGE_LIMIT = 200;

export type TranscriptPage = {
  messages: TranscriptMessage[];
  olderMessagesCursor: string | null;
  hasOlderMessages: boolean;
};

export class InvalidTranscriptCursorError extends Error {
  constructor() {
    super("invalid_cursor");
  }
}

export type TranscriptCursor = { createdAt: string; id: string };

export function encodeTranscriptCursor(createdAt: string, id: string): string {
  return Buffer.from(`${createdAt}\u0000${id}`, "utf8").toString("base64url");
}

export function decodeTranscriptCursor(cursor: string): TranscriptCursor {
  try {
    if (!/^[A-Za-z0-9_-]+$/.test(cursor)) throw new InvalidTranscriptCursorError();
    const decoded = Buffer.from(cursor, "base64url").toString("utf8");
    const [createdAt, id, ...rest] = decoded.split("\u0000");
    if (!createdAt || !id || rest.length > 0 || Number.isNaN(Date.parse(createdAt)) || encodeTranscriptCursor(createdAt, id) !== cursor) throw new InvalidTranscriptCursorError();
    return { createdAt, id };
  } catch (error) {
    if (error instanceof InvalidTranscriptCursorError) throw error;
    throw new InvalidTranscriptCursorError();
  }
}

export function recentTranscriptWindow(messages: TranscriptMessage[], limit: number): TranscriptPage {
  return pageFromCandidates(normalizeMessages(messages), limit);
}

export function olderTranscriptPage(messages: TranscriptMessage[], beforeCursor: string, limit: number): TranscriptPage {
  const cursor = decodeTranscriptCursor(beforeCursor);
  const normalizedMessages = normalizeMessages(messages);
  if (!normalizedMessages.some((message) => message.id === cursor.id && message.createdAt === cursor.createdAt)) throw new InvalidTranscriptCursorError();
  return pageFromCandidates(
    normalizedMessages.filter((message) => compareToCursor(message, cursor) < 0),
    limit,
  );
}

// Messages sharing a createdAt would otherwise be skipped, so the cursor carries the id as the tie-breaker.
function compareToCursor(message: TranscriptMessage, cursor: TranscriptCursor): number {
  return message.createdAt.localeCompare(cursor.createdAt) || message.id.localeCompare(cursor.id);
}

function pageFromCandidates(candidates: TranscriptMessage[], limit: number): TranscriptPage {
  const start = Math.max(0, candidates.length - limit);
  const primaryMessages = candidates.slice(start);
  const hasOlderMessages = start > 0;
  return {
    messages: withToolCallParents(primaryMessages, candidates),
    olderMessagesCursor: hasOlderMessages && primaryMessages[0] ? encodeTranscriptCursor(primaryMessages[0].createdAt, primaryMessages[0].id) : null,
    hasOlderMessages,
  };
}

function withToolCallParents(primaryMessages: TranscriptMessage[], allMessages: TranscriptMessage[]): TranscriptMessage[] {
  const primaryIds = new Set(primaryMessages.map((message) => message.id));
  const includedToolCallIds = toolCallIds(primaryMessages);
  const parents: TranscriptMessage[] = [];

  for (const result of primaryMessages) {
    if (result.role !== "toolResult" || !result.toolCallId || includedToolCallIds.has(result.toolCallId)) continue;
    const parent = findToolCallParent(result.toolCallId, result.createdAt, allMessages);
    if (!parent || primaryIds.has(parent.id) || parents.some((message) => message.id === parent.id)) continue;
    parents.push(parent);
    for (const id of toolCallIds([parent])) includedToolCallIds.add(id);
  }

  return normalizeMessages([...parents, ...primaryMessages]);
}

function findToolCallParent(toolCallId: string, resultCreatedAt: string, messages: TranscriptMessage[]): TranscriptMessage | undefined {
  return [...messages]
    .reverse()
    .find((message) => message.createdAt <= resultCreatedAt && toolCallIds([message]).has(toolCallId));
}

function toolCallIds(messages: TranscriptMessage[]): Set<string> {
  const ids = new Set<string>();
  for (const message of messages) {
    for (const block of message.content) {
      if (block.type === "toolCall") ids.add(block.id);
    }
  }
  return ids;
}

function normalizeMessages(messages: TranscriptMessage[]): TranscriptMessage[] {
  const byId = new Map<string, TranscriptMessage>();
  for (const message of messages) {
    if (!byId.has(message.id)) byId.set(message.id, message);
  }
  return [...byId.values()].sort((left, right) => {
    const byCreatedAt = left.createdAt.localeCompare(right.createdAt);
    return byCreatedAt === 0 ? left.id.localeCompare(right.id) : byCreatedAt;
  });
}
