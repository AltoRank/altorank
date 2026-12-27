import { describe, it, expect } from "vitest";
import { recommendedActions } from "../recommended-actions";

const healthy = {
  cmsConnected: true,
  gscConnected: true,
  pendingReviews: 0,
  scheduledCount: 12,
  keywordCount: 40,
  setupUnfinished: false,
};

describe("recommendedActions", () => {
  it("recommends nothing when there is nothing to do", () => {
    expect(recommendedActions(healthy)).toEqual([]);
  });
  it("names every gap, drafts first, each with a consequence", () => {
    const out = recommendedActions({ ...healthy, cmsConnected: false, gscConnected: false, pendingReviews: 3, scheduledCount: 0 });
    expect(out.map((a) => a.id)).toEqual(["review-drafts", "connect-cms", "plan-month", "connect-gsc"]);
    expect(out[0].title).toBe("3 drafts are waiting for your yes");
    for (const a of out) expect(a.consequence.length).toBeGreaterThan(20);
    // Every card has exactly one way to act on it.
    for (const a of out) expect(Boolean(a.href) !== Boolean(a.run)).toBe(true);
  });
  it("singularises one draft", () => {
    expect(recommendedActions({ ...healthy, pendingReviews: 1 })[0].title).toBe("1 draft is waiting for your yes");
  });
  it("opens the one waiting draft, and filters the list to several", () => {
    expect(recommendedActions({ ...healthy, pendingReviews: 1, reviewDraftId: "d1" })[0].href).toBe("/content/d1");
    expect(recommendedActions({ ...healthy, pendingReviews: 3, reviewDraftId: "d1" })[0].href).toBe("/articles?status=review");
    expect(recommendedActions({ ...healthy, pendingReviews: 1 })[0].href).toBe("/articles?status=review");
  });
  it("says a used-up plan is used up, not empty, when its drafts are written", () => {
    const [card] = recommendedActions({ ...healthy, scheduledCount: 0, draftsWritten: 8 });
    expect(card).toMatchObject({ id: "plan-month", title: "No more articles queued", run: "plan" });
    expect(card.consequence).toContain("8 drafts are with you");
    expect(card.consequence).not.toMatch(/empty plan/i);
    expect(recommendedActions({ ...healthy, scheduledCount: 0 })[0].title).toBe("Nothing is scheduled");
  });
  it("says a trial's week is being planned, with no Plan button, while the checkout's follow-up runs", () => {
    const [card] = recommendedActions({ ...healthy, scheduledCount: 0, draftsWritten: 1, trialPlanning: true });
    expect(card).toMatchObject({ id: "trial-planning", title: "Your trial's articles are being planned", href: "/content" });
    expect(card.run).toBeUndefined();
    // Once entries exist the card goes, whatever the flag says.
    expect(recommendedActions({ ...healthy, trialPlanning: true })).toEqual([]);
  });
  it("names what is ready to write in the free preview, instead of an empty queue", () => {
    const ready = { count: 5, names: ["acme one", "acme two", "acme three"] };
    const [card] = recommendedActions({ ...healthy, scheduledCount: 0, draftsWritten: 1, ready });
    expect(card).toMatchObject({ id: "ready-topics", title: "5 topics are ready to write", run: "trial" });
    expect(card.consequence).toBe("First: “acme one”, “acme two” and “acme three”. A 7-day trial starts writing them for you to review.");
    const [one] = recommendedActions({ ...healthy, scheduledCount: 0, ready: { count: 1, names: ["acme one"] } });
    expect(one).toMatchObject({ title: "1 topic is ready to write", consequence: "Next: “acme one”. A 7-day trial starts writing it for you to review." });
    // Nothing to name: the card it always was.
    expect(recommendedActions({ ...healthy, scheduledCount: 0, draftsWritten: 1, ready: { count: 0, names: [] } })[0].title).toBe("No more articles queued");
  });
  it("offers to plan only when the calendar is empty", () => {
    expect(recommendedActions({ ...healthy, scheduledCount: 0 }).map((a) => a.id)).toEqual(["plan-month"]);
    expect(recommendedActions({ ...healthy, scheduledCount: 1 })).toEqual([]);
  });
  it("sends a workspace with no keywords to research, not to a Plan button that cannot work", () => {
    // Planning reads keywords that already exist. Offering "Plan" here ran the
    // action, scheduled nothing, and reported "no keyword qualifies" after the
    // click - a promise the state could not keep.
    const out = recommendedActions({ ...healthy, scheduledCount: 0, keywordCount: 0 });
    expect(out.map((a) => a.id)).toEqual(["research-keywords"]);
    expect(out[0].href).toBe("/keywords");
    expect(out[0].run).toBeUndefined();
    expect(out[0].consequence).toMatch(/nothing to place/);
  });
  it("offers the way back into an unfinished wizard, before anything else", () => {
    // Nothing else in the app links to /onboarding, and the layout stops
    // redirecting there as soon as step 1 has written a business profile. On a
    // half-set-up site this card is the only route back to the screen that
    // writes the plan and the first draft, so it goes first.
    const out = recommendedActions({ ...healthy, setupUnfinished: true, scheduledCount: 0, keywordCount: 0 });
    expect(out.map((a) => a.id)).toEqual(["finish-setup", "research-keywords"]);
    expect(out[0].href).toBe("/onboarding");
  });
  it("says nothing about setup once the wizard is finished or skipped", () => {
    expect(recommendedActions(healthy).map((a) => a.id)).not.toContain("finish-setup");
  });
  it("puts the unfinished wizard first, and names the draft that was written meanwhile", () => {
    const bare = recommendedActions({ ...healthy, setupUnfinished: true });
    expect(bare.map((a) => a.id)).toEqual(["finish-setup"]);
    expect(bare[0].href).toBe("/onboarding");
    expect(bare[0].aside).toBeUndefined();
    expect(bare[0].consequence).toContain("nothing in review");

    // The crons do not wait for the wizard: the site was read and a draft
    // written into review while nobody was looking, and the card is the only
    // thing on the dashboard that says so to the person who can approve it.
    const withDraft = recommendedActions({ ...healthy, setupUnfinished: true, pendingReviews: 1, reviewDraftId: "art-1" });
    expect(withDraft.map((a) => a.id)).toEqual(["finish-setup", "review-drafts"]);
    expect(withDraft[0].consequence).toContain("your first article is waiting for review");
    expect(withDraft[0].aside).toEqual({ label: "Review the draft", href: "/content/art-1" });
    expect(withDraft[0].href).toBe("/onboarding");
  });
});
