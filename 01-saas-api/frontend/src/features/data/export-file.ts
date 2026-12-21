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

/**
 * Pipes the export into the target, reporting bytes as they arrive. Rejects (and aborts the
 * target, so no partial file is kept) if the stream breaks, the signal fires, or the data
 * doesn't end with a complete line: the API cuts the stream off when it fails mid-export.
 */
export async function writeExport(
  body: ReadableStream<Uint8Array>,
  target: ExportTarget,
  onProgress: (bytes: number) => void,
  signal: AbortSignal,
): Promise<number> {
  let bytes = 0;
  let last = 0x0a;
  const count = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      if (chunk.length > 0) {
        bytes += chunk.length;
        last = chunk[chunk.length - 1] ?? last;
        onProgress(bytes);
      }
      controller.enqueue(chunk);
    },
    flush(controller) {
      if (last !== 0x0a) controller.error(new ExportCutOff());
    },
  });
  await body.pipeThrough(count).pipeTo(target.writable, { signal });
  target.finish();
  return bytes;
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
