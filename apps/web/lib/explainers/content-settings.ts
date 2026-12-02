import type { Explainer } from "./types";

/**
 * Read from: components/settings/output-fields.tsx (the hints this replaces,
 * each a prompt line in lib/ai/prompts.ts or a step in lib/content/enrich),
 * lib/publishing/schema.ts and lib/publishing/core.ts (SCRIPT_CAPABLE: which
 * destinations get FAQ JSON-LD), components/dashboard/refresh-settings-form.tsx
 * (MAX_REFRESH_DAYS) and the refresh cron, lib/keyword-research/instructions.ts
 * (who reads the research brief).
 *
 * The long half of the Settings > Content hints: each field keeps one
 * sentence inline and the rest is here.
 */
export const contentSettingsExplainer: Explainer = {
  id: "content-settings",
  title: "Content settings",
  intro: "What each switch changes in a draft, and when the scheduled rewrites run.",
  mountsAt: "app/(dashboard)/settings/content/page.tsx, PageHead actions.",
  sections: [
    {
      title: "Infographics and FAQ schema",
      lead: "Both are built from what the article already says; neither adds a claim of its own.",
      bullets: [
        "Infographics: when the text states three or more comparable numbers, or a before-and-after pair, a bar chart of exactly those numbers is added beside them. Nothing is charted that the text does not say.",
        "FAQ schema: if the article has a FAQ section, its questions and answers ship with it as FAQPage structured data, rebuilt from the final text at publish time.",
        "WordPress, Ghost, Shopify, WooCommerce, HubSpot and git get the FAQ data as a JSON-LD tag; a webhook gets it as a field.",
        "Notion, Wix, Webflow and Framer rebuild the body into their own blocks, so they get none. The visible text is the same either way.",
      ],
    },
    {
      title: "Images and brand colour",
      lead: "Image presets are descriptions, not samples: each one is a line in the image prompt.",
      bullets: [
        "Body images are two or three generated images between sections, in the chosen style.",
        "The featured image is the cover above the article and the social preview.",
        "The brand colour is the bar colour in infographics and is named as the accent in every image prompt, including the title cover's background.",
        "It is not applied to the article text.",
      ],
    },
    {
      title: "Scheduled rewrites",
      lead: "One improvement per scheduled day, at most two days a week, each using one slot of the site's article pace.",
      bullets: [
        "The rewrite is produced on the morning of the scheduled day (about 07:30 UTC), or the next morning when that run is full.",
        "It lands in review like any draft; nothing reaches the site until someone pushes it.",
        "Switching it on needs a plan; switching it off never does.",
      ],
    },
  ],
  cannotYet: [
    "Send FAQ structured data to Notion, Wix, Webflow or Framer: those destinations rebuild the body into their own blocks.",
    "Steer the research that runs on its own (at setup and when the queue runs low) with the research brief: only Research keywords and Playbooks read it.",
  ],
};
