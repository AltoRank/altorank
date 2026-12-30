import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearRefusal, rememberWord, resetHostCircuit } from "../host-circuit";
import { TurnedAway } from "../turned-away";

/**
 * Whose refusal it was. A page's: everything else is read. A folder's: the rest
 * is read. The site's: a handful of requests, and then none.
 */

const SITE = "https://acme.example";
const top = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => `/page-${from + i}`);
const inFolder = (folder: string, n: number) => Array.from({ length: n }, (_, i) => `${folder}/part-${i + 1}`);

beforeEach(resetHostCircuit);

const queued = (...paths: string[]) => paths.map((p) => ({ url: SITE + p }));
const refusal = (path: string) => ({ at: SITE + path, kind: "refused" as const });

/**
 * Reads `paths` as the page step does, `readers` at a time, where `closed`
 * says which refuse us, by their address and by how many requests there were.
 * `again` is what was asked for once more.
 */
function run(paths: string[], closed: (path: string, nth: number) => boolean, { readers = 1, cap = 40, readBefore = [] as string[] } = {}) {
  const away = new TurnedAway((url) => readBefore.includes(url.slice(SITE.length)));
  const queue = queued(...paths);
  const underWay: Array<{ url: string; nth: number }> = [];
  const asked: string[] = [], again: string[] = [], refused: string[] = [];
  for (;;) {
    while (underWay.length < readers) {
      const at = away.next(queue, cap - asked.length, underWay.map(({ url }) => url));
      const read = at < 0 && !underWay.length && asked.length < cap ? away.witness(queue) : null;
      if (at < 0 && !read) break;
      const url = read ?? queue.splice(at, 1)[0].url;
      (read ? again : asked).push(url.slice(SITE.length));
      underWay.push({ url, nth: asked.length + again.length });
    }
    const next = underWay.shift();
    if (!next) break;
    const path = next.url.slice(SITE.length);
    const no = closed(path, next.nth);
    if (no) refused.push(path);
    away.told(next.url, no ? 403 : 200, no ? refusal(path) : null);
  }
  return { asked, again, refused, read: asked.filter((p) => !refused.includes(p)), closed: away.closed(`${SITE}/`) };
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

// A shop's cart, account and login stand side by side in its sitemap, once in
// every language, and the posts for members are a blog's newest.
describe("pages closed side by side", () => {
  it.each([1, 3, 4])("cost those pages, however many and wherever they stand, %i at a time", (readers) => {
    for (const n of [3, 4, 6, 8]) {
      for (let before = 0; before + n <= 20; before++) {
        resetHostCircuit();
        const { read } = run(top(1, 20), (p) => Number(p.slice(6)) > before && Number(p.slice(6)) <= before + n, { readers });
        expect(read, `${n} after ${before}`).toHaveLength(20 - n);
      }
    }
  });

  it.each([1, 3, 4])("do so in two languages, %i at a time", (readers) => {
    const own = ["/account", "/cart", "/checkout", "/login"];
    const shop = [...top(1, 13), ...own, ...[...top(1, 13), ...own].map((p) => `/it${p}`)];
    expect(run(shop, (p) => own.some((page) => p.endsWith(page)), { readers }).read).toHaveLength(26);
  });

  it.each([1, 3, 4])("do so at the head of a blog, %i at a time", (readers) => {
    const { read } = run([...top(1, 5), ...inFolder("/blog", 60)], (p) => /^\/blog\/part-[1-8]$/.test(p), { readers, cap: 120 });
    expect(read).toHaveLength(57);
  });
});

describe("a folder that turns us away", () => {
  it.each([1, 3, 4])("is given up after a few pages, and the rest is read, %i at a time", (readers) => {
    const { refused, read, closed } = run([...inFolder("/blog", 40), ...top(1, 15)], (p) => p.startsWith("/blog"), { readers });
    expect(refused).toHaveLength(5);
    expect(read).toHaveLength(15);
    expect(closed).toBeNull();
    // Once it is told from the site, in their own order: a run may not get to the last ones.
    const places = read.slice(3).map((p) => Number(p.slice(6)));
    expect(places).toEqual(places.toSorted((a, b) => a - b));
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

  // Its newest posts are for members, and the site has more pages than a run may
  // ask for: a blog that waited behind all of them was never read, on any night.
  it.each([1, 3, 4])("waits for the doubt about the site to pass, and not for the rest of a long one, %i at a time", (readers) => {
    for (const newest of [3, 4, 7]) {
      for (const before of [0, 9]) {
        resetHostCircuit();
        const site = [...top(1, before), ...inFolder("/blog", 20), ...top(before + 1, 90)];
        const { read } = run(site, (p) => p.startsWith("/blog") && Number(p.split("-")[1]) <= newest, { readers, cap: 60 });
        expect(read.filter((p) => p.startsWith("/blog")), `${newest} closed, after ${before} pages`).toHaveLength(20 - newest);
      }
    }
  });

  // Three answers from elsewhere tell its refusals from a ban, and then the post furthest from them is asked for.
  it("waits for as long as the site has a count, and not for a page more", () => {
    const { asked } = run([...inFolder("/blog", 20), ...top(1, 20)], (p) => /^\/blog\/part-[1-3]$/.test(p));
    expect(asked.slice(0, 7)).toEqual(["/blog/part-1", "/blog/part-2", "/blog/part-3", "/page-20", "/page-1", "/page-2", "/blog/part-20"]);
  });

  // The third to the fifth post are closed, and so is the oldest, which stands
  // furthest from them. Two other pages turned the crawl away a moment ago.
  it("is settled at once by a page of its own when it is one refusal from closed", () => {
    for (const readBefore of [[], ["/blog/part-9"]]) {
      resetHostCircuit();
      for (const p of top(1, 2)) rememberWord(SITE + p, refusal(p));
      const closed = [...top(1, 2), ...[3, 4, 5, 20].map((n) => `/blog/part-${n}`)];
      const { again, read } = run([...top(1, 2), ...inFolder("/blog", 20), ...top(3, 90)], (p) => closed.includes(p), { readBefore });
      expect(again).toEqual(readBefore.length ? [] : ["/blog/part-1"]);
      expect(read.filter((p) => p.startsWith("/blog"))).toHaveLength(16);
    }
  });

  it("is settled by the page furthest from the closed ones when none of its own has answered", () => {
    const closed = [1, 2, 3, 4, 20].map((n) => `/blog/part-${n}`);
    const { read } = run([...inFolder("/blog", 20), ...top(1, 90)], (p) => closed.includes(p));
    expect(read.filter((p) => p.startsWith("/blog"))).toHaveLength(15);
  });

  // Every page was read on an earlier night. The newest seven posts are for members now, and in one case the oldest too.
  it.each([1, 3, 4])("goes on being read when pages that answered before are closed now, %i at a time", (readers) => {
    const site = [...inFolder("/blog", 41), ...top(1, 39)];
    for (const oldest of [41, 42]) {
      resetHostCircuit();
      const isClosed = (p: string) => p.startsWith("/blog") && (Number(p.split("-")[1]) <= 7 || Number(p.split("-")[1]) >= oldest);
      const { read } = run(site, isClosed, { readers, cap: 120, readBefore: site });
      expect(read.filter((p) => p.startsWith("/blog")), `closed from ${oldest} on`).toHaveLength(oldest - 1 - 7);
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
  const refuse = (paths: string[], at = Date.now(), by = SITE) => {
    const away = new TurnedAway();
    vi.setSystemTime(at);
    for (const p of paths) away.told(SITE + p, 403, { at: by + p, kind: "refused" });
    return away.closed(`${by}/`);
  };
  beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); });
  afterEach(() => { vi.useRealTimers(); });

  it("needs two refusals of its own to see that it is the site", () => {
    expect(refuse(top(1, 4))).toBeNull();
    expect(refuse(top(1, 1))).toBeNull();
    resetHostCircuit();
    refuse(top(1, 4));
    expect(refuse(top(1, 2))).toBe("host");
    // The same for a host that pages of this one lead to.
    const elsewhere = "https://booking.example";
    refuse(top(1, 4), Date.now(), elsewhere);
    expect(refuse(top(1, 2), Date.now(), elsewhere)).toBe("host");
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

describe("the page to ask for in doubt", () => {
  /** The pages of `list` still to ask for, when its first `refused` have been refused. */
  const after = (away: TurnedAway, refused: number, list: Array<{ url: string }>) => {
    away.next(list, 40);
    for (const { url } of list.slice(0, refused)) away.told(url, 403, { at: url, kind: "refused" });
    return list.slice(refused);
  };

  it("is the one furthest from those that turned us away, in the folders that did so least", () => {
    const away = new TurnedAway();
    const list = after(away, 3, queued("/docs/a", "/blog/a", "/blog/b", "/blog/c", "/docs/b", "/x", "/y", "/z", "/docs/c", "/blog/d"));
    expect(list[away.next(list, 40)].url).toBe(`${SITE}/z`);
    // Another reader is waiting for one of those: the folders it is not in come first.
    const folders = queued("/docs/b", "/shop/a", "/news/a");
    expect(folders[away.next(folders, 40, [`${SITE}/news/b`])].url).toBe(`${SITE}/shop/a`);
  });

  it("is one of the site in doubt", () => {
    const away = new TurnedAway();
    const list = after(away, 3, [...queued(...top(1, 6)), ...top(1, 9).map((p) => ({ url: `https://docs.example${p}` }))]);
    expect(list[away.next(list, 40)].url).toBe(`${SITE}/page-6`);
  });

  // In a ban the folder's next page would be refused too, and say nothing about the site.
  it("is one of the site in doubt even when a folder is one refusal from closed", () => {
    const away = new TurnedAway();
    const list = queued(...inFolder("/blog", 9), ...top(1, 9));
    away.next(list, 40);
    away.told(list[0].url, 200, null);
    for (const { url } of list.slice(1, 5)) away.told(url, 403, { at: url, kind: "refused" });
    const rest = list.slice(5);
    expect(rest[away.next(rest, 40)].url).toBe(`${SITE}/page-9`);
  });

  it("is as far from what is under way", () => {
    const away = new TurnedAway();
    const list = after(away, 3, queued(...top(1, 9)));
    expect(list[away.next(list, 40)].url).toBe(`${SITE}/page-9`);
    expect(list[away.next(list.slice(0, -1), 40, [`${SITE}/page-9`])].url).toBe(`${SITE}/page-6`);
  });

  // With four readers, three neighbours of the first refused page are under way by then.
  it("is due as soon as what is under way could make it three", () => {
    const away = new TurnedAway();
    const list = after(away, 1, queued(...top(1, 10)));
    expect(list.slice(1)[away.next(list.slice(1), 40, [`${SITE}/page-2`])].url).toBe(`${SITE}/page-3`);
    expect(list.slice(2)[away.next(list.slice(2), 40, [`${SITE}/page-2`, `${SITE}/page-3`])].url).toBe(`${SITE}/page-10`);
  });

  // What is under way may close it already: no more than that is worth asking for.
  it("is waited for when what is under way settles it", () => {
    const away = new TurnedAway();
    const list = [...after(away, 3, queued(...top(1, 10))), { url: "https://shop.example/" }];
    expect(away.next(list, 40, [`${SITE}/a`])).toBeLessThan(7);
    expect(away.next(list, 40, [`${SITE}/a`, `${SITE}/b`])).toBe(7); // another host has nothing to do with it
    expect(away.next(list.slice(0, 7), 40, [`${SITE}/a`, `${SITE}/b`])).toBe(-1);
  });

  // They would tell us nothing new, and there are others.
  it("is none that turned the crawl away a moment ago, while there are others", () => {
    for (const p of ["/page-1", "/page-2"]) rememberWord(SITE + p, refusal(p));
    const { asked, read } = run(top(1, 12), (p) => p === "/page-1" || p === "/page-2" || p === "/page-5");
    expect(asked).toEqual([...top(1, 1), ...top(3, 12), "/page-2"]);
    expect(read).toHaveLength(9);
  });
});

// Eight closed pages in a row and a ban look the same. What tells them apart is
// a page that has answered.
describe("the refusal that closes a site", () => {
  const eight = (p: string) => Number(p.slice(6)) >= 3 && Number(p.slice(6)) <= 10;

  it("comes from a page that had answered: asked for once more, the oldest first, and each once", () => {
    const { asked, again, closed } = run(top(1, 12), eight);
    expect(asked).toHaveLength(12);
    expect(again).toEqual(["/page-1", "/page-2"]);
    expect(closed).toBeNull();
    resetHostCircuit();
    const ban = run(top(1, 12), (_, nth) => nth > 4);
    expect(ban).toMatchObject({ again: ["/page-1"], closed: "host" });
    expect(ban.asked).toHaveLength(8);
  });

  it("comes from one that is asked for anyway, if the crawl or an earlier night has read it", () => {
    for (const readBefore of [[], ["/page-9"]]) {
      resetHostCircuit();
      if (!readBefore.length) rememberWord(`${SITE}/page-9`, null);
      const ban = run(top(1, 12), (_, nth) => nth > 4, { readBefore });
      expect(ban).toMatchObject({ again: [], closed: "host" });
      expect(ban.asked.at(-1)).toBe("/page-9");
    }
  });

  // A ban that was on when the night began.
  it("comes from that one too when nothing has answered in this run", () => {
    const { asked, closed } = run(top(1, 12), () => true, { readBefore: ["/page-4"] });
    expect(asked).toEqual([...top(1, 3), "/page-12", "/page-4"]);
    expect(closed).toBe("host");
  });

  it("comes from any page where none has answered", () => {
    expect(run(top(1, 12), () => true)).toMatchObject({ again: [], refused: { length: 5 }, closed: "host" });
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
