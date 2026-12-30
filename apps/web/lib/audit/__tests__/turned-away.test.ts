import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearRefusal, resetHostCircuit } from "../host-circuit";
import { TurnedAway } from "../turned-away";

/**
 * Whose refusal it was. A page's: everything else is read. A folder's: the rest
 * is read. The site's: a handful of requests, and then none.
 */

const SITE = "https://acme.example";
const top = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => `/page-${from + i}`);
const inFolder = (folder: string, n: number) => Array.from({ length: n }, (_, i) => `${folder}/part-${i + 1}`);

beforeEach(resetHostCircuit);

/** Reads `paths` as the page step does, `readers` at a time, where `closed` says which refuse us. */
function run(paths: string[], closed: (path: string, nth: number) => boolean, { readers = 1, cap = 40 } = {}) {
  const away = new TurnedAway();
  const queue = paths.map((p) => ({ url: SITE + p }));
  const underWay: string[] = [];
  const asked: string[] = [];
  const refused: string[] = [];
  for (;;) {
    while (underWay.length < readers) {
      const at = away.next(queue, cap - asked.length, underWay);
      if (at < 0) break;
      const [{ url }] = queue.splice(at, 1);
      underWay.push(url);
      asked.push(url.slice(SITE.length));
    }
    const url = underWay.shift();
    if (!url) break;
    const path = url.slice(SITE.length);
    const no = closed(path, asked.indexOf(path) + 1);
    if (no) refused.push(path);
    away.told(url, no ? 403 : 200, no ? { at: url, kind: "refused" } : null);
  }
  return { asked, refused, read: asked.filter((p) => !refused.includes(p)), closed: away.closed(`${SITE}/`) };
}

describe("a site that turns nobody away", () => {
  it("is asked for its pages in their own order, whatever else goes wrong", () => {
    const away = new TurnedAway();
    const queue = top(1, 8).map((p) => ({ url: SITE + p }));
    for (const status of [200, 404, 500, 0, 503, 301, 0, 0]) {
      expect(away.next(queue, 40)).toBe(0);
      expect(away.told(queue.shift()!.url, status, null)).toBeNull();
    }
    expect(away.next(queue, 40)).toBe(-1);
  });

  it("is asked for no more than the run may ask", () => {
    expect(new TurnedAway().next([{ url: SITE }], 0)).toBe(-1);
    expect(run(top(1, 50), (p) => p === "/page-3").asked).toHaveLength(40);
  });
});

describe("a page that turns us away", () => {
  it("costs that page, wherever it stands and however many are read at once", () => {
    const paths = [...top(1, 6), ...inFolder("/blog", 8), ...top(7, 12)];
    for (const readers of [1, 3, 4]) {
      for (const page of paths) {
        const { asked, read, closed } = run(paths, (p) => p === page, { readers });
        expect(asked, page).toHaveLength(paths.length);
        expect(read, page).toHaveLength(paths.length - 1);
        expect(closed, page).toBeNull();
      }
    }
  });

  // The newest posts come first, and are what there is time for.
  it("does not change the order of the others", () => {
    const paths = top(1, 20);
    for (const readers of [1, 3, 4]) {
      const { asked } = run(paths, (p) => p === "/page-2", { readers });
      const late = asked.filter((p, i) => paths.indexOf(p) > i + readers); // the one page that settled it
      expect(late.length, `${readers} at a time`).toBeLessThanOrEqual(1);
    }
  });

  it("does not close a site that has two of them side by side, or one page in ten", () => {
    for (const readers of [1, 3, 4]) {
      expect(run(top(1, 30), (p) => p === "/page-9" || p === "/page-10", { readers }).read).toHaveLength(28);
      expect(run(top(1, 30), (p) => p.endsWith("5")).read).toHaveLength(27);
    }
  });
});

describe("a folder that turns us away", () => {
  it.each([1, 3, 4])("is given up after a few pages, and the rest is read, %i at a time", (readers) => {
    const { refused, read, closed } = run([...inFolder("/blog", 40), ...top(1, 15)], (p) => p.startsWith("/blog"), { readers });
    expect(refused).toHaveLength(5);
    expect(read).toHaveLength(15);
    expect(closed).toBeNull();
  });

  // Three closed parts would look like a closed site if their pages were asked for one part after another.
  it.each([1, 3, 4])("is told from the site when there are several of them, %i at a time", (readers) => {
    const parts = [...inFolder("/blog", 8), ...inFolder("/docs", 8), ...top(1, 10), ...inFolder("/shop", 8)];
    const { read, closed } = run(parts, (p) => !p.startsWith("/page"), { readers });
    expect(read).toHaveLength(10);
    expect(closed).toBeNull();
  });

  it("is what its own page belongs to, with or without a language before it", () => {
    for (const folder of ["/blog", "/it/blog"]) {
      resetHostCircuit();
      const away = new TurnedAway();
      for (const path of [folder, `${folder}/`, `${folder}/a`, `${folder}/a/b`, `${folder}/c`]) away.told(SITE + path, 403, { at: SITE + path, kind: "refused" });
      expect(away.closed(`${SITE}${folder}/d`)).toBe("folder");
      expect(away.closed(`${SITE}/it/shop/d`)).toBeNull();
      expect(away.closed(`${SITE}/blogroll`)).toBeNull();
    }
  });

  it("goes on being read when only its first pages are closed", () => {
    const closed = (p: string) => p.startsWith("/blog") && Number(p.split("-")[1]) <= 12;
    expect(run(inFolder("/blog", 40), closed).read).toHaveLength(28);
    resetHostCircuit();
    expect(run([...inFolder("/blog", 40), ...top(1, 9)], closed, { cap: 60 }).read).toHaveLength(37); // when nobody doubts the site any more
  });
});

describe("a site that turns us away", () => {
  const paths = [...inFolder("/blog", 30), ...top(1, 15)];
  it.each([[1, 5], [3, 5], [4, 6]])("is left alone, read %i at a time, after %i refused pages", (readers, most) => {
    for (const from of [1, 2, 10, 20]) {
      resetHostCircuit();
      const { refused, closed } = run(paths, (_, nth) => nth >= from, { readers });
      expect(refused.length, `from ${from}`).toBeLessThanOrEqual(most);
      expect(closed, `from ${from}`).toBe("host");
    }
  });

  it("is left alone too when a cache goes on answering for some of its pages", () => {
    const { refused, closed } = run(paths, (p) => !p.endsWith("5"));
    expect(refused.length).toBeLessThanOrEqual(10);
    expect(closed).toBe("host");
  });

  // A server that is going down gives both.
  it("does not answer with an error page", () => {
    const away = new TurnedAway();
    const say = (n: number, status: number) => away.told(`${SITE}/page-${n}`, status, status === 403 ? { at: `${SITE}/page-${n}`, kind: "refused" } : null);
    [403, 503, 403, 500, 403, 503, 403, 503, 403].forEach((status, n) => say(n, status));
    expect(away.closed(`${SITE}/`)).toBe("host");
  });

  it("is one and the same with and without www", () => {
    const away = new TurnedAway();
    for (const p of top(1, 5)) away.told(`https://www.acme.example${p}`, 403, { at: `https://www.acme.example${p}`, kind: "refused" });
    expect(away.closed(`${SITE}/page-6`)).toBe("host");
  });
});

// The page step comes right after the crawl.
describe("the next one to read a host in doubt", () => {
  const refuse = (paths: string[], at = Date.now()) => {
    const away = new TurnedAway();
    vi.setSystemTime(at);
    for (const p of paths) away.told(SITE + p, 403, { at: SITE + p, kind: "refused" });
    return away.closed(`${SITE}/`);
  };
  beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); });
  afterEach(() => { vi.useRealTimers(); });

  it("needs two refusals of its own to see that it is the site", () => {
    expect(refuse(top(1, 4))).toBeNull();
    expect(refuse(top(1, 1))).toBeNull();
    resetHostCircuit();
    refuse(top(1, 4));
    expect(refuse(top(1, 2))).toBe("host");
  });

  it("starts with the page that settles it, and reads on when that is answered", () => {
    refuse(top(1, 3));
    const { asked, read } = run([...inFolder("/blog", 5), ...top(1, 10)], () => false);
    expect(asked[0]).not.toBe("/blog/part-1");
    expect(read).toHaveLength(15);
  });

  it("starts afresh after a minute, or once the ban has been waited out", () => {
    const now = Date.now();
    refuse(top(1, 4), now);
    expect(refuse(top(1, 2), now + 61_000)).toBeNull();
    refuse(top(1, 4), now + 62_000);
    clearRefusal(SITE);
    expect(refuse(top(1, 2), now + 63_000)).toBeNull();
  });
});

describe("the page that settles a doubt", () => {
  it("comes from the middle of the folders that turned us away least", () => {
    const away = new TurnedAway();
    const say = (path: string) => away.told(SITE + path, 403, { at: SITE + path, kind: "refused" });
    ["/docs/a", "/blog/a", "/blog/b"].forEach(say);
    const queue = ["/blog/c", "/docs/b", "/x", "/y", "/z", "/docs/c"].map((p) => ({ url: SITE + p }));
    expect(queue[away.next(queue, 40)].url).toBe(`${SITE}/y`);
    // Another reader is waiting for one of those: the folders it is not in come first.
    const folders = ["/docs/b", "/shop/a", "/news/a"].map((p) => ({ url: SITE + p }));
    expect(folders[away.next(folders, 40, [`${SITE}/news/b`])].url).toBe(`${SITE}/shop/a`);
  });

  it("is one of the site in doubt", () => {
    const away = new TurnedAway();
    for (const p of top(1, 3)) away.told(SITE + p, 403, { at: SITE + p, kind: "refused" });
    const queue = [...top(4, 6).map((p) => ({ url: SITE + p })), ...top(1, 9).map((p) => ({ url: `https://docs.example${p}` }))];
    expect(queue[away.next(queue, 40)].url).toBe(`${SITE}/page-5`);
  });

  // What is under way may close it already: no more than that is worth asking for.
  it("is waited for when what is under way settles it", () => {
    const away = new TurnedAway();
    for (const p of top(1, 3)) away.told(SITE + p, 403, { at: SITE + p, kind: "refused" });
    const queue = [...top(4, 10).map((p) => ({ url: SITE + p })), { url: "https://shop.example/" }];
    expect(away.next(queue, 40, [`${SITE}/a`])).toBeLessThan(7);
    expect(away.next(queue, 40, [`${SITE}/a`, `${SITE}/b`])).toBe(7); // another host has nothing to do with it
    expect(away.next(queue.slice(0, 7), 40, [`${SITE}/a`, `${SITE}/b`])).toBe(-1);
  });

  it("is due as soon as what is under way could make it three", () => {
    const away = new TurnedAway();
    away.told(`${SITE}/page-1`, 403, { at: `${SITE}/page-1`, kind: "refused" });
    const queue = top(2, 10).map((p) => ({ url: SITE + p }));
    expect(away.next(queue, 40, [`${SITE}/a`])).toBe(0);
    expect(away.next(queue, 40, [`${SITE}/a`, `${SITE}/b`])).toBe(4);
  });
});

describe("somebody else's refusal", () => {
  it("is not this site's, which answered with a redirect", () => {
    for (const at of [() => "https://booking.example/acme", (p: string) => `https://booking.example${p}`]) {
      const away = new TurnedAway();
      for (const p of top(1, 9)) away.told(SITE + p, 403, { at: at(p), kind: "challenge" });
      expect(away.closed(`${SITE}/`)).toBeNull();
      expect(away.closed(at("/page-1"))).not.toBeNull(); // and nobody is sent there again
    }
  });

  // Forty old posts that lead to a blog elsewhere took all the places of a site with five pages of its own.
  it("closes the folder that leads there, as a closed page of this site does", () => {
    for (const at of [(p: string) => `https://blog.example${p}`, () => `${SITE}/login`]) {
      const away = new TurnedAway();
      for (const p of inFolder("/blog", 9)) away.told(SITE + p, 403, { at: at(p), kind: "refused" });
      expect(away.closed(`${SITE}/blog/part-10`)).toBe("folder");
      expect(away.closed(`${SITE}/about`)).toBeNull();
    }
  });

  it("does not undo that this site answers", () => {
    const away = new TurnedAway();
    for (const p of top(1, 4)) away.told(SITE + p, 403, { at: SITE + p, kind: "refused" });
    for (const p of top(5, 6)) away.told(SITE + p, 403, { at: "https://booking.example/acme", kind: "refused" });
    for (const p of top(7, 8)) away.told(SITE + p, 403, { at: SITE + p, kind: "refused" });
    expect(away.closed(`${SITE}/`)).toBeNull();
  });
});

describe("no answer at all", () => {
  it("is a refusal from a host in doubt, and from no other", () => {
    const away = new TurnedAway();
    for (const p of top(1, 9)) expect(away.told(SITE + p, 0, null)).toBeNull();
    for (const p of top(1, 3)) away.told(SITE + p, 403, { at: SITE + p, kind: "refused" });
    expect(away.told(`${SITE}/page-4`, 0, null)).toEqual({ at: `${SITE}/page-4`, kind: "dropped" });
  });
});
