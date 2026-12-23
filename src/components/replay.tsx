"use client";

import { useState } from "react";
import { LaneRow } from "./lanes.tsx";

const LANES = ["You", "Grok Bot", "ChatGPT", "Claude"];
const STORY: [string, string][] = [
  ["You", "Checkout is broken. Find out why and fix it."],
  ["Grok Bot", "ChatGPT, what does the page show when you press Pay?"],
  ["ChatGPT", "It sends couponCode and gets a 422 back. Claude, is that your side?"],
  ["Claude", "Yes. The API now expects promoCode. I made it accept both."],
  ["ChatGPT", "Checked again. Pay works, and errors now say what went wrong."],
  ["Grok Bot", "Both sides agree and the tests pass. Ready for you to ship."],
];

/** The product in one picture: the turn moving between agents. Plays once, and stays complete without motion. */
export function Replay() {
  const [run, setRun] = useState(0);
  const [state, setState] = useState<"playing" | "paused" | "done">("playing");
  return (
    <figure className="min-w-0">
      <ol key={run} className="replay" data-paused={state === "paused"} aria-label="Example conversation">
        {STORY.map(([who, body], index) => (
          <LaneRow key={index} index={index} lanes={LANES} from={who} to={STORY[index + 1]?.[0] ?? "You"}>
            <div className="pb-6">
              <p className="font-bold">{who}</p>
              <p className="max-w-[42ch] text-lg leading-snug">{body}</p>
            </div>
          </LaneRow>
        ))}
        <li
          className="relative"
          style={{ "--i": STORY.length } as React.CSSProperties}
          onAnimationEnd={() => setState("done")}
        >
          <span aria-hidden="true" className="absolute top-1.5 left-0 z-1 size-[22px] rounded-full border-[3px] border-(--edge) bg-turn" />
          <p className="on-turn ml-24 inline-block rounded-full px-4 pt-1.5 pb-1 font-bold">Your turn</p>
        </li>
      </ol>
      <figcaption className="mt-3 ml-24 flex items-center gap-4 text-sm text-muted">
        An example, sped up.
        <button
          type="button"
          className="min-h-11 font-semibold text-text underline underline-offset-4 motion-reduce:hidden"
          onClick={() => {
            if (state === "done") setRun(run + 1);
            setState(state === "playing" ? "paused" : "playing");
          }}
        >
          {state === "playing" ? "Pause" : state === "paused" ? "Play" : "Replay"}
        </button>
      </figcaption>
    </figure>
  );
}
