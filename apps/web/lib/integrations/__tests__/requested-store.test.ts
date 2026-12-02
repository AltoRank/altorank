import { afterEach, describe, expect, it, vi } from "vitest";
import { markRequested, subscribeRequested, wasRequested } from "../requested-store";

// "Requested" survives a reload for the person who clicked, in their browser
// only, and the page behaves as before when storage is unavailable.

function fakeWindow(storage: Partial<Storage> | (() => never)) {
  const listeners = new Map<string, Set<() => void>>();
  const win = {
    addEventListener: (t: string, f: () => void) => {
      if (!listeners.has(t)) listeners.set(t, new Set());
      listeners.get(t)!.add(f);
    },
    removeEventListener: (t: string, f: () => void) => listeners.get(t)?.delete(f),
    dispatchEvent: (e: Event) => {
      listeners.get(e.type)?.forEach((f) => f());
      return true;
    },
  } as Record<string, unknown>;
  Object.defineProperty(win, "localStorage", {
    get: typeof storage === "function" ? storage : () => storage,
  });
  vi.stubGlobal("window", win);
}

function memoryStorage(): Storage {
  const m = new Map<string, string>();
  return {
    getItem: (k) => m.get(k) ?? null,
    setItem: (k, v) => void m.set(k, v),
    removeItem: (k) => void m.delete(k),
    clear: () => m.clear(),
    key: () => null,
    get length() { return m.size; },
  };
}

afterEach(() => vi.unstubAllGlobals());

describe("requested store", () => {
  it("remembers a request by integration id", () => {
    fakeWindow(memoryStorage());
    expect(wasRequested("webflow")).toBe(false);
    markRequested("webflow");
    expect(wasRequested("webflow")).toBe(true);
    expect(wasRequested("wix")).toBe(false);
  });

  it("tells subscribers, so every button for that id updates", () => {
    fakeWindow(memoryStorage());
    const seen = vi.fn();
    const off = subscribeRequested(seen);
    markRequested("ghost");
    expect(seen).toHaveBeenCalledOnce();
    off();
    markRequested("ghost");
    expect(seen).toHaveBeenCalledOnce();
  });

  it("works with no storage at all", () => {
    fakeWindow(() => {
      throw new DOMException("blocked", "SecurityError");
    });
    expect(wasRequested("ghost")).toBe(false);
    expect(() => markRequested("ghost")).not.toThrow();
  });

  it("works when storage refuses writes", () => {
    fakeWindow({
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
    });
    expect(wasRequested("ghost")).toBe(false);
    expect(() => markRequested("ghost")).not.toThrow();
  });

  it("is a no-op on the server", () => {
    expect(typeof window).toBe("undefined");
    expect(wasRequested("ghost")).toBe(false);
    expect(() => subscribeRequested(() => {})()).not.toThrow();
  });
});
