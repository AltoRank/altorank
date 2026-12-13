import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactElement, ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";

/**
 * /signup/verify when the email's link was opened on another device
 * (2026-12-11). The code is used up by the link, so the tab that asked for it
 * said "That code did not work", and "send a new code" failed every time: a
 * confirmed address is refused a signup code. The page now says the address
 * is confirmed and offers a sign-in code.
 */

const mocks = vi.hoisted(() => ({
  redirect: vi.fn((url: string) => {
    throw new Error(`NEXT_REDIRECT ${url}`);
  }),
  verifyOtp: vi.fn(),
  confirmed: vi.fn(async (_id?: string | null) => false),
  sendSignupConfirmation: vi.fn(),
  emailSignInCode: vi.fn(async (..._a: unknown[]) => undefined),
  sendWelcome: vi.fn(async (..._a: unknown[]) => undefined),
  jar: new Map<string, string>(),
}));
vi.mock("next/navigation", () => ({ redirect: mocks.redirect }));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (mocks.jar.has(name) ? { value: mocks.jar.get(name) } : undefined),
    set: (name: string, value: string) => void mocks.jar.set(name, value),
    delete: ({ name }: { name: string }) => void mocks.jar.delete(name),
  }),
}));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth: { verifyOtp: mocks.verifyOtp } }) }));
vi.mock("@/lib/auth/confirmed-elsewhere", () => ({ confirmedElsewhere: mocks.confirmed }));
vi.mock("@/lib/email/auth-emails", () => ({ sendSignupConfirmation: mocks.sendSignupConfirmation }));
vi.mock("@/lib/auth/code-signin", () => ({ emailSignInCode: mocks.emailSignInCode }));
vi.mock("@/lib/auth/welcome", () => ({ sendWelcome: mocks.sendWelcome }));

import VerifySignupPage from "../page";
import { AddressTakenError } from "@/lib/auth/address-taken";
import { PENDING_SIGNUP_COOKIE, PENDING_SIGNUP_USER_COOKIE } from "@/lib/auth/pending-signup";

type Action = (formData: FormData) => Promise<void>;

/** Every `<form action>` on the page, in order. */
function actions(node: ReactNode, found: Action[] = []): Action[] {
  if (Array.isArray(node)) {
    for (const child of node) actions(child, found);
    return found;
  }
  if (!node || typeof node !== "object" || !("props" in node)) return found;
  const element = node as ReactElement<{ action?: unknown; children?: ReactNode }>;
  if (element.type === "form" && typeof element.props.action === "function") found.push(element.props.action as Action);
  return actions(element.props.children, found);
}

const page = async (params: Record<string, string> = {}) => {
  const tree = await VerifySignupPage({ searchParams: Promise.resolve(params) });
  return { tree, html: renderToStaticMarkup(tree as ReactElement), actions: actions(tree) };
};

async function redirectOf(run: Promise<unknown>): Promise<string> {
  try {
    await run;
  } catch (e) {
    const m = (e as Error).message.match(/^NEXT_REDIRECT (.*)$/);
    if (m) return m[1];
    throw e;
  }
  throw new Error("did not redirect");
}

const code = (value: string) => {
  const data = new FormData();
  data.set("code", value);
  return data;
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.jar.clear();
  mocks.jar.set(PENDING_SIGNUP_COOKIE, "owner@acme.com");
  mocks.jar.set(PENDING_SIGNUP_USER_COOKIE, "user-1");
  mocks.confirmed.mockResolvedValue(false);
  mocks.verifyOtp.mockResolvedValue({ data: { user: null }, error: { message: "Token has expired or is invalid" } });
});

describe("the code page", () => {
  it("takes the code, and forgets the pending signup once it worked", async () => {
    mocks.verifyOtp.mockResolvedValue({ data: { user: { id: "user-1" } }, error: null });
    const { html, actions: [verify] } = await page();
    expect(html).toContain("We sent a code to");
    expect(await redirectOf(verify(code("123456")))).toBe("/onboarding");
    expect(mocks.sendWelcome).toHaveBeenCalledWith("user-1");
    expect(mocks.jar.size).toBe(0);
  });

  it("says a wrong code is wrong while the address is still unconfirmed", async () => {
    const { actions: [verify] } = await page();
    expect(await redirectOf(verify(code("000000")))).toMatch(/^\/signup\/verify\?error=That%20code%20did%20not%20work/);
    expect(mocks.confirmed).toHaveBeenCalledWith("user-1");
  });
});

describe("an address confirmed on another device", () => {
  it("is told so when the used-up code fails, instead of 'that code did not work'", async () => {
    const { actions: [verify] } = await page();
    mocks.confirmed.mockResolvedValue(true);
    expect(await redirectOf(verify(code("123456")))).toBe("/signup/verify?confirmed=1");
  });

  it("is told so when a new code is refused, instead of 'wait a minute' every time", async () => {
    const { actions: [, resend] } = await page();
    mocks.sendSignupConfirmation.mockRejectedValue(new AddressTakenError("A user with this email address has already been registered"));
    expect(await redirectOf(resend(new FormData()))).toBe("/signup/verify?confirmed=1");
    // Any other failure is still the old sentence.
    mocks.sendSignupConfirmation.mockRejectedValue(new Error("smtp down"));
    expect(await redirectOf(resend(new FormData()))).toMatch(/A%20new%20code%20could%20not%20be%20sent/);
  });

  it("shows it on a plain reload, with one button that emails a sign-in code and no code box", async () => {
    mocks.confirmed.mockResolvedValue(true);
    for (const params of [{}, { confirmed: "1" }] as Record<string, string>[]) {
      const { html, actions: found } = await page(params);
      expect(html).toContain("Your email is confirmed");
      expect(html).toContain("owner@acme.com");
      expect(html).toContain("Email me a sign-in code");
      expect(html).not.toContain("send a new code");
      expect(found).toHaveLength(1);
    }
  });

  it("emails the sign-in code to the address signup kept, and goes to the page that takes it", async () => {
    const { actions: [signInHere] } = await page({ confirmed: "1" });
    expect(await redirectOf(signInHere(new FormData()))).toBe("/signin/code?step=code&next=%2Fonboarding");
    expect(mocks.emailSignInCode).toHaveBeenCalledWith("owner@acme.com", "/onboarding");
    expect(mocks.jar.size).toBe(0);
  });

  it("sends the person to sign in when the code cannot be sent, the pending signup kept", async () => {
    const { actions: [signInHere] } = await page({ confirmed: "1" });
    mocks.emailSignInCode.mockRejectedValue(new Error("smtp down"));
    expect(await redirectOf(signInHere(new FormData()))).toMatch(/^\/signin\?error=/);
    expect(mocks.jar.get(PENDING_SIGNUP_COOKIE)).toBe("owner@acme.com");
  });
});
