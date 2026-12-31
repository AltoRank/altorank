// ---------------------------------------------------------------------------
// Article body enrichment: the steps between "drafted" and "ready to review"
// ---------------------------------------------------------------------------
//
// The model writes prose. Everything a finished article has beyond prose - a
// table of contents, images between sections, a video where it teaches, a
// chart for the numbers it quotes, a closing pointer to the site, structured
// data for its FAQ - is added here, after the fact, by functions that take
// HTML and return HTML. Deterministic, testable with fixtures, and outside
// the prompt: an instruction the model follows most of the time is not a rule.
//
// Fixed order, because later steps read what earlier ones wrote: ids before
// the TOC that links to them, images before the video so a section gets one
// or the other, the CTA after everything so it is last, the FAQ schema over
// the final text so it describes what will actually publish.
//
// Every step is wrapped: a throw, an empty result or a result half the length
// of its input keeps the previous HTML and records a warning. The body is the
// product; no decoration is allowed to lose it.
//
// Every step with a switch in `workspace_output_settings` reads it here and
// does nothing when it is off; the prompt in lib/ai/prompts.ts is told the
// same so the model does not write what this would then have to remove.
//
// Every fixed string a step writes comes from the locale contract
// (lib/i18n/locale). In a language the contract does not describe, the steps
// that would have to write one - the table of contents, the charts - do
// nothing, the call to action is the business's name and its links with no
// sentence, the section images carry no style label, and the report says
// which, once, in `warnings` and `language`.

import type { SupabaseClient } from "@supabase/supabase-js";
import type { YouTubeVideo } from "@/lib/youtube/search";
import {
  DEFAULT_OUTPUT_SETTINGS,
  outputFromRow,
  type OutputSettings,
  type OutputSettingsRow,
} from "@/lib/onboarding/output-settings";
import { applyFormat, type FormatFindings } from "./format";
import { addTableOfContents } from "./toc";
import { addSectionImages, storageImageProducer, DEFAULT_MAX_IMAGES, type ImageProducer } from "./images";
import { addHowToVideo } from "./video";
import { addInfographics } from "./infographic";
import { addCallToAction } from "./cta";
import { buildFaqSchema, type FaqSchema } from "./faq";
import { applyTrustBlock, type ArticleTrust } from "@/lib/content/trust";
import type { ImageStyle } from "@/lib/onboarding/output-settings";
import { resolveLocale, SUPPORTED_LANGUAGE_LIST } from "@/lib/i18n/locale";
import { timed } from "@/lib/onboarding/timings";

export type { FormatFindings, FaqSchema, ImageStyle };

/**
 * The switches this pipeline reads, a subset of `workspace_output_settings`.
 * The table arrives with the onboarding wizard (049) and these columns with
 * 064; an install without either gets the defaults, which are also the
 * table's own. Parsed by the one parser every reader of the table uses.
 */
export type EnrichmentSettings = Pick<
  OutputSettings,
  "tableOfContents" | "callToAction" | "infographics" | "video" | "faqSchema" | "imageStyle" | "brandColor" | "youtubeChannel"
>;

export const DEFAULT_SETTINGS: EnrichmentSettings = pickEnrichment(DEFAULT_OUTPUT_SETTINGS);

function pickEnrichment(o: OutputSettings): EnrichmentSettings {
  return {
    tableOfContents: o.tableOfContents,
    callToAction: o.callToAction,
    infographics: o.infographics,
    video: o.video,
    faqSchema: o.faqSchema,
    imageStyle: o.imageStyle,
    brandColor: o.brandColor,
    youtubeChannel: o.youtubeChannel,
  };
}

export interface EnrichmentReport {
  toc: boolean;
  /** Images this run generated and inserted. Not the article's total. */
  images: number;
  video: boolean;
  infographics: number;
  cta: boolean;
  /** The reviewer line and the disclaimer a sensitive article carries, when written in. */
  trust?: { reviewer: boolean; disclaimer: boolean };
  /** Question/answer pairs in the FAQ schema; 0 when there is none. */
  faq: number;
  warnings: string[];
  format: FormatFindings | null;
  /** The style preset the images were generated in, when any were. */
  imageStyle: ImageStyle | null;
  /** The language the steps wrote in, and whether the locale contract describes it. */
  language: { code: string; name: string; supported: boolean };
}

export interface EnrichContext {
  workspaceId: string;
  keyword: string;
  title: string;
  /** Needed to store images; without it the image step is skipped. */
  articleId?: string | null;
  /** The generation job, so image spend groups with the run. */
  runId?: string | null;
  domain?: string | null;
  language?: string | null;
  /** Loaded from `workspace_output_settings` when omitted and a client is given. */
  settings?: Partial<EnrichmentSettings> | null;
  /** Free-text `workspaces.brand_style`; the image prompt still reads its `style` and `colors` hints. */
  brandStyle?: Record<string, unknown> | null;
  /** `business_profile.name`; looked up when omitted and a client is given. */
  businessName?: string | null;
  /** Where the call to action sends a ready reader: the site facts' verified conversion URL. */
  conversion?: string | null;
  /** What that page calls itself, for the call to action in a language with no labels. */
  conversionName?: string | null;
  /** The business's own page for this article's topic, for the call to action. */
  service?: { name: string; url: string } | null;
  /** The trust decision (lib/content/trust.ts): a reviewer line and a disclaimer for a sensitive topic. */
  trust?: ArticleTrust | null;
  /** No video whose title names an illness (lib/content/health-claims.ts). */
  noIllnessInVideo?: boolean;
  /** Storage, settings and spend. Omit in tests: every network step then skips. */
  supabase?: SupabaseClient | null;
  /**
   * The research object the caller is about to persist. The report is attached
   * to it as `enrichment`, because `articles.seo_checks` is a typed array the
   * score ring renders item by item and `research` is the jsonb column the
   * caller saves whole. Attaching here keeps the call site to one line.
   */
  research?: Record<string, unknown> | null;
  /**
   * When the section images must be done (lib/onboarding/time-limits.ts
   * DRAFT_IMAGES_MS, and what the draft has left): past it the article goes
   * on with the images already made, and every later step still runs.
   */
  imageSignal?: AbortSignal | null;
  /** Test seams. Production leaves them unset. */
  imageProducer?: ImageProducer | null;
  maxImages?: number;
  videoSearch?: (query: string) => Promise<YouTubeVideo[]>;
  fetchTitle?: (url: string) => Promise<string | null>;
}

export interface EnrichResult {
  html: string;
  report: EnrichmentReport;
}

/**
 * `workspace_output_settings` for one site, or the defaults when the row or
 * the table is missing. A missing table is a PostgREST error, not a throw, so
 * `data` is null either way and the fallback is the same. `select("*")` so a
 * row from before 064 still parses; the parser defaults the columns it lacks.
 */
export async function loadEnrichmentSettings(
  supabase: SupabaseClient,
  workspaceId: string,
): Promise<EnrichmentSettings> {
  try {
    const { data } = await supabase
      .from("workspace_output_settings")
      .select("*")
      .eq("workspace_id", workspaceId)
      .maybeSingle();
    if (!data) return DEFAULT_SETTINGS;
    return pickEnrichment(outputFromRow(data as OutputSettingsRow));
  } catch {
    return DEFAULT_SETTINGS;
  }
}

/** `business_profile.name`, on installs that have migration 048; null otherwise. */
async function loadBusinessName(supabase: SupabaseClient, workspaceId: string): Promise<string | null> {
  try {
    const { data } = await supabase
      .from("workspaces")
      .select("business_profile")
      .eq("id", workspaceId)
      .maybeSingle();
    const name = (data?.business_profile as { name?: unknown } | null)?.name;
    return typeof name === "string" && name.trim() ? name.trim() : null;
  } catch {
    return null;
  }
}

export async function enrichArticle(html: string, ctx: EnrichContext): Promise<EnrichResult> {
  const warnings: string[] = [];
  let current = html;

  /**
   * Run one step over the current HTML and keep its result only when the
   * result is plausibly still the article. Mirrors `enhance` in generate.ts,
   * which learned the hard way that a step returning "" wipes everything
   * downstream.
   */
  async function step<T>(
    label: string,
    run: (input: string) => Promise<{ html: string } & T> | ({ html: string } & T),
    empty: T,
  ): Promise<T> {
    try {
      const result = await run(current);
      if (!result.html || result.html.trim().length < current.trim().length / 2) {
        warnings.push(`${label}: returned ${result.html ? "a suspiciously short result" : "nothing"}; kept the previous HTML`);
        return empty;
      }
      current = result.html;
      return result;
    } catch (err) {
      warnings.push(`${label}: ${err instanceof Error ? err.message : String(err)}`);
      return empty;
    }
  }

  const supabase = ctx.supabase ?? null;
  const settings: EnrichmentSettings = {
    ...DEFAULT_SETTINGS,
    ...(ctx.settings ?? (supabase ? await loadEnrichmentSettings(supabase, ctx.workspaceId) : {})),
  };
  const businessName =
    ctx.businessName !== undefined
      ? ctx.businessName
      : supabase
        ? await loadBusinessName(supabase, ctx.workspaceId)
        : null;

  // 1. Format: ids, rel, alt, bolded claims, titled links. Everything after
  //    this relies on the ids.
  const format = await step(
    "format",
    (h) => applyFormat(h, { siteDomain: ctx.domain, fetchTitle: ctx.fetchTitle, language: ctx.language }),
    { findings: null as FormatFindings | null },
  );

  // 2. Table of contents.
  const toc = await step(
    "table of contents",
    (h) => addTableOfContents(h, { enabled: settings.tableOfContents, language: ctx.language }),
    { added: false },
  );

  // 3. Images, in the site's preset. The producer is the paid part; without a
  //    key, a client or an article id there is nothing to call and nowhere to
  //    store, so skip.
  let imageStyle: ImageStyle | null = null;
  let images: { added: number } = { added: 0 };
  const producer =
    ctx.imageProducer !== undefined
      ? ctx.imageProducer
      : supabase && ctx.articleId
        ? storageImageProducer({
            supabase,
            workspaceId: ctx.workspaceId,
            articleId: ctx.articleId,
            keyword: ctx.keyword,
            brandStyle: ctx.brandStyle,
            brandColor: settings.brandColor,
            runId: ctx.runId,
          })
        : null;
  if (producer) {
    imageStyle = settings.imageStyle;
    const result = await step(
      "images",
      (h) =>
        timed("images", () => addSectionImages(h, {
          produce: producer,
          max: ctx.maxImages ?? DEFAULT_MAX_IMAGES,
          style: settings.imageStyle,
          language: ctx.language,
          signal: ctx.imageSignal ?? null,
        })),
      { added: 0, warnings: [] as string[] },
    );
    images = result;
    warnings.push(...result.warnings);
  }

  // 4. Video, for a how-to section; from the site's own channel when one is set.
  const video = await step(
    "video",
    (h) =>
      addHowToVideo(h, {
        enabled: settings.video,
        search: ctx.videoSearch,
        channel: settings.youtubeChannel,
        language: ctx.language,
        noIllness: ctx.noIllnessInVideo,
      }),
    { added: false },
  );

  // 5. Infographics, for numbers already in the text.
  const infographics = await step(
    "infographic",
    (h) => addInfographics(h, { enabled: settings.infographics, language: ctx.language, brandColor: settings.brandColor }),
    { added: 0 },
  );

  // 6. Call to action, last in the body.
  const cta = await step(
    "call to action",
    (h) =>
      addCallToAction(h, {
        enabled: settings.callToAction,
        domain: ctx.domain,
        businessName,
        language: ctx.language,
        conversion: ctx.conversion,
        conversionName: ctx.conversionName,
        service: ctx.service,
      }),
    { added: false },
  );

  // 6b. Trust: the reviewer line at the top and the disclaimer before the
  //     call to action, on a health, legal, financial or safety article.
  const trust = await step(
    "trust",
    (h) => applyTrustBlock(h, ctx.trust, ctx.language),
    { reviewer: false, disclaimer: false },
  );

  // 7. FAQ schema, read from the final text. Off leaves the FAQ prose alone
  //    and hands the publisher nothing to inject.
  //
  //    Only the count is reported. The schema itself is the article's FAQ
  //    with its answers copied word for word from the text, and the report
  //    is saved on `research`, which a client token may read before the
  //    trial (the text itself may not: migration 097). It used to be stored
  //    here "for the publishing adapter", which builds it again from the
  //    text it sends and never read this one (lib/publishing/schema.ts).
  let faq: { schema: FaqSchema | null; count: number } = { schema: null, count: 0 };
  try {
    if (settings.faqSchema) faq = buildFaqSchema(current);
  } catch (err) {
    warnings.push(`faq: ${err instanceof Error ? err.message : String(err)}`);
  }

  const locale = resolveLocale(ctx.language);
  if (!locale.supported) {
    const omitted = [settings.tableOfContents && "table of contents", settings.infographics && "charts"].filter(Boolean);
    const said = [
      omitted.length ? `${omitted.join(", ")} not added` : null,
      cta.added ? "the closing section is the business's name and links with no sentence" : null,
      "section images carry no style label",
    ].filter(Boolean);
    warnings.push(`${locale.name}: ${said.join("; ")}. Their wording exists for ${SUPPORTED_LANGUAGE_LIST} only.`);
  }

  const report: EnrichmentReport = {
    toc: toc.added,
    images: images.added,
    video: video.added,
    infographics: infographics.added,
    cta: cta.added,
    trust: { reviewer: trust.reviewer, disclaimer: trust.disclaimer },
    faq: faq.count,
    warnings,
    format: format.findings,
    imageStyle,
    language: { code: locale.code, name: locale.name, supported: locale.supported },
  };

  if (ctx.research && typeof ctx.research === "object") {
    ctx.research.enrichment = report;
  }

  return { html: current, report };
}
