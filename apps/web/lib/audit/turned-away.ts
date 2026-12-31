// ---------------------------------------------------------------------------
// Whose refusal was it: the page's, a folder's or the whole site's?
// ---------------------------------------------------------------------------
//
// One page that turns us away says nothing about the next: a checkout behind a
// bot check, a page for members, a file the storage does not have. A site that
// has had enough of us gives the same answer everywhere. What tells the two
// apart is a page that has answered us before: when that one is refused, it is
// not the page.
//
// Each part of a site, its host and the first folder of an address, has one
// count: a refused page adds one, an answered page takes one off. From three
// on the part is in doubt. A folder in doubt goes to the back of the list until
// the host has no count left, no longer: the rest of a site may be more than a
// run can read. What is asked for next is the page furthest from those that
// turned us away: a cart and an account stand side by side in every sitemap.
//
// At five the part is closed for this run, and the fifth has to be a page that
// has answered before, where there is one: in the crawl a minute ago, on an
// earlier night, or in this run. When all of those have been read, one of them
// is asked for once more. That is the only request that we do not need for
// itself, and it is made only when one more refusal would close the part. A
// site that turns nobody away never gets a count, and its pages keep their
// order.
//
// Whoever reads a host within a minute of a doubt about it starts in doubt: a
// ban that began on the last pages of the crawl is still on in the page step.

import { answeredLately, doubtAbout, hostOf, isSiteAnswer, lastWordOf, rememberDoubt, rememberWord, type Refusal } from "./host-circuit";

/** One or two refusals are those pages' own. From three on it may be more than them. */
export const IN_DOUBT = 3;
/**
 * More than a run has readers: what was under way at the first refusal must
 * not close anything by itself.
 */
export const CLOSED = 5;
/** How many pages of one part are asked for once more. In a ban, a cache may go on answering for them. */
const ASKED_AGAIN = 3;

const LANGUAGE = /^[a-z]{2}(-[a-z]{2})?$/i;

/**
 * The first folder of an address, with its language: "/blog" for /blog/ and all
 * below it, "/it/blog" for /it/blog/a-post. A page in no folder is one by itself.
 */
export function folderOf(url: string): string {
  const segments = new URL(url).pathname.split("/").filter(Boolean);
  return `/${segments.slice(0, LANGUAGE.test(segments[0] ?? "") ? 2 : 1).join("/")}`;
}

/** The parts of a site that an address belongs to, by name: "acme.example" and "acme.example/blog". */
interface Parts {
  host: string;
  folder: string;
}

/** Those of `items` with the least of the first measure, of those the ones with the least of the second, and so on. */
function least<T>(items: T[], ...measures: Array<(item: T) => number | boolean>): T[] {
  for (const measure of measures) {
    const values = items.map((item) => Number(measure(item)));
    const lowest = values.reduce((a, b) => Math.min(a, b), Infinity);
    items = items.filter((_, i) => values[i] === lowest);
  }
  return items;
}

/** What one run has been told, and what it should ask for next. */
export class TurnedAway {
  private readonly counts = new Map<string, number>();
  private readonly parts = new Map<string, Parts>();
  /** Where each address stands in the list. */
  private readonly places = new Map<string, number>();
  /** The addresses in it that have answered before: in the crawl a moment ago, or an earlier run. */
  private readonly answered = new Set<string>();
  /** The addresses that turned us away: in this run, and in the crawl a moment ago. */
  private readonly refused = new Set<string>();
  /** The pages asked for once more, each with the part that it spoke for. */
  private readonly askedAgain = new Map<string, string>();

  /** `readBefore`: whether an earlier run has read this page. */
  constructor(private readonly readBefore: (url: string) => boolean = () => false) {}

  private partsOf(url: string): Parts {
    let parts = this.parts.get(url);
    if (!parts) {
      const host = hostOf(url) ?? url;
      this.parts.set(url, (parts = { host, folder: host + (URL.canParse(url) ? folderOf(url) : "") }));
    }
    return parts;
  }

  private count(part: string): number {
    return this.counts.get(part) ?? doubtAbout(part);
  }

  private add(n: number, ...parts: string[]): void {
    // Below zero: it answered, and was never in doubt.
    for (const part of parts) if (this.count(part) + n >= 0) this.counts.set(part, this.count(part) + n);
  }

  /**
   * The parts that a refusal of this address counts for. A folder in doubt
   * speaks for itself, no longer for its host: however many pages it has, it
   * is one closed part of a site.
   */
  private about(url: string): string[] {
    const { host, folder } = this.partsOf(url);
    return this.count(folder) >= IN_DOUBT ? [folder] : [host, folder];
  }

  /** What is closed for this run around an address: its host, else its folder. */
  closed(url: string): "host" | "folder" | null {
    const { host, folder } = this.partsOf(url);
    return this.count(host) >= CLOSED ? "host" : this.count(folder) >= CLOSED ? "folder" : null;
  }

  /**
   * Which of `queue` to ask for next, when `left` more may be asked and
   * `underWay` still are; -1 when none is worth it, as far as we have been told.
   */
  next(queue: ReadonlyArray<{ url: string }>, left: number, underWay: readonly string[] = []): number {
    if (left <= 0 || !queue.length) return -1;
    this.place(queue);
    if (!this.counts.size && !this.count(this.partsOf(queue[0].url).host)) return 0;

    // What is under way may be refused as well. With four readers, three
    // neighbours of the first refused page have been asked for by then.
    const asking = underWay.map((url) => this.partsOf(url));
    const worst = (part: string) => this.count(part) + asking.filter(({ host, folder }) => host === part || folder === part).length;
    const inDoubt = (part: string) => this.count(part) > 0 && worst(part) >= IN_DOUBT;

    const pages = queue
      .map(({ url }, i) => ({ i, url, ...this.partsOf(url), answered: this.answered.has(url) }))
      .filter(({ host, folder }) => worst(host) < CLOSED && worst(folder) < CLOSED);
    // The refusal that closes a part is for a page that has answered, where one can speak for it.
    const spokenFor = new Set([...this.witnesses().keys(), ...pages.filter((page) => page.answered).flatMap((page) => this.about(page.url))]);
    const open = pages.filter((page) => page.answered || !this.about(page.url).some((part) => worst(part) === CLOSED - 1 && spokenFor.has(part)));

    const taken = [...this.refused, ...underWay].flatMap((url) => this.places.get(url) ?? []);
    const nearness = (url: string) => -Math.min(...taken.map((place) => Math.abs(place - this.places.get(url)!)));

    // A folder that is one refusal from closed, while its host is out of doubt, is settled now, for the same reason.
    // By the page farthest from the refused ones: their neighbours may have closed as well since they answered.
    const last = pages.find((page) => !this.count(page.host) && this.count(page.folder) === CLOSED - 1 && spokenFor.has(page.folder));
    if (last) return least(open.filter((page) => page.folder === last.folder), (page) => nearness(page.url))[0]?.i ?? -1;

    // What turned the crawl away a moment ago comes last: it would tell us nothing new.
    const best = least(open, (page) => this.refused.has(page.url), (page) => this.count(page.host) > 0 && inDoubt(page.folder));
    if (!best.length) return -1;
    const [{ i: first, host, folder }] = best;
    if (!inDoubt(host) && !inDoubt(folder)) return first;
    const alike = best.filter((page) => (inDoubt(host) ? page.host === host : page.folder === folder));
    return least(alike, (page) => worst(page.folder), (page) => nearness(page.url))[0].i;
  }

  /** Notes the addresses that are new to the list: where they stand, and what they said before. They are at its end. */
  private place(queue: ReadonlyArray<{ url: string }>): void {
    let known = queue.length;
    while (known > 0 && !this.places.has(queue[known - 1].url)) known--;
    for (const { url } of queue.slice(known)) {
      const lastWord = lastWordOf(url);
      this.places.set(url, this.places.size);
      if (lastWord) this.refused.add(url);
      else if (lastWord === null || this.readBefore(url)) this.answered.add(url);
    }
  }

  /** For each part, the page to ask for once more: of those that answered in the last minute, the oldest that can speak for it. */
  private witnesses(): Map<string, string> {
    const witnesses = new Map<string, string>();
    const spoken = [...this.askedAgain.values()];
    for (const page of answeredLately()) {
      if (this.askedAgain.has(page)) continue;
      for (const part of this.about(page)) {
        if (!witnesses.has(part) && spoken.filter((other) => other === part).length < ASKED_AGAIN) witnesses.set(part, page);
      }
    }
    return witnesses;
  }

  /**
   * The page to ask for once more when `next` has none, may ask for more and
   * nothing is under way: one more refusal would close this part of the site, and
   * a page that has answered can say whether it is more than the pages. Null
   * when all is said.
   */
  witness(queue: ReadonlyArray<{ url: string }>): string | null {
    const witnesses = this.witnesses();
    const part = queue.flatMap(({ url }) => (this.closed(url) ? [] : this.about(url))).find((part) => this.count(part) === CLOSED - 1 && witnesses.has(part));
    if (!part) return null;
    this.askedAgain.set(witnesses.get(part)!, part);
    return witnesses.get(part)!;
  }

  /**
   * What an address came back with. Returns the refusal it counts as, if it
   * does: no answer at all is one from a host in doubt.
   */
  told(url: string, status: number, refusal: Refusal | null): Refusal | null {
    const from = this.partsOf(url);
    if (!refusal && status === 0 && this.count(from.host) >= IN_DOUBT) refusal = { at: url, kind: "dropped" };
    if (refusal) {
      const by = this.partsOf(refusal.at);
      this.refused.add(url);
      this.add(1, ...this.about(refusal.at));
      // A redirect led there, and the rest of this folder may well lead there
      // too. To another host, and this one has answered.
      if (from.folder !== by.folder) this.add(1, from.folder);
      if (from.host !== by.host) this.add(-1, from.host);
      this.remember(by.host);
    } else if (isSiteAnswer(status)) {
      this.add(-1, from.host, from.folder);
    } else return null;
    this.remember(from.host);
    rememberWord(url, refusal);
    return refusal;
  }

  private remember(host: string): void {
    if (this.counts.has(host)) rememberDoubt(host, Math.min(this.count(host), IN_DOUBT));
  }
}
