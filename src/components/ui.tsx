"use client";

import { useEffect, useId, useRef, useState } from "react";

/** Native modal dialog: the browser traps focus and handles Escape. Focus goes back to the opener by hand, because React removes the dialog first. */
export function Dialog({ title, onClose, children, drawer = false }: { title: string; onClose: () => void; children: React.ReactNode; drawer?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    ref.current?.showModal();
    return () => opener?.focus();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-labelledby={id}
      onCancel={(event) => { event.preventDefault(); onClose(); }}
      className={
        "border-line bg-panel p-6 " +
        (drawer ? "ml-auto h-dvh max-h-none w-full max-w-xl border-l" : "m-auto w-[calc(100%-2rem)] max-w-lg rounded-lg border")
      }
    >
      <div className="mb-5 flex items-start justify-between gap-4">
        <h2 id={id} className="text-lg font-semibold">{title}</h2>
        <button type="button" className="btn" onClick={onClose}>Close</button>
      </div>
      {children}
    </dialog>
  );
}

export function CopyBlock({ label, hint, code }: { label: string; hint: string; code: string }) {
  const [state, setState] = useState("");
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setState("Copied");
    } catch {
      setState("Copy failed. Select the text instead.");
    }
    setTimeout(() => setState(""), 3000);
  };
  return (
    <section aria-label={label}>
      <div className="flex items-center justify-between gap-3">
        <h4 className="text-sm font-medium">{label}</h4>
        <div className="flex items-center gap-3">
          <span role="status" className="text-sm text-turn">{state}</span>
          <button type="button" className="btn" aria-label={"Copy " + label} onClick={copy}>Copy</button>
        </div>
      </div>
      <p className="mt-1 mb-2 text-sm text-muted">{hint}</p>
      <pre className="code" tabIndex={0} aria-label={label + " text"}>{code}</pre>
    </section>
  );
}

export const ErrorText = ({ children }: { children: string }) =>
  children ? <p role="alert" className="text-sm text-bad">{children}</p> : null;

/** UTC on purpose: agents and logs from different machines line up. */
export function Time({ value }: { value: string }) {
  const [date, time] = value.split("T");
  return <time dateTime={value} className="font-mono text-xs text-muted">{date.slice(5)} {time.slice(0, 5)} UTC</time>;
}
