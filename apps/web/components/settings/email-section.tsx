import { EmailPreferencesForm } from "@/components/dashboard/email-preferences-form";
import { optionalCategories } from "@/lib/email/preferences";
import { EMAIL_CATEGORIES, type EmailCategory } from "@/lib/email/categories";

/**
 * What the signed-in person hears about by email: the Emails section of
 * Settings > Account. The same preferences row the signed-out unsubscribe
 * page writes, reached from where a person would look for it. Per address,
 * not per workspace: a member on three sites has one answer, not three.
 */
export function EmailSection({ email, unsubscribed }: { email: string | null; unsubscribed: string[] }) {
  const required = Object.keys(CATEGORY_TEXT) as RequiredCategory[];
  return (
    <>
      {email ? (
        <EmailPreferencesForm email={email} optional={optionalCategories()} initialUnsubscribed={unsubscribed} />
      ) : (
        <p className="m-0 text-[13px] text-ink-3">
          There is no email address on your account, so there is nothing to send or to stop.
        </p>
      )}

      {/* Named rather than hidden: a list of switches that silently omits the
          mail somebody actually receives reads as a lie the first time a
          failed-payment notice arrives. */}
      <div className="rounded-[8px] border border-line bg-bg px-4 py-3">
        <div className="mb-2 text-[13px] font-medium text-ink">These keep coming</div>
        <ul className="m-0 space-y-1.5 p-0 list-none">
          {required.map((c) => (
            <li key={c} className="text-[12.5px] text-ink-3">
              <span className="font-medium text-ink-2">{EMAIL_CATEGORIES[c].label}</span> &mdash; {CATEGORY_TEXT[c]}
            </li>
          ))}
        </ul>
        <p className="m-0 mt-2 text-[12.5px] text-ink-3">
          Each is either what you asked for or the only warning before something you own stops working.
        </p>
      </div>
    </>
  );
}

/** The categories `EMAIL_CATEGORIES` marks as not optional, as a union. */
type RequiredCategory = {
  [K in EmailCategory]: (typeof EMAIL_CATEGORIES)[K]["optional"] extends false ? K : never;
}[EmailCategory];

/**
 * Why each required category has no switch. Keyed by the union above, so a
 * category added to categories.ts as required fails to compile here until
 * somebody writes the reason.
 */
const CATEGORY_TEXT: Record<RequiredCategory, string> = {
  auth: "sign-in links, password resets and team invitations. The link is the email.",
  account: "a password change or a new API key, which is how you find out about one you did not make.",
  billing: "a failed payment, a plan change or a pause ending, before it takes effect.",
};
