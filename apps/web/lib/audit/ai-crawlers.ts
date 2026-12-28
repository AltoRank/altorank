/**
 * The AI crawlers checked by name, and what blocking each one does.
 *
 * Until 2026-12-28 one pass or fail covered all of them, so a site that
 * blocked only GPTBot was told that AI assistants could not read it. OpenAI
 * uses GPTBot for training and says it has no bearing on ChatGPT search, which
 * follows OAI-SearchBot. A site may well want one and not the other.
 *
 * Which list a crawler is on comes from its operator's own page, read on
 * 2026-12-28:
 *   OpenAI        developers.openai.com/api/docs/bots
 *   Anthropic     support.claude.com/en/articles/8896518
 *   Perplexity    docs.perplexity.ai/docs/resources/perplexity-crawlers
 *   Google        developers.google.com/crawling/docs/google-extended
 *   Apple         support.apple.com/en-us/119829
 *   Common Crawl  commoncrawl.org/ccbot
 *
 * No imports: the signup screens are client code and read this too.
 * `tools/agent-readiness/agent_readiness.py` mirrors both lists and
 * `crawlerVerdict`; change them together.
 */

/**
 * Blocking one of these takes the site out of that assistant's answers or
 * lowers it in them, in the operator's words. These decide the check. The
 * value is what the block costs, as it reads after the name.
 *
 * Google-Extended is one switch for two things, so the text names both. It
 * has no say over AI Overviews or AI Mode: those follow Googlebot and a
 * setting in Search Console.
 */
export const AI_SEARCH_CRAWLERS: Readonly<Record<string, string>> = {
  "OAI-SearchBot": "ChatGPT search",
  "Claude-SearchBot": "Claude",
  "Claude-User": "Claude",
  PerplexityBot: "Perplexity",
  "Google-Extended": "the Gemini app, and Google's AI training",
};

/**
 * Blocking these is the owner's choice and never fails the check. The first
 * four are about training: GPTBot, ClaudeBot and CCBot collect pages, and
 * Applebot-Extended only says whether Apple may train on what Applebot already
 * read. ChatGPT-User opens a page because someone in ChatGPT asked about it;
 * OpenAI says robots.txt may not apply to it and that it does not decide what
 * search shows.
 */
export const OTHER_AI_CRAWLERS = ["GPTBot", "ClaudeBot", "CCBot", "Applebot-Extended", "ChatGPT-User"] as const;

/** Every name the check looks up in robots.txt. */
export const AI_CRAWLERS: readonly string[] = [...Object.keys(AI_SEARCH_CRAWLERS), ...OTHER_AI_CRAWLERS];

/** "OAI-SearchBot (ChatGPT search), PerplexityBot (Perplexity)" */
export function nameSearchCrawlers(bots: readonly string[] = Object.keys(AI_SEARCH_CRAWLERS)): string {
  return bots.map((bot) => `${bot} (${AI_SEARCH_CRAWLERS[bot]})`).join(", ");
}

/** What a robots.txt that blocks these crawlers means for the check, with its evidence line. */
export function crawlerVerdict(blocked: readonly string[]): { passed: boolean; detail: string } {
  const search = blocked.filter((bot) => bot in AI_SEARCH_CRAWLERS);
  const other = blocked.filter((bot) => !(bot in AI_SEARCH_CRAWLERS)).join(", ");
  if (search.length) {
    const also = other ? `. Also blocked, but not used for AI search: ${other}` : "";
    return { passed: false, detail: `blocked: ${nameSearchCrawlers(search)}${also}` };
  }
  return {
    passed: true,
    detail: other ? `AI search crawlers allowed. Blocked, but not used for AI search: ${other}` : "all major AI crawlers allowed",
  };
}
