import type { Metadata } from "next";
import { notice, noticeQuery, readNotice } from "@/lib/auth/notice";
import Link from "next/link";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { sendSignupConfirmation } from "@/lib/email/auth-emails";
import { sendWelcome } from "@/lib/auth/welcome";
import { PENDING_SIGNUP_COOKIE, PENDING_SIGNUP_USER_COOKIE, normalizeCode } from "@/lib/auth/pending-signup";
import { confirmedElsewhere } from "@/lib/auth/confirmed-elsewhere";
import { isAddressTaken } from "@/lib/auth/address-taken";
import { emailSignInCode } from "@/lib/auth/code-signin";
import { CODE_NOT_SENT, signinPath } from "@/lib/auth/signin-path";
import { SubmitButton } from "@/components/auth/submit-button";
import { CodeInput } from "@/components/auth/code-input";

export const metadata: Metadata = { title: "Check your email" };

/**
 * The second half of signup: the code from the confirmation email, typed in
 * the tab the person never left. Verifying it signs them in and confirms the
 * address in one step, exactly as the email's link does (app/(auth)/callback),
 * and goes straight on to onboarding. The link still works on another device,
 * and when it was used there this page says so and offers a sign-in code
 * (lib/auth/confirmed-elsewhere.ts).
 */
const AFTER = "/onboarding";

function forgetPending(jar: Awaited<ReturnType<typeof cookies>>) {
  for (const name of [PENDING_SIGNUP_COOKIE, PENDING_SIGNUP_USER_COOKIE]) jar.delete({ name, path: "/signup" });
}

async function verify(formData: FormData) {
  "use server";
  const email = (await cookies()).get(PENDING_SIGNUP_COOKIE)?.value;
  if (!email) redirect("/signup?" + noticeQuery("That code page expired. Enter your email again for a new code."));
  const token = normalizeCode(formData.get("code"));
  if (!token) redirect("/signup/verify?" + noticeQuery("Enter the code from the email: six digits."));

  const supabase = await createClient();
  // `email` is the current name for a signup code; `signup` is the older one
  // some Supabase versions still expect. A wrong or expired code fails both.
  let { data, error } = await supabase.auth.verifyOtp({ email, token, type: "email" });
  if (error) ({ data, error } = await supabase.auth.verifyOtp({ email, token, type: "signup" }));
  if (error || !data.user) {
    // The link in the same email was opened somewhere else: the code is used
    // up and the account is fine.
    if (await confirmedElsewhere((await cookies()).get(PENDING_SIGNUP_USER_COOKIE)?.value)) redirect("/signup/verify?confirmed=1");
    redirect("/signup/verify?" + noticeQuery("That code did not work. It may have expired: check the newest email, or send a new code."));
  }
  await sendWelcome(data.user.id);
  forgetPending(await cookies());
  redirect(AFTER);
}

async function resend() {
  "use server";
  const email = (await cookies()).get(PENDING_SIGNUP_COOKIE)?.value;
  if (!email) redirect("/signup");
  try {
    await sendSignupConfirmation({ email, name: "", next: "/onboarding" });
  } catch (e) {
    // A confirmed address is refused a signup code, every time: waiting a
    // minute changes nothing.
    if (isAddressTaken(e)) redirect("/signup/verify?confirmed=1");
    redirect("/signup/verify?" + noticeQuery("A new code could not be sent. Wait a minute and try again."));
  }
  redirect("/signup/verify?sent=1");
}

/**
 * Sign in on this device, for an address confirmed on another. The address
 * comes from the cookie signup set, never from the form.
 */
async function signInHere() {
  "use server";
  const jar = await cookies();
  const email = jar.get(PENDING_SIGNUP_COOKIE)?.value;
  if (!email) redirect(signinPath("/signin", AFTER));
  try {
    await emailSignInCode(email, AFTER);
  } catch (e) {
    console.error(`[signup] sign-in code for an address confirmed elsewhere failed: ${e instanceof Error ? e.message : String(e)}`);
    redirect(signinPath("/signin", AFTER, { ...notice(CODE_NOT_SENT) }));
  }
  forgetPending(jar);
  redirect(signinPath("/signin/code", AFTER, { step: "code" }));
}

export default async function VerifySignupPage(props: { searchParams: Promise<{ error?: string; nk?: string; sent?: string; confirmed?: string }> }) {
  const searchParams = await props.searchParams;
  const { sent, confirmed } = searchParams;
  // Only a sentence this app signed is shown (lib/auth/notice.ts).
  const error = readNotice(searchParams);
  const jar = await cookies();
  const email = jar.get(PENDING_SIGNUP_COOKIE)?.value;
  if (!email) redirect("/signup");

  // Asked on every load, so a reload after tapping the link elsewhere says so
  // before a code is typed. `confirmed` is set by the two actions above, which
  // asked already.
  if (confirmed === "1" || (await confirmedElsewhere(jar.get(PENDING_SIGNUP_USER_COOKIE)?.value))) {
    return (
      <div className="space-y-6">
        <div className="text-center">
          <h1 className="text-2xl font-semibold tracking-tight">Your email is confirmed</h1>
          <p className="mt-2 text-sm text-ink-3">
            <span className="font-medium text-ink-2">{email}</span> was confirmed on another device, so the code in that email is used up. Carry on there, or
            sign in here with a new code.
          </p>
        </div>
        <form action={signInHere}>
          <SubmitButton pendingLabel="Sending…">Email me a sign-in code</SubmitButton>
        </form>
        <p className="text-center text-[12.5px] text-ink-3">
          <Link href="/signup" className="text-ink-2 underline decoration-line underline-offset-[3px] hover:text-ink">Use a different email</Link>
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="text-center">
        <h1 className="text-2xl font-semibold tracking-tight">Check your email</h1>
        <p className="mt-2 text-sm text-ink-3">
          We sent a code to <span className="font-medium text-ink-2">{email}</span>. Type it here and we start reading your site.
        </p>
      </div>
      <form action={verify} className="space-y-4">
        {error && (
          <div role="alert" className="text-sm text-err-ink bg-err-soft px-3 py-2 rounded-lg">
            {error}
          </div>
        )}
        {sent && !error && (
          <div role="status" className="text-sm text-accent-ink bg-accent-soft px-3 py-2 rounded-lg">
            A new code is on its way.
          </div>
        )}
        <CodeInput />
        <SubmitButton pendingLabel="Checking…">Continue</SubmitButton>
      </form>
      <form action={resend} className="text-center text-[12.5px] text-ink-3">
        Nothing yet? Check spam, or{" "}
        <button type="submit" className="text-ink-2 underline decoration-line underline-offset-[3px] hover:text-ink">
          send a new code
        </button>
        . <Link href="/signup" className="text-ink-2 underline decoration-line underline-offset-[3px] hover:text-ink">Use a different email</Link>
      </form>
    </div>
  );
}
