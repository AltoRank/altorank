import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("@/app/actions/gate-answer", () => ({ answerGate: async () => ({ ok: true }) }));

import { GateAnswered, GateQuestion } from "../gate-question";

describe("the gate's question", () => {
  // Folded: a person about to press Start trial is not shown reasons not to.
  it("is one quiet line until it is opened", () => {
    const html = renderToStaticMarkup(<GateQuestion workspaceId="ws1" />);
    expect(html).toContain("Not starting the trial? Tell us what stopped you");
    expect(html).not.toContain("It costs too much");
    expect(html.match(/<button/g)).toHaveLength(1);
  });

  // 2026-12-11: "It costs too much" got "Thank you. That is what we needed
  // to know." and nothing else.
  it("answers 'It costs too much' with what it was given to say, and thanks every other answer", () => {
    const answer = <p>what the price buys</p>;
    expect(renderToStaticMarkup(<GateAnswered reason="price" priceAnswer={answer} />)).toContain("what the price buys");
    expect(renderToStaticMarkup(<GateAnswered reason="price" priceAnswer={answer} />)).not.toContain("That is what we needed to know");
    for (const reason of ["card", "quality", "diy", "tool", "later", "other"] as const) {
      expect(renderToStaticMarkup(<GateAnswered reason={reason} priceAnswer={answer} />)).toContain("Thank you. That is what we needed to know.");
    }
    // Nothing to say: the thank-you, as before.
    expect(renderToStaticMarkup(<GateAnswered reason="price" />)).toContain("Thank you. That is what we needed to know.");
  });
});
