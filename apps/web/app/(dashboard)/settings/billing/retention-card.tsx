"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button, Card, Dialog } from "@/components/ui";
import { cn } from "@/lib/utils";
import {
  pauseAccount,
  resumeAccount,
  cancelPlan,
  keepPlan,
  getWinbackOffer,
  acceptWinbackOffer,
  declineWinbackOffer,
} from "@/app/actions/retention";
import { PAUSE_MONTHS, PAUSE_COPY, formatPauseDate, pauseIsOver, type PauseMonths } from "@/lib/billing/pause";
import { CANCEL_REASONS, cancelButtonLabel, cancellationSummary, validateCancellation } from "@/lib/billing/cancellation";
import { inputClass } from "@/components/settings/fields";
import { acceptLabel, DECLINE_LABEL, offerSentence, type WinbackOffer } from "@/lib/billing/winback";

/**
 * Leaving, without a maze.
 *
 * Pause is offered first and plainly: one, two or three months, everything
 * kept. Cancel is one button, a required question, at most one offer, and a
 * confirmation that says what happens next in a sentence. The offer
 * (lib/billing/winback.ts) is made once per account, ever - more trial days
 * or the configured coupon - stated in one sentence, and declining it goes
 * straight to the confirmation. No countdown, nothing that makes leaving
 * harder than one extra click.
 *
 * `pastDue`: the renewal is failing and the dunning card stands in for the
 * plan. Only Cancel is shown (no pause, no offer), and it ends the plan now.
 */
export function RetentionCard({
  pausedUntil,
  cancelsAt,
  periodEnd,
  trialing = false,
  pastDue = false,
}: {
  /** Set when the account pause is active on the workspaces; null otherwise. */
  pausedUntil: string | null;
  /** Set when the subscription is already ending; null when it renews. */
  cancelsAt: string | null;
  periodEnd: string | null;
  /**
   * The plan is a card trial not yet charged. Cancelling it stops drafting at
   * once rather than at the period end (lib/billing/trial-hold.ts), and the
   * card says so.
   */
  trialing?: boolean;
  /** A failing renewal: cancel only, at once, with no offer. */
  pastDue?: boolean;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [cancelOpen, setCancelOpen] = useState(false);

  // Pause, resume and keep all return a result rather than throwing, because
  // Next.js turns a thrown server-action message into a digest in production
  // and these three buttons change what the account pays. A refusal here is
  // the *only* place the person learns that, say, the sites are paused but
  // Stripe is still collecting, so it has to arrive readable.
  function run(label: string, fn: () => Promise<{ ok: boolean; error?: string }>) {
    start(async () => {
      const result = await fn();
      if (!result.ok) {
        toast.error(result.error ?? "Something went wrong.");
        // Refresh anyway: the half that succeeded (rows paused, sites resumed)
        // is real, and the page must show the state that actually exists.
        router.refresh();
        return;
      }
      toast.success(label);
      router.refresh();
    });
  }

  const over = pausedUntil ? pauseIsOver(pausedUntil, new Date()) : false;

  return (
    <div className="grid gap-4 md:grid-cols-2">
      {!pastDue && (
      <Card title="Pause instead of cancel">
        <p className="m-0 mb-4 text-[12.5px] leading-relaxed text-ink-2">{PAUSE_COPY}</p>
        {pausedUntil ? (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="text-[13px]">
              {over ? (
                <>
                  The pause ended on <b>{formatPauseDate(pausedUntil)}</b>. Resume to start writing again.
                </>
              ) : (
                <>
                  Paused until <b>{formatPauseDate(pausedUntil)}</b>. Nothing is drafted or billed until then.
                </>
              )}
            </div>
            <Button variant="accent" onClick={() => run("Resumed. Writing and billing continue.", resumeAccount)} disabled={pending}>
              {pending ? "Resuming…" : "Resume now"}
            </Button>
          </div>
        ) : trialing ? (
          // Nothing has been charged yet, so there is no billing to pause; the
          // action refuses it too (app/actions/retention.ts).
          <div className="text-[13px] text-ink-2">
            A trial cannot be paused: nothing has been charged yet. Cancel the trial before it ends and nothing will be.
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            {PAUSE_MONTHS.map((m) => (
              <Button
                key={m}
                onClick={() =>
                  run(`Paused for ${m} ${m === 1 ? "month" : "months"}.`, () => pauseAccount(m as PauseMonths))
                }
                disabled={pending}
              >
                Pause {m} {m === 1 ? "month" : "months"}
              </Button>
            ))}
          </div>
        )}
      </Card>
      )}

      <Card title="Cancel">
        {cancelsAt ? (
          <>
            <p className="m-0 mb-4 text-[12.5px] leading-relaxed text-ink-2">
              {trialing ? "Your trial is cancelled and ends on" : "Your plan ends on"}{" "}
              <b>{new Date(cancelsAt).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" })}</b>.
              {trialing
                ? " Nothing is charged and nothing new is drafted; the drafts already written stay yours to read and export."
                : " Until then everything works as usual; afterwards your articles stay readable and exportable."}
            </p>
            <Button onClick={() => run("Your plan renews as before.", keepPlan)} disabled={pending}>
              {pending ? "Saving…" : "Keep my plan"}
            </Button>
          </>
        ) : (
          <>
            <p className="m-0 mb-4 text-[12.5px] leading-relaxed text-ink-2">
              {pastDue ? "" : trialing ? "Ends the trial before its first charge. " : "Ends the plan at the period end. "}
              {cancellationSummary(periodEnd, { trial: trialing, pastDue })}
            </p>
            <Button onClick={() => setCancelOpen(true)} disabled={pending}>
              Cancel plan
            </Button>
          </>
        )}
      </Card>

      <CancelDialog
        open={cancelOpen}
        onOpenChange={setCancelOpen}
        periodEnd={periodEnd}
        trialing={trialing}
        pastDue={pastDue}
        onDone={() => {
          setCancelOpen(false);
          router.refresh();
        }}
      />
    </div>
  );
}

export function CancelDialog({
  open,
  onOpenChange,
  periodEnd,
  trialing,
  pastDue,
  onDone,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  periodEnd: string | null;
  trialing: boolean;
  pastDue: boolean;
  onDone: () => void;
}) {
  const [step, setStep] = useState<"why" | "offer" | "confirm">("why");
  const [offer, setOffer] = useState<WinbackOffer | null>(null);
  const [reason, setReason] = useState<string | null>(null);
  const [detail, setDetail] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  // "Cancel plan — writing stops December 1" when the period end is known,
  // and the honest shorter version when it is not: the date comes from
  // Stripe and inventing one on the cancellation screen is the worst place
  // to guess.
  const endLabel = cancelButtonLabel(periodEnd, { trial: trialing, pastDue });

  function next() {
    const v = validateCancellation({ reason, detail });
    if (!v.ok) {
      setError(v.error);
      return;
    }
    setError(null);
    if (pastDue) {
      setStep("confirm");
      return;
    }
    // The server decides whether there is an offer (once per account, and
    // only what Stripe will accept); null, or any failure, goes straight to
    // the confirmation.
    start(async () => {
      let o: WinbackOffer | null = null;
      try {
        o = await getWinbackOffer();
      } catch {
        o = null;
      }
      setOffer(o);
      setStep(o ? "offer" : "confirm");
    });
  }

  function decline() {
    // Recorded so it is not made again, but never waited on: the
    // confirmation is the next screen whatever the record does.
    if (offer) void declineWinbackOffer(offer.kind).catch(() => {});
    setOffer(null);
    setError(null);
    setStep("confirm");
  }

  function accept() {
    if (!offer) return;
    start(async () => {
      const r = await acceptWinbackOffer(offer.kind);
      if (!r.ok) {
        setError(r.error);
        return;
      }
      toast.success(
        r.kind === "trial_extension" && r.trialEndsAt
          ? `Done. Your trial now ends on ${new Date(r.trialEndsAt).toLocaleDateString("en-US", { month: "long", day: "numeric" })}.`
          : "Done. Your plan continues with the discount.",
      );
      onDone();
    });
  }

  function confirm() {
    start(async () => {
      const r = await cancelPlan({ reason: reason ?? "", detail });
      if (!r.ok) {
        // Stays in the dialog on purpose: the plan was not cancelled, and
        // closing the dialog on a failure is how someone walks away believing
        // it was.
        setError(r.error);
        return;
      }
      toast.success(
        r.endedNow
          ? "Cancelled. The plan has ended and the failed payment will not be retried."
          : trialing
          ? "Trial cancelled. Nothing is charged, and drafting has stopped."
          : r.cancelsAt
          ? `Cancelled. You keep access until ${new Date(r.cancelsAt).toLocaleDateString("en-US", { month: "long", day: "numeric" })}.`
          : "Cancelled at the end of the current period.",
      );
      onDone();
    });
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        if (pending) return;
        onOpenChange(v);
        if (!v) {
          setStep("why");
          setOffer(null);
          setError(null);
        }
      }}
      title={step === "why" ? "Before you go: why?" : step === "offer" ? "One offer before you go" : "Cancel your plan"}
      description={step === "why" ? "One answer, so we learn something. Required." : undefined}
    >
      {step === "why" ? (
        <div className="flex flex-col gap-2">
          {CANCEL_REASONS.map((r) => (
            <label
              key={r.id}
              className={cn(
                "flex cursor-pointer items-center gap-2.5 rounded-lg border px-3 py-2 text-[13px]",
                reason === r.id ? "border-accent bg-accent-soft" : "border-line bg-panel hover:bg-panel-2",
              )}
            >
              <input
                type="radio"
                name="cancel_reason"
                value={r.id}
                checked={reason === r.id}
                onChange={() => setReason(r.id)}
                className="accent-[var(--accent)]"
              />
              {r.label}
            </label>
          ))}
          <textarea
            rows={3}
            className={`${inputClass} mt-1 resize-none`}
            placeholder={reason === "other" ? "What happened? A sentence is plenty." : "Anything else? Optional."}
            value={detail}
            onChange={(e) => setDetail(e.target.value)}
          />
          {error && <p className="m-0 text-[12.5px] text-err-ink">{error}</p>}
          <div className="flex justify-end gap-2 pt-1">
            <Button type="button" onClick={() => onOpenChange(false)}>
              Never mind
            </Button>
            <Button variant="accent" onClick={next} disabled={pending}>
              {pending ? "Continuing…" : "Continue"}
            </Button>
          </div>
        </div>
      ) : step === "offer" && offer ? (
        <div className="flex flex-col gap-3" data-testid="winback-offer">
          <p className="m-0 text-[13px] leading-relaxed text-ink-2">{offerSentence(offer)}</p>
          {error && <p className="m-0 text-[12.5px] text-err-ink">{error}</p>}
          <div className="flex flex-wrap justify-end gap-2 pt-1">
            <Button type="button" onClick={decline} disabled={pending}>
              {DECLINE_LABEL}
            </Button>
            <Button variant="accent" onClick={accept} disabled={pending}>
              {pending ? "Applying…" : acceptLabel(offer)}
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          <p className="m-0 text-[13px] leading-relaxed text-ink-2">{cancellationSummary(periodEnd, { trial: trialing, pastDue })}</p>
          <p className="m-0 text-[12.5px] leading-relaxed text-ink-3">
            No further charges. Every draft, keyword and setting stays where it is, and you can come back to the
            same account.
          </p>
          {error && <p className="m-0 text-[12.5px] text-err-ink">{error}</p>}
          <div className="flex justify-end gap-2 pt-1">
            <Button type="button" onClick={() => setStep("why")} disabled={pending}>
              Back
            </Button>
            {/* The consequence in the label, not only in the paragraph above
                it (outrank-teardown/13-, stage 1). "Confirm cancellation"
                confirms a word; this one says what the click does and when. */}
            <Button variant="primary" onClick={confirm} disabled={pending}>
              {pending ? "Cancelling…" : endLabel}
            </Button>
          </div>
        </div>
      )}
    </Dialog>
  );
}
