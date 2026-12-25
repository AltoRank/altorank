"use client";

import { useEffect, useRef, useState, type ComponentProps, type RefObject } from "react";
import { flushSync } from "react-dom";
import { KEPT_HOST_FIELD, emailTypo, type EmailTypo } from "@/lib/auth/email-typo";

const ANSWER = "min-h-11 cursor-pointer rounded-[7px] px-3 py-2 text-[13px]";

/**
 * The email input of /signin and /signup, which asks "Did you mean
 * you@yahoo.com?" when the address is one slip from a big provider
 * (lib/auth/email-typo.ts), before the form is sent.
 *
 * The question waits for the submit: asked while typing it would interrupt
 * `gmail.co` on its way to `gmail.com`, and asked on leaving the field it
 * would push the button away from under the tap that caused it. The field is
 * held invalid instead, so the browser stops the submit and `onInvalid` asks;
 * either answer sends the form. A submit made before this has run is asked by
 * the server, which sends back `keptHost`: the host it already asked about.
 */
export function EmailField({
  id,
  inputRef,
  keptHost = null,
  ...input
}: Omit<ComponentProps<"input">, "id" | "ref" | "type" | "name" | "onChange" | "onInvalid" | "aria-describedby"> & {
  id: string;
  inputRef?: RefObject<HTMLInputElement | null>;
  keptHost?: string | null;
}) {
  const own = useRef<HTMLInputElement | null>(null);
  const ref = inputRef ?? own;
  const [answered, setAnswered] = useState<string | null>(null);
  const [asking, setAsking] = useState<EmailTypo | null>(null);
  const kept = answered ?? keptHost;

  function hold(value: string) {
    const typo = emailTypo(value, kept);
    ref.current?.setCustomValidity(typo ? `Did you mean ${typo.meant}?` : "");
    return typo;
  }

  // What was typed or autofilled before hydration never fired onChange.
  useEffect(() => {
    if (ref.current) hold(ref.current.value);
  });

  function send() {
    ref.current?.setCustomValidity("");
    ref.current?.form?.requestSubmit();
  }

  return (
    <>
      <input
        id={id}
        {...input}
        ref={ref}
        name="email"
        type="email"
        required
        aria-describedby={asking ? `${id}-typo` : undefined}
        onChange={(e) => {
          hold(e.target.value);
          setAsking(null);
        }}
        onInvalid={(e) => {
          // Only our own hold is answered here; an empty or misshapen address
          // keeps the browser's message.
          if (!e.currentTarget.validity.customError) return;
          e.preventDefault();
          setAsking(emailTypo(e.currentTarget.value, kept));
        }}
      />
      {kept && <input type="hidden" name={KEPT_HOST_FIELD} value={kept} />}
      {asking && (
        <div className="mt-2 rounded-[7px] border border-line bg-panel px-3 py-2.5">
          <p id={`${id}-typo`} role="alert" className="m-0 text-[13px] text-ink-2">
            Did you mean <span className="font-medium text-ink [overflow-wrap:anywhere]">{asking.email}</span>?
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            <button
              type="button"
              // The answer is the next thing to press, and on a phone taking
              // the focus closes the keyboard that would cover it.
              autoFocus
              onClick={() => {
                if (ref.current) ref.current.value = asking.email;
                setAsking(null);
                send();
              }}
              className={`${ANSWER} bg-accent font-medium text-white hover:bg-accent-2`}
            >
              Yes, use that
            </button>
            <button
              type="button"
              onClick={() => {
                // Committed before the send, so the hidden field goes with it.
                flushSync(() => {
                  setAnswered(asking.host);
                  setAsking(null);
                });
                send();
              }}
              className={`${ANSWER} border border-line bg-bg text-ink-2 hover:text-ink`}
            >
              No, {asking.host} is right
            </button>
          </div>
        </div>
      )}
    </>
  );
}
