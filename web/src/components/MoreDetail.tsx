// A small "i" beside a short sentence, with the reason behind it: the sentence stays plain, and an
// owner who wants to know why opens the detail. The web client had no tooltip before this one.
//
// It shows on hover and on keyboard focus, and a click or a tap keeps it open until the next click,
// Escape, or a move elsewhere, so it works without a mouse and on a touch screen. Escape hides it
// even while the pointer or the focus is still on it, until either leaves or the button is used
// again. The text is the
// button's description (`aria-describedby`), so a screen reader reads it with the button whether or
// not it is showing.
import { useId, useState, type ReactNode } from "react";

export function MoreDetail({ label, children }: { label: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  // Set by Escape: hover and focus alone don't show the detail again until one of them has left.
  const [dismissed, setDismissed] = useState(false);
  const id = useId();
  return (
    <span
      className="more-detail"
      data-dismissed={dismissed}
      onMouseLeave={() => setDismissed(false)}
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        setOpen(false);
        setDismissed(true);
      }}
    >
      <button
        type="button"
        className="more-detail-button"
        aria-label={label}
        aria-expanded={open}
        aria-describedby={id}
        onClick={() => {
          setDismissed(false);
          setOpen((was) => !was);
        }}
        onBlur={() => {
          setOpen(false);
          setDismissed(false);
        }}
      >
        <svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true" focusable="false">
          <circle cx="10" cy="10" r="8.25" fill="none" stroke="currentColor" strokeWidth="1.5" />
          <circle cx="10" cy="6.4" r="1.1" fill="currentColor" />
          <path d="M10 9.2v5.2" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
        </svg>
      </button>
      <span id={id} role="tooltip" className="more-detail-text" data-open={open}>
        {children}
      </span>
    </span>
  );
}
