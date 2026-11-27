import { useEffect, useState } from "react";
import { committedNumber } from "./numeric";

export function NumberEditor({
  value,
  min,
  max,
  step,
  fine,
  disabled,
  onCommit,
  testId,
  ariaLabel,
}: {
  value: number;
  min: number;
  max: number;
  step: number;
  fine: number;
  disabled?: boolean;
  onCommit: (value: number) => void;
  testId: string;
  ariaLabel?: string;
}) {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => {
    setDraft(String(value));
  }, [value]);
  const commit = () => {
    const next = committedNumber(draft, min, max);
    setDraft(String(next ?? value));
    if (next !== null) onCommit(next);
  };
  return (
    <input
      type="number"
      aria-label={ariaLabel}
      min={min}
      max={max}
      step={fine}
      value={draft}
      disabled={disabled}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={commit}
      data-testid={testId}
      title="Enter or leave the field to apply. Arrow keys adjust; Shift is fine, Alt is 5×."
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          commit();
          return;
        }
        if (event.key === "Escape") {
          setDraft(String(value));
          return;
        }
        if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
        event.preventDefault();
        const increment = event.shiftKey
          ? fine
          : event.altKey
            ? step * 5
            : step;
        const base = committedNumber(draft, min, max) ?? value;
        const next =
          Math.round(
            Math.max(
              min,
              Math.min(
                max,
                base + (event.key === "ArrowUp" ? increment : -increment),
              ),
            ) * 1000,
          ) / 1000;
        setDraft(String(next));
        onCommit(next);
      }}
    />
  );
}
