export type PreviewKind = "image" | "pdf" | "video" | "audio" | "docx" | "pptx" | "sheet" | "text";

export const IMAGE = /\.(png|jpe?g|gif|webp|svg|avif|ico|bmp)$/i;
const KINDS: [PreviewKind, RegExp][] = [
  ["image", IMAGE],
  ["pdf", /\.pdf$/i],
  ["video", /\.(mp4|m4v|mov|mkv|webm|avi|ogv)$/i],
  ["audio", /\.(mp3|wav|flac|m4a|aac|ogg|opus)$/i],
  ["docx", /\.(docx|docm|dotx)$/i],
  ["pptx", /\.(pptx|pptm|ppsx|potx)$/i],
  ["sheet", /\.(xlsx|xlsm|xlsb|xls|ods)$/i],
];

/** How the viewer shows a file. Anything unknown is tried as text. */
export const previewKind = (key: string): PreviewKind => KINDS.find(([, re]) => re.test(key))?.[0] ?? "text";

/** Reads up to `limit` bytes as UTF-8. Stops at the first sign of a binary file and returns null. */
export async function readText(body: ReadableStream<Uint8Array>, limit: number): Promise<{ text: string; cut: boolean } | null> {
  const dec = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }); // ignoreBOM keeps the mark, so saving doesn't drop it
  const reader = body.getReader();
  const parts: string[] = [];
  let left = limit;
  for (;;) {
    const { done, value } = await reader.read();
    let part: string | null = null;
    try {
      part = done ? dec.decode() : dec.decode(value.subarray(0, left), { stream: true });
    } catch {
      // not UTF-8
    }
    if (part === null || part.includes("\0")) {
      void reader.cancel().catch(() => {});
      return null;
    }
    parts.push(part);
    if (done) return { text: parts.join(""), cut: false };
    if (value.length > left) {
      void reader.cancel().catch(() => {});
      return { text: parts.join(""), cut: true };
    }
    left -= value.length;
  }
}
