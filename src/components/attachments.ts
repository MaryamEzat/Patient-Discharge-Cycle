import { activityService, type Activity } from "../services/activityService";

const MIME: Record<string, string> = {
  pdf: "application/pdf",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  txt: "text/plain",
  csv: "text/csv",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
};

const mimeFor = (name: string) =>
  MIME[name.split(".").pop()?.toLowerCase() || ""] || "application/octet-stream";

function textToBytes(text: string) {
  return Uint8Array.from(text, (c) => c.charCodeAt(0) & 0xff);
}

/**
 * The connector's file content as bytes. It may arrive as raw bytes, as base64 text, as
 * `{ "$content": base64 }` (the connector file convention), or as a binary string.
 */
export function attachmentBytes(data: unknown): Uint8Array {
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (data && typeof data === "object" && "$content" in data)
    return attachmentBytes((data as { $content: unknown }).$content);
  const text = String(data ?? "");
  const compact = text.replace(/\s+/g, "");
  if (compact && /^[A-Za-z0-9+/]+={0,2}$/.test(compact) && compact.length % 4 === 0) {
    try {
      return textToBytes(atob(compact));
    } catch {
      // Not base64 after all: fall through to raw text.
    }
  }
  return textToBytes(text);
}

/** Download a step's attachment (new_attachment) under its original file name. */
export async function downloadActivityAttachment(activity: Activity, name?: string) {
  const fileName = name || activity.new_attachment_name || "attachment";
  const file = await activityService.download(activity.crad2_dischargeactivityid);
  const data: unknown = file.data;
  const blob =
    data instanceof Blob
      ? data
      : new Blob([attachmentBytes(data) as BlobPart], { type: mimeFor(fileName) });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}
