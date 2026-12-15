import { afterEach, expect, it, vi } from "vitest";
import { lastCopyFormat, rememberCopyFormat, subscribeToCopyFormat } from "../copy-format";

afterEach(() => vi.unstubAllGlobals());

it("remembers a format only on its own site and updates other copy controls", () => {
  const values = new Map<string, string>();
  vi.stubGlobal("window", Object.assign(new EventTarget(), {
    localStorage: { getItem: values.get.bind(values), setItem: values.set.bind(values) },
  }));
  const changed = vi.fn();
  const unsubscribe = subscribeToCopyFormat(changed);
  rememberCopyFormat("site1", "markdown");
  expect(lastCopyFormat("site2")).toBeNull();
  expect(lastCopyFormat("site1")).toBe("markdown");
  expect([...values.values()]).toEqual(["markdown"]);
  expect(changed).toHaveBeenCalledTimes(1);
  unsubscribe();
  rememberCopyFormat("site1", "html");
  expect(lastCopyFormat("site1")).toBe("html");
  expect(changed).toHaveBeenCalledTimes(1);
});

it("keeps copy usable if local storage is unavailable or malformed", () => {
  vi.stubGlobal("window", { localStorage: { getItem: () => "not a format" } });
  expect(lastCopyFormat("a")).toBeNull();
  vi.stubGlobal("window", { get localStorage() { throw new Error("storage blocked"); } });
  expect(lastCopyFormat("a")).toBeNull();
  expect(() => rememberCopyFormat("a", "html")).not.toThrow();
});
