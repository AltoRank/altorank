import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

// renderToStaticMarkup, as the other dashboard panels are tested: no jsdom here.
let pathname = "/dashboard";
vi.mock("next/navigation", () => ({
  usePathname: () => pathname,
  useRouter: () => ({ refresh: () => {}, push: () => {} }),
}));
// The chrome around the nav reads contexts this test has no use for.
vi.mock("@/components/dashboard/account-menu", () => ({ AccountMenu: () => null }));
vi.mock("@/components/dashboard/workspace-switcher", () => ({ WorkspaceSwitcher: () => null }));
vi.mock("@/components/dashboard/theme-toggle", () => ({ ThemeToggle: () => null }));
vi.mock("@/components/onboarding/use-onboarding", () => ({ useOnboarding: () => ({}) }));

import { Sidebar } from "../sidebar";

/** The hrefs of the nav's own links, in the order they are drawn. */
function navLinks(at: string, hidden: string[] = ["admin"]): string[] {
  pathname = at;
  const html = renderToStaticMarkup(<Sidebar hidden={hidden} />);
  const nav = html.slice(html.indexOf("<nav"), html.indexOf("</nav>"));
  return [...nav.matchAll(/<a[^>]*href="([^"]+)"/g)].map((m) => m[1]);
}

describe("the sidebar a customer opens the app to", () => {
  it("shows the daily loop and Settings, and nothing else, until More is opened", () => {
    expect(navLinks("/dashboard")).toEqual(["/dashboard", "/content", "/articles", "/keywords", "/connect", "/settings"]);
  });

  it("opens More on its own when one of its pages is on screen", () => {
    const links = navLinks("/voice");
    for (const href of ["/improvements", "/voice", "/linking", "/audits", "/readiness", "/geo", "/reports", "/workspaces"]) {
      expect(links).toContain(href);
    }
  });

  it("still leaves out what the layout hides", () => {
    expect(navLinks("/voice", ["admin", "backlinks"])).not.toContain("/backlinks");
    expect(navLinks("/voice", ["admin"])).toContain("/backlinks");
  });

  it("marks Settings as the page on screen for every settings tab", () => {
    pathname = "/settings/billing";
    const html = renderToStaticMarkup(<Sidebar hidden={["admin"]} />);
    expect(html).toMatch(/<a[^>]*href="\/settings"[^>]*aria-current="page"|<a[^>]*aria-current="page"[^>]*href="\/settings"/);
  });
});
