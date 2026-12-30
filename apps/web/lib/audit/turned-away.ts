// ---------------------------------------------------------------------------
// Whose refusal was it: the page's, a folder's or the whole site's?
// ---------------------------------------------------------------------------
//
// One page that turns us away says nothing about the next: a checkout behind a
// bot check, a page for members, a file the storage does not have. A site that
// has had enough of us gives the same answer everywhere. One refusal cannot
// tell the two apart, and an extra question to find out keeps a ban alive. So
// nothing extra is asked: the pages we want anyway are, in an order that tells.
//
// Each part of a site, its host and the first folder of an address, has one
// count: a refused page adds one, an answered page takes one off. In doubt, a
// folder goes to the back of the list, and the next page comes from the middle
// of the folders that turned us away least, not from next to the refused one.
// When that and the one after it are refused too, the part is closed for this
// run. A site that turns nobody away never gets a count, and its pages keep
// their order.
//
// Whoever reads a host within a minute of a doubt about it starts in doubt: a
// ban that began on the last pages of the crawl is still on in the page step.
// Two refusals of its own settle it.

import { doubtAbout, hostOf, isSiteAnswer, rememberDoubt, type Refusal } from "./host-circuit";

/** One or two refusals are those pages' own. From three on it may be more than them. */
export const IN_DOUBT = 3;
/**
 * More than a run has readers: what was under way at the first refusal must
 * not close anything by itself.
 */
export const CLOSED = 5;

const LANGUAGE = /^[a-z]{2}(-[a-z]{2})?$/i;

/**
 * The first folder of an address, with its language: "/blog" for /blog/ and all
 * below it, "/it/blog" for /it/blog/a-post. A page in no folder is one by itself.
 */
export function folderOf(url: string): string {
  const segments = new URL(url).pathname.split("/").filter(Boolean);
  return `/${segments.slice(0, LANGUAGE.test(segments[0] ?? "") ? 2 : 1).join("/")}`;
}

interface Parts {
  host: string;
  /** With its host: two hosts may both have a /blog. */
  folder: string;
}

/** What one run has been told, and what it should ask for next. */
export class TurnedAway {
  private readonly counts = new Map<string, number>();
  private readonly parts = new Map<string, Parts>();

  private partsOf(url: string): Parts {
    let parts = this.parts.get(url);
    if (!parts) {
      const host = hostOf(url) ?? url;
      this.parts.set(url, (parts = { host, folder: host + (URL.canParse(url) ? folderOf(url) : "") }));
    }
    return parts;
  }

  /** The count of an address's host, or of its folder. */
  private count(url: string, part: keyof Parts): number {
    const key = this.partsOf(url)[part];
    return this.counts.get(key) ?? (part === "host" ? doubtAbout(key) : 0);
  }

  private add(url: string, n: number, parts: Array<keyof Parts> = ["host", "folder"]): void {
    for (const part of parts) {
      const count = this.count(url, part) + n;
      if (count < 0) continue; // answered, and never in doubt
      const key = this.partsOf(url)[part];
      this.counts.set(key, count);
      if (part === "host") rememberDoubt(key, Math.min(count, IN_DOUBT));
    }
  }

  /** What is closed for this run around an address: its host, else its folder. */
  closed(url: string): "host" | "folder" | null {
    if (this.count(url, "host") >= CLOSED) return "host";
    return this.count(url, "folder") >= CLOSED ? "folder" : null;
  }

  /**
   * Which of `queue` to ask for next, when `left` more may be asked and
   * `underWay` still are; -1 when none is worth it, as far as we have been told.
   */
  next(queue: ReadonlyArray<{ url: string }>, left: number, underWay: readonly string[] = []): number {
    if (left <= 0 || !queue.length) return -1;
    if (!this.counts.size && !this.count(queue[0].url, "host")) return 0;
    const asking = (i: number, part: keyof Parts) => underWay.filter((url) => this.partsOf(url)[part] === this.partsOf(queue[i].url)[part]).length;
    // Closed, or closed as soon as what is under way is refused as well: that has to come back first.
    const full = (i: number, part: keyof Parts) => this.count(queue[i].url, part) + asking(i, part) >= CLOSED;
    const open = [...queue.keys()].filter((i) => !full(i, "host") && !full(i, "folder"));
    const late = (i: number) => this.count(queue[i].url, "folder") >= IN_DOUBT;
    const list = [...open.filter((i) => !late(i)), ...open.filter(late)];
    if (!list.length) return -1;
    // What is under way counts here too: with four readers, three neighbours of
    // the first refused page have been asked for by the time it is refused.
    const refused = this.count(queue[list[0]].url, "host");
    const doubt = late(list[0]) || (refused > 0 && refused + asking(list[0], "host") >= IN_DOUBT);
    if (!doubt) return list[0];
    const alike = list.filter((i) => this.partsOf(queue[i].url).host === this.partsOf(queue[list[0]].url).host && late(i) === late(list[0]));
    const suspicion = (i: number) => this.count(queue[i].url, "folder") + asking(i, "folder");
    const least = Math.min(...alike.map(suspicion));
    const best = alike.filter((i) => suspicion(i) === least);
    return best[best.length >> 1];
  }

  /**
   * What an address came back with. Returns the refusal it counts as, if it
   * does: no answer at all is one from a host that has been refusing us.
   */
  told(url: string, status: number, refusal: Refusal | null): Refusal | null {
    if (!refusal && status === 0 && this.count(url, "host") >= IN_DOUBT) refusal = { at: url, kind: "dropped" };
    if (!refusal) {
      if (isSiteAnswer(status)) this.add(url, -1);
      return null;
    }
    // A folder in doubt speaks for itself, no longer for its host: however
    // many pages it has, it is one closed part of a site.
    this.add(refusal.at, 1, this.count(refusal.at, "folder") >= IN_DOUBT ? ["folder"] : undefined);
    // A redirect led there, and the rest of this folder may well lead there
    // too. To another host, and this one has answered.
    const [from, by] = [this.partsOf(url), this.partsOf(refusal.at)];
    if (from.folder !== by.folder) this.add(url, 1, ["folder"]);
    if (from.host !== by.host) this.add(url, -1, ["host"]);
    return refusal;
  }
}
