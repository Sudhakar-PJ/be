/*
 * Saving the workspace export. The API streams gzip NDJSON with Content-Encoding: gzip, so
 * the browser has already unzipped it: what arrives (and what is saved) is plain NDJSON, one
 * JSON object per line.
 *
 * Where the browser has the File System Access API (Chromium), the bytes go straight to the
 * file the user picked, never all in memory; a failure aborts the write, and the browser
 * discards the half-written file. Elsewhere the file is assembled as a Blob and downloaded at
 * the end (the browser may keep a large Blob on disk, but that is up to it).
 */

/** The part of the File System Access API used here (not in TypeScript's DOM types). */
interface SavePicker {
  showSaveFilePicker?: (options: {
    suggestedName: string;
    types: { description: string; accept: Record<string, string[]> }[];
  }) => Promise<{ createWritable: () => Promise<WritableStream<Uint8Array>> }>;
}

export interface ExportTarget {
  writable: WritableStream<Uint8Array>;
  /** Runs once every byte is written: the fallback starts its download here. */
  finish: () => void;
}

export class ExportCutOff extends Error {
  constructor() {
    super("The export ended before the last line.");
    this.name = "ExportCutOff";
  }
}

/**
 * Asks where to save (Chromium), or prepares an in-memory file. Call it straight from the
 * click: the picker needs the user's gesture. Throws an AbortError if the user cancels.
 */
export async function chooseTarget(fileName: string): Promise<ExportTarget> {
  const picker = (window as Window & SavePicker).showSaveFilePicker;
  if (picker) {
    const handle = await picker({
      suggestedName: fileName,
      types: [{ description: "NDJSON", accept: { "application/x-ndjson": [".ndjson"] } }],
    });
    return { writable: await handle.createWritable(), finish: () => undefined };
  }
  const chunks: Uint8Array[] = [];
  return {
    writable: new WritableStream({
      write: (chunk) => {
        chunks.push(chunk);
      },
    }),
    finish: () => {
      const url = URL.createObjectURL(
        new Blob(chunks as BlobPart[], { type: "application/x-ndjson" }),
      );
      const link = document.createElement("a");
      link.href = url;
      link.download = fileName;
      link.click();
      setTimeout(() => {
        URL.revokeObjectURL(url);
      }, 60_000);
    },
  };
}

/** The export's last line: `{"type":"end","counts":{…}}`, rows per kind. */
export type ExportCounts = Record<string, number>;

/** The end line is short: a longer last line can't be it, so only this much is kept. */
const MAX_END_LINE = 4096;
const NEWLINE = 0x0a;

/** `head` then `tail`, or null when that's longer than an end line can be. */
function append(head: Uint8Array | null, tail: Uint8Array): Uint8Array | null {
  if (!head || head.length + tail.length > MAX_END_LINE) return null;
  const joined = new Uint8Array(head.length + tail.length);
  joined.set(head);
  joined.set(tail, head.length);
  return joined;
}

/** The counts if this line is the end marker, else null. */
function endMarker(line: Uint8Array): ExportCounts | null {
  try {
    const parsed = JSON.parse(new TextDecoder().decode(line)) as unknown;
    if (typeof parsed !== "object" || parsed === null) return null;
    const { type, counts } = parsed as { type?: unknown; counts?: unknown };
    if (type !== "end" || typeof counts !== "object" || counts === null) return null;
    const result: ExportCounts = {};
    for (const [kind, n] of Object.entries(counts)) {
      if (typeof n !== "number" || !Number.isInteger(n) || n < 0) return null;
      result[kind] = n;
    }
    return result;
  } catch {
    return null;
  }
}

/**
 * Pipes the export into the target, reporting bytes as they arrive. Rejects with
 * ExportCutOff (and aborts the target, so no partial file is kept) unless the data ends with
 * the API's end line: the API cuts the stream off when it fails mid-export, and a cut between
 * two lines looks like a clean end. Also rejects if the stream breaks or the signal fires.
 * The end line stays in the file: it tells whoever reads it the file is whole.
 */
export async function writeExport(
  body: ReadableStream<Uint8Array>,
  target: ExportTarget,
  onProgress: (bytes: number) => void,
  signal: AbortSignal,
): Promise<{ bytes: number; counts: ExportCounts }> {
  let bytes = 0;
  // The line being read (null once it is too long to be the end line) and the last whole one.
  let line: Uint8Array | null = new Uint8Array(0);
  let lastLine: Uint8Array | null = null;
  // Set by flush: TypeScript doesn't follow assignments made in callbacks.
  const result: { counts: ExportCounts | null } = { counts: null };
  const count = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      if (chunk.length > 0) {
        bytes += chunk.length;
        const end = chunk.lastIndexOf(NEWLINE);
        if (end === -1) {
          line = append(line, chunk);
        } else {
          const start = end === 0 ? -1 : chunk.lastIndexOf(NEWLINE, end - 1);
          lastLine =
            start === -1
              ? append(line, chunk.subarray(0, end))
              : append(new Uint8Array(0), chunk.subarray(start + 1, end));
          line = append(new Uint8Array(0), chunk.subarray(end + 1));
        }
        onProgress(bytes);
      }
      controller.enqueue(chunk);
    },
    flush(controller) {
      // Data after the last newline: cut off mid-line.
      const ended = line !== null && line.length === 0 && lastLine !== null;
      result.counts = ended && lastLine ? endMarker(lastLine) : null;
      if (!result.counts) controller.error(new ExportCutOff());
    },
  });
  await body.pipeThrough(count).pipeTo(target.writable, { signal });
  target.finish();
  return { bytes, counts: result.counts ?? {} };
}

/** "harbor-labs-export-2026-12-21.ndjson" */
export function exportFileName(slug: string, now = new Date()): string {
  return `${slug}-export-${now.toISOString().slice(0, 10)}.ndjson`;
}

const SIZE = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });

/** "840 KB", "12.4 MB" */
export function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${SIZE.format(Math.max(bytes, 1) / 1024)} KB`;
  return `${SIZE.format(bytes / (1024 * 1024))} MB`;
}
