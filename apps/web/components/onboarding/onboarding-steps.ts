export type StepId =
  | "add-workspace"
  | "add-keywords"
  | "generate-article"
  | "connect-cms"
  | "train-voice";

export type TooltipPosition = "right" | "bottom" | "left" | "top";

export interface OnboardingStep {
  id: StepId;
  title: string;
  description: string;
  actionLabel: string;
  completionMessage: string;
  /**
   * The message for an account the scheduled loop will not run for.
   *
   * `entitledToScheduledWork` is false for exactly one reason - no plan - and
   * `cron/serp` refuses such an account before it looks at a keyword, so
   * "Rank tracking starts on the next run" was a promise the only tier a new
   * signup is on never receives (P0-O5). The provider picks between the two
   * from the quota it already has.
   */
  completionMessageUnscheduled?: string;
  route: string;
  targetSelector: string;
  tooltipPosition: TooltipPosition;
}

export const ONBOARDING_STEPS: OnboardingStep[] = [
  {
    id: "add-workspace",
    title: "Add your first workspace",
    description:
      "One workspace per site, or per client if you run several. Each one carries its own keywords, drafts, CMS connection and brand voice, and nothing is shared between them.",
    actionLabel: 'Click "Add workspace" to create your first one.',
    completionMessage: "Workspace created. Keywords and content can go in it now.",
    route: "/workspaces",
    targetSelector: '[data-onboarding="add-workspace"]',
    tooltipPosition: "bottom",
  },
  {
    id: "add-keywords",
    title: "Add target keywords",
    // The button is "Add keyword" (components/dashboard/keyword-actions.tsx),
    // and a term typed there is stored with no volume or difficulty
    // (app/actions/keywords.ts): only researched keywords carry them.
    description:
      "Keywords found by research carry search volume and ranking difficulty; filter by intent and difficulty to find easy wins. SERP positions are added by the nightly rank tracker.",
    actionLabel: 'Click "Add keyword" to add a keyword to track.',
    completionMessage: "Keywords added. The nightly rank tracker picks them up on its next run.",
    completionMessageUnscheduled:
      "Keywords added. Nightly rank tracking runs for accounts on a plan, so positions stay “—” until then.",
    route: "/keywords",
    targetSelector: '[data-onboarding="add-keywords"]',
    tooltipPosition: "bottom",
  },
  {
    id: "generate-article",
    title: "Generate your first article",
    description:
      "Each draft is written to the target keyword in your brand voice, then scored twice: on-page SEO, and citation readiness, which is whether an AI answer can lift a passage from it. Claims without a source get flagged. Nothing publishes until it is approved, by you or by a publishing rule someone on your account turns on.",
    actionLabel: 'Click "New article" to generate your first piece of content.',
    completionMessage: "Generation started. The draft lands in review when it is done.",
    route: "/articles",
    targetSelector: '[data-onboarding="ask-ai"]',
    tooltipPosition: "left",
  },
  {
    id: "connect-cms",
    title: "Connect your CMS",
    description:
      "There are publishing adapters for ten CMSs, plus a git commit for sites built from a repository. None has been verified on a live site yet, so we set up the first connection with you: request your platform from its tile. Until then every draft copies out as Markdown or HTML.",
    actionLabel: "Request your CMS from the publishing platforms list, or name it in the Other platform box.",
    completionMessage: "CMS connected. Approved drafts publish through it; the first one is worth checking on your live site.",
    route: "/connect",
    targetSelector: '[data-onboarding="connect-cms"]',
    tooltipPosition: "bottom",
  },
  {
    id: "train-voice",
    title: "Train brand voice",
    description:
      "Paste a writing sample and we'll analyze tone, sentence structure, and style. All generated content will match this voice automatically.",
    actionLabel: 'Click "Train new voice" to create a brand voice profile.',
    completionMessage: "Brand voice trained. New drafts will match this tone.",
    route: "/voice",
    targetSelector: '[data-onboarding="train-voice"]',
    tooltipPosition: "bottom",
  },
];

/**
 * The completion message for one step, for this account.
 *
 * Pure, and exported, because the fact it turns on - whether the nightly
 * scheduled loop runs for the account at all - is the one the old copy got
 * wrong, and a rule that lives in a component body cannot be tested.
 */
export function stepCompletionMessage(step: OnboardingStep, scheduledWork: boolean): string {
  if (!scheduledWork && step.completionMessageUnscheduled) return step.completionMessageUnscheduled;
  return step.completionMessage;
}
