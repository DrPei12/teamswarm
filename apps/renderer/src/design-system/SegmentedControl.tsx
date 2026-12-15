import { useRef } from "react";
import { SelectionLens } from "./Effects";
import { useSelectionTrack } from "./useSelectionTrack";

/** Sliding selection adapted from open-claude-ui; native buttons and roving focus. */
export function SegmentedControl<T extends string>({
  value,
  label,
  options,
  onChange,
}: {
  value: T;
  label: string;
  options: { value: T; label: string; disabled?: boolean }[];
  onChange: (value: T) => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const track = useSelectionTrack();
  const focusValue =
    options.find((option) => option.value === value && !option.disabled)
      ?.value ?? options.find((option) => !option.disabled)?.value;
  return (
    <div
      ref={root}
      {...track}
      className="segmented-control"
      data-glass-host
      role="radiogroup"
      aria-label={label}
      onKeyDown={(event) => {
        if (event.altKey || event.metaKey || event.ctrlKey || event.shiftKey)
          return;
        if (
          ![
            "ArrowLeft",
            "ArrowRight",
            "ArrowUp",
            "ArrowDown",
            "Home",
            "End",
          ].includes(event.key)
        )
          return;
        event.preventDefault();
        const available = options.filter((option) => !option.disabled);
        if (!available.length) return;
        const current = available.findIndex(
          (option) => option.value === focusValue,
        );
        const index =
          event.key === "Home"
            ? 0
            : event.key === "End"
              ? available.length - 1
              : (current +
                  (event.key === "ArrowRight" || event.key === "ArrowDown"
                    ? 1
                    : -1) +
                  available.length) %
                available.length;
        if (!available[index]) return;
        onChange(available[index].value);
        root.current
          ?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")
          [index]?.focus();
      }}
    >
      <SelectionLens value={value} />
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          role="radio"
          aria-checked={option.value === value}
          tabIndex={option.value === focusValue ? 0 : -1}
          disabled={option.disabled}
          onClick={() => {
            if (value !== option.value) onChange(option.value);
          }}
        >
          {value === option.value && (
            <span
              className="segmented-thumb"
              data-glass-highlight
              aria-hidden="true"
            />
          )}
          <span className="segmented-label">{option.label}</span>
        </button>
      ))}
    </div>
  );
}
