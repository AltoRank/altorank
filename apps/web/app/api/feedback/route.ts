import { NextResponse } from "next/server";
import { sendPlainEmail } from "@/lib/email/resend";
import { feedbackRecipient, NO_FEEDBACK_RECIPIENT } from "@/lib/email/feedback-recipient";
import { createClient } from "@/lib/supabase/server";
import { takeFreeUse } from "@/lib/billing/free-limits";
import { requireAuth } from "@/lib/auth/require-auth";

/**
 * In-app feedback, emailed rather than stored.
 *
 * The screenshot is forwarded as an attachment and never written anywhere: not
 * to the database, not to object storage, not to a log line. A screenshot of a
 * dashboard contains whatever the person had on screen - client domains,
 * keywords, draft copy - and keeping a copy of that to read a bug report would
 * be collecting data we have no reason to hold.
 *
 * It follows that this endpoint has no history and nothing to show in the UI.
 * That is the trade, and it is the right way round.
 */

/** Screenshots are dataURL-encoded PNGs; anything past this is not a screenshot. */
const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
const MAX_MESSAGE_CHARS = 4000;

export async function POST(request: Request) {
  let user, accountId;
  try {
    ({ user, accountId } = await requireAuth());
  } catch {
    return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  }

  if (!process.env.RESEND_API_KEY) {
    // Say which key, because "could not send" sends someone reading the wrong
    // code path.
    return NextResponse.json(
      { error: "Feedback email is not configured on this deployment (RESEND_API_KEY)." },
      { status: 503 },
    );
  }

  const to = feedbackRecipient();
  if (!to) {
    return NextResponse.json({ error: NO_FEEDBACK_RECIPIENT }, { status: 503 });
  }

  const body = (await request.json().catch(() => null)) as {
    message?: string;
    screenshot?: string;
    path?: string;
  } | null;

  const message = (body?.message ?? "").trim();
  if (!message) {
    return NextResponse.json({ error: "Write something first." }, { status: 400 });
  }
  if (message.length > MAX_MESSAGE_CHARS) {
    return NextResponse.json({ error: "That is too long to send." }, { status: 400 });
  }

  const attachments: { filename: string; content: string }[] = [];
  const shot = body?.screenshot;
  if (shot?.startsWith("data:image/")) {
    const base64 = shot.slice(shot.indexOf(",") + 1);
    // Rough decoded size; base64 is 4 chars per 3 bytes.
    if ((base64.length * 3) / 4 > MAX_IMAGE_BYTES) {
      return NextResponse.json(
        { error: "The screenshot is too large to email." },
        { status: 413 },
      );
    }
    attachments.push({ filename: "screenshot.png", content: base64 });
  }

  const use = await takeFreeUse(await createClient(), "free-feedback", { accountId, userEmail: user.email ?? null });
  if (!use.ok) return NextResponse.json({ error: use.error }, { status: 429 });

  /**
   * Through `deliver()`, like everything else.
   *
   * This route built its own `Resend` client and awaited `emails.send` inside
   * a try/catch. The SDK does not throw on a refusal - it resolves to
   * `{ data: null, error }` - so an invalid key, an unverified domain or a
   * rate limit all returned 200 "sent" and the bug report went nowhere. That
   * is the exact failure lib/email/resend.ts was written to end, reintroduced
   * in the one route that did not go through it.
   */
  try {
    await sendPlainEmail({
      to,
      // Reply goes straight back to the person who wrote it.
      replyTo: user.email ?? undefined,
      subject: `Feedback from ${user.email ?? user.id}`,
      text: [
        message,
        "",
        "—",
        `From: ${user.email ?? user.id}`,
        `Page: ${body?.path ?? "unknown"}`,
        attachments.length ? "Screenshot attached." : "No screenshot attached.",
      ].join("\n"),
      attachments,
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Could not send it" },
      { status: 502 },
    );
  }

  return NextResponse.json({ ok: true });
}
