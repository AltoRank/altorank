import { after } from "next/server";

/**
 * For work that its caller may not wait for: the tab is closed, a scheduler
 * hangs up after five minutes. A server that is told to stop, as on every
 * deploy, waits for open connections and for what is registered with `after()`.
 * Anything else ends half way, and a draft is lost after it was paid for.
 */
export function untilDone<T>(work: Promise<T>): Promise<T> {
  const settled = work.then(
    () => {},
    () => {},
  );
  try {
    after(settled);
  } catch {
    // Not inside a request, as in most tests.
  }
  return work;
}
