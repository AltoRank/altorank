"use client";

import { useState } from "react";
import { applicationPasswordUrl, normalizeSiteUrl } from "@/lib/cms/wordpress-site-url";

const inputClass =
  "px-3 py-2 rounded-lg border border-line bg-panel text-[13px] text-ink placeholder:text-ink-3 outline-none focus:border-accent transition-colors";

/**
 * The WordPress form: site, username, application password.
 *
 * An application password is not the one the person logs in with, and most have
 * never made one, so the steps are here with a link to the page on their own
 * site that makes it. The address is read as it is typed because the link
 * depends on it, and it is forgiving: "example.com" is enough.
 */
export function WordPressFields() {
  const [siteUrl, setSiteUrl] = useState("");
  const profileUrl = applicationPasswordUrl(siteUrl);

  return (
    <>
      <label className="flex flex-col gap-1.5">
        <span className="text-[12.5px] font-medium text-ink-2">Site URL</span>
        <input
          name="siteUrl"
          type="text"
          inputMode="url"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          required
          placeholder="https://example.com"
          value={siteUrl}
          onChange={(e) => setSiteUrl(e.target.value)}
          onBlur={() => setSiteUrl(normalizeSiteUrl(siteUrl))}
          className={inputClass}
        />
      </label>

      <ol className="flex flex-col gap-1.5 text-[13px] text-ink-2 leading-[1.5] list-decimal pl-5">
        <li>
          {profileUrl ? (
            <a
              href={profileUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="text-accent-ink underline decoration-line underline-offset-[3px]"
            >
              Open your WordPress profile
            </a>
          ) : (
            <span>Open your WordPress profile (Users, Profile)</span>
          )}{" "}
          with an Editor or Administrator account.
        </li>
        <li>Under Application Passwords, type AltoRank as the name and press Add Application Password.</li>
        <li>Paste the password it shows below. It is not the password you log in with.</li>
      </ol>
      <p className="text-[12px] text-ink-3 leading-[1.5] -mt-1">
        If that page says Wordfence disabled them, press Edit Wordfence Options there and untick “Disable WordPress
        application passwords”. If there is no such section at all, the site needs https:// or another security plugin
        turned them off.
      </p>

      <label className="flex flex-col gap-1.5">
        <span className="text-[12.5px] font-medium text-ink-2">Username</span>
        <input
          name="username"
          type="text"
          autoCapitalize="none"
          autoCorrect="off"
          autoComplete="off"
          spellCheck={false}
          required
          className={inputClass}
        />
        <span className="text-[11.5px] text-ink-3">The Username on that profile page.</span>
      </label>
      <label className="flex flex-col gap-1.5">
        <span className="text-[12.5px] font-medium text-ink-2">Application password</span>
        <input
          name="applicationPassword"
          type="password"
          autoComplete="off"
          required
          placeholder="xxxx xxxx xxxx xxxx xxxx xxxx"
          className={inputClass}
        />
      </label>
    </>
  );
}
