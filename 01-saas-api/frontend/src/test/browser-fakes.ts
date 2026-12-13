// Browser APIs jsdom lacks, faked just enough for the session manager: Web Locks (a per-name
// queue) and a BroadcastChannel that delivers to every other instance with the same name,
// asynchronously, like the real one.

type LockCallback = (lock: { name: string; mode: "exclusive" }) => unknown;

function installLocks() {
  const tails = new Map<string, Promise<unknown>>();
  const locks = {
    request(name: string, callback: LockCallback): Promise<unknown> {
      const previous = tails.get(name) ?? Promise.resolve();
      const run = previous.then(() => callback({ name, mode: "exclusive" }));
      tails.set(
        name,
        run.catch(() => undefined),
      );
      return run;
    },
  };
  Object.defineProperty(navigator, "locks", { value: locks, configurable: true });
}

class FakeBroadcastChannel extends EventTarget {
  private static readonly channels = new Map<string, Set<FakeBroadcastChannel>>();
  private closed = false;
  readonly name: string;

  constructor(name: string) {
    super();
    this.name = name;
    const peers = FakeBroadcastChannel.channels.get(name) ?? new Set();
    peers.add(this);
    FakeBroadcastChannel.channels.set(name, peers);
  }

  postMessage(message: unknown) {
    if (this.closed) throw new DOMException("Channel is closed", "InvalidStateError");
    for (const peer of FakeBroadcastChannel.channels.get(this.name) ?? []) {
      if (peer === this) continue;
      const data: unknown = structuredClone(message);
      queueMicrotask(() => {
        if (!peer.closed) peer.dispatchEvent(new MessageEvent("message", { data }));
      });
    }
  }

  close() {
    this.closed = true;
    FakeBroadcastChannel.channels.get(this.name)?.delete(this);
  }
}

/**
 * A media query that never matches (desktop, light, no reduced motion), for environments with
 * no matchMedia. Current jsdom has its own, which answers for a 1024px-wide window: a test that
 * needs a wider one stubs matchMedia itself (see the task table tests).
 */
function installMatchMedia() {
  if (typeof window.matchMedia === "function") return;
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      addListener: () => undefined,
      removeListener: () => undefined,
      dispatchEvent: () => false,
    }),
  });
}

/** Radix measures with ResizeObserver; jsdom has none. */
class FakeResizeObserver {
  observe() {
    return undefined;
  }
  unobserve() {
    return undefined;
  }
  disconnect() {
    return undefined;
  }
}

export function installBrowserFakes() {
  installLocks();
  installMatchMedia();
  // jsdom lacks both; the types claim they always exist, hence the `in` checks.
  if (!("ResizeObserver" in globalThis)) {
    Object.defineProperty(globalThis, "ResizeObserver", {
      value: FakeResizeObserver,
      configurable: true,
      writable: true,
    });
  }
  if (!("scrollIntoView" in Element.prototype)) {
    Object.defineProperty(Element.prototype, "scrollIntoView", {
      value: () => undefined,
      configurable: true,
      writable: true,
    });
  }
  // input-otp probes for password-manager badges with it; jsdom has no layout.
  if (!("elementFromPoint" in Document.prototype)) {
    Object.defineProperty(Document.prototype, "elementFromPoint", {
      value: () => null,
      configurable: true,
      writable: true,
    });
  }
  Object.defineProperty(globalThis, "BroadcastChannel", {
    value: FakeBroadcastChannel,
    configurable: true,
    writable: true,
  });
}
