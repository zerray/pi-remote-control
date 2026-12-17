import { describe, expect, it } from "vitest";
import type { TranscriptMessage } from "../src/types.js";
import { decodeTranscriptCursor, encodeTranscriptCursor, olderTranscriptPage, recentTranscriptWindow } from "../src/transcript-pagination.js";

function message(id: string, createdAt: string): TranscriptMessage {
  return { id, role: "user", content: [{ type: "text", text: id }], text: id, createdAt, isStreaming: false };
}

function assistantToolCall(id: string, createdAt: string, toolCallId: string): TranscriptMessage {
  return { id, role: "assistant", content: [{ type: "toolCall", id: toolCallId, name: "bash", arguments: { command: "ls" } }], text: "", createdAt, isStreaming: false };
}

function toolResult(id: string, createdAt: string, toolCallId: string): TranscriptMessage {
  return { id, role: "toolResult", content: [{ type: "text", text: "result" }], text: "result", createdAt, toolCallId, toolName: "bash", isStreaming: false };
}

describe("transcript pagination", () => {
  const messages = [
    message("msg_1", "2026-05-09T00:00:01.000Z"),
    message("msg_2", "2026-05-09T00:00:02.000Z"),
    message("msg_2", "2026-05-09T00:00:02.000Z"),
    message("msg_3", "2026-05-09T00:00:03.000Z"),
    message("msg_4", "2026-05-09T00:00:04.000Z"),
    message("msg_5", "2026-05-09T00:00:05.000Z"),
  ];

  it("returns a bounded recent window with a timestamp-only older cursor", () => {
    const page = recentTranscriptWindow(messages, 2);

    expect(page.messages.map((item) => item.id)).toEqual(["msg_4", "msg_5"]);
    expect(page.hasOlderMessages).toBe(true);
    expect(decodeTranscriptCursor(page.olderMessagesCursor ?? "")).toEqual({ createdAt: "2026-05-09T00:00:04.000Z", id: "msg_4" });
  });

  it("prepends assistant tool-call parents for recent tool results without moving the cursor", () => {
    const page = recentTranscriptWindow([
      assistantToolCall("call_parent", "2026-05-09T00:00:01.000Z", "call_1"),
      message("filler", "2026-05-09T00:00:02.000Z"),
      toolResult("result", "2026-05-09T00:00:03.000Z", "call_1"),
      message("latest", "2026-05-09T00:00:04.000Z"),
    ], 2);

    expect(page.messages.map((item) => item.id)).toEqual(["call_parent", "result", "latest"]);
    expect(page.hasOlderMessages).toBe(true);
    expect(decodeTranscriptCursor(page.olderMessagesCursor ?? "")).toEqual({ createdAt: "2026-05-09T00:00:03.000Z", id: "result" });
  });

  it("prepends assistant tool-call parents for older pages", () => {
    const page = olderTranscriptPage([
      assistantToolCall("call_parent", "2026-05-09T00:00:01.000Z", "call_1"),
      message("filler", "2026-05-09T00:00:02.000Z"),
      toolResult("result", "2026-05-09T00:00:03.000Z", "call_1"),
      message("latest", "2026-05-09T00:00:04.000Z"),
      message("newer", "2026-05-09T00:00:05.000Z"),
    ], encodeTranscriptCursor("2026-05-09T00:00:05.000Z", "newer"), 2);

    expect(page.messages.map((item) => item.id)).toEqual(["call_parent", "result", "latest"]);
    expect(page.hasOlderMessages).toBe(true);
    expect(decodeTranscriptCursor(page.olderMessagesCursor ?? "")).toEqual({ createdAt: "2026-05-09T00:00:03.000Z", id: "result" });
  });

  it("returns older pages before an exclusive timestamp cursor", () => {
    const first = recentTranscriptWindow(messages, 2);
    const older = olderTranscriptPage(messages, first.olderMessagesCursor ?? "", 2);
    const oldest = olderTranscriptPage(messages, older.olderMessagesCursor ?? "", 2);

    expect(older.messages.map((item) => item.id)).toEqual(["msg_2", "msg_3"]);
    expect(older.hasOlderMessages).toBe(true);
    expect(decodeTranscriptCursor(older.olderMessagesCursor ?? "")).toEqual({ createdAt: "2026-05-09T00:00:02.000Z", id: "msg_2" });
    expect(oldest.messages.map((item) => item.id)).toEqual(["msg_1"]);
    expect(oldest.hasOlderMessages).toBe(false);
    expect(oldest.olderMessagesCursor).toBeNull();
  });

  it("does not drop messages that share the boundary timestamp", () => {
    const tied = [
      message("m_a", "2026-05-09T00:00:01.000Z"),
      message("m_b", "2026-05-09T00:00:02.000Z"),
      message("m_c", "2026-05-09T00:00:02.000Z"),
      message("m_d", "2026-05-09T00:00:03.000Z"),
    ];

    const first = recentTranscriptWindow(tied, 2);
    const second = olderTranscriptPage(tied, first.olderMessagesCursor ?? "", 2);

    expect(first.messages.map((item) => item.id)).toEqual(["m_c", "m_d"]);
    expect(first.hasOlderMessages).toBe(true);
    expect(second.messages.map((item) => item.id)).toEqual(["m_a", "m_b"]);
    expect(second.hasOlderMessages).toBe(false);
    expect(second.olderMessagesCursor).toBeNull();
  });

  it("rejects malformed cursors", () => {
    expect(() => olderTranscriptPage(messages, "not-a-cursor", 2)).toThrow("invalid_cursor");
  });

  it("rejects timestamp cursors that do not match the transcript", () => {
    expect(() => olderTranscriptPage(messages, encodeTranscriptCursor("2026-05-09T00:00:30.000Z", "msg_4"), 2)).toThrow("invalid_cursor");
  });

  it("round-trips a timestamp and message id cursor", () => {
    const cursor = encodeTranscriptCursor("2026-05-09T00:00:04.000Z", "msg_4");

    expect(decodeTranscriptCursor(cursor)).toEqual({ createdAt: "2026-05-09T00:00:04.000Z", id: "msg_4" });
    expect(() => decodeTranscriptCursor(Buffer.from("2026-05-09T00:00:04.000Z", "utf8").toString("base64url"))).toThrow("invalid_cursor");
  });
});
