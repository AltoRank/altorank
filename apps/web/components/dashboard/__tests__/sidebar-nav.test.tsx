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
  it("keeps daily actions and settings directly accessible", () => {
    expect(navLinks("/dashboard")).toEqual(["/dashboard", "/articles", "/connect", "/settings"]);
  });

  it.each([
    ["/voice", ["/voice", "/linking", "/workspaces"]],
    ["/keywords", ["/content", "/keywords"]],
    ["/reports", ["/reports", "/improvements", "/audits", "/readiness", "/geo", "/backlinks"]],
  ] as const)("opens the section containing %s", (path, links) => {
    expect(navLinks(path)).toEqual(expect.arrayContaining([...links]));
  });

  it("keeps the editor in Articles and its review badge visible", () => {
    pathname = "/content/draft-id";
    const html = renderToStaticMarkup(<Sidebar badges={{ articles: 3 }} hidden={["admin"]} />);
    expect(html).toMatch(/<a[^>]*aria-current="page"[^>]*href="\/articles"[^>]*>[\s\S]*?>3<\/span>/);
    expect(navLinks(pathname)).not.toContain("/content");
  });

  it("still leaves out what the layout hides", () => {
    expect(navLinks("/reports", ["admin", "backlinks"])).not.toContain("/backlinks");
    expect(navLinks("/reports", ["admin"])).toContain("/backlinks");
    expect(navLinks("/reports", [])).toContain("/admin");
    expect(navLinks("/reports")).not.toContain("/admin");
  });

  it("marks Settings as the page on screen for every settings tab", () => {
    pathname = "/settings/billing";
    const html = renderToStaticMarkup(<Sidebar hidden={["admin"]} />);
    expect(html).toMatch(/<a[^>]*href="\/settings"[^>]*aria-current="page"|<a[^>]*aria-current="page"[^>]*href="\/settings"/);
  });
});
