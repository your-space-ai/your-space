// A small "i" beside a short sentence, with the reason behind it: the sentence stays plain, and an
// owner who wants to know why opens the detail. The web client had no tooltip before this one.
//
// It shows on hover and on keyboard focus, and a click or a tap keeps it open until the next click,
// Escape, or a move elsewhere, so it works without a mouse and on a touch screen. The text is the
// button's description (`aria-describedby`), so a screen reader reads it with the button whether or
// not it is showing.
import { useId, useState, type ReactNode } from "react";

export function MoreDetail({ label, children }: { label: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <span
      className="more-detail"
      onKeyDown={(e) => {
        if (e.key === "Escape") setOpen(false);
      }}
    >
      <button type="button" className="more-detail-button" aria-label={label} aria-expanded={open} aria-describedby={id} onClick={() => setOpen((was) => !was)} onBlur={() => setOpen(false)}>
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
