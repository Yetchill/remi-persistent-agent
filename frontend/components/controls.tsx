import { useEffect, useState, type ReactNode } from "react";

const paths = {
  portrait:
    "M4 7a3 3 0 0 1 3-3h10a3 3 0 0 1 3 3v10a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3z M9 10a3 3 0 1 0 6 0 3 3 0 1 0-6 0 M6.5 19c.5-6 10.5-6 11 0",
  chat: "M7 18 3.5 21l.8-5a8.7 8.7 0 1 1 4 2.3z M8.5 11.5h.1m3.4 0h.1m3.4 0h.1",
  book: "M12 6c-3-2-6-2-10-1v14c4-1 7-1 10 1 3-2 6-2 10-1V5c-4-1-7-1-10 1v14 M6 9l2 .2 M6 12.5l2 .2",
  model:
    "m12 2 9.5 5.5v10L12 23 2.5 17.5v-10z M2.5 7.5 12 13l9.5-5.5 M12 13v10 M7 5l9.5 5.5",
  sliders:
    "M3 6h3m4 0h11M3 12h11m4 0h3M3 18h5m4 0h9 M6 6a2 2 0 1 0 4 0 2 2 0 1 0-4 0 M14 12a2 2 0 1 0 4 0 2 2 0 1 0-4 0 M8 18a2 2 0 1 0 4 0 2 2 0 1 0-4 0",
  close: "M6 6l12 12M6 18 18 6",
  left: "m15 5-7 7 7 7",
  right: "m9 5 7 7-7 7",
  send: "M12 20V4m-7 7 7-7 7 7",
  add: "M5 12h14M12 5v14",
  folder: "M3 19h16l3-11H8L4 19H2V5h7l2 3",
  down: "m6 9 6 6 6-6",
  refresh: "M20 11A8 8 0 1 0 18 17M20 5v6h-6",
  moon: "M20.5 14a9 9 0 0 1-10-11 9 9 0 1 0 10 11Z",
  pencil: "m15 5 4 4M4 20l4-1L21 6l-4-4L4 15z",
  bell: "M6 10a6 6 0 0 1 12 0c0 6 3 6 3 7H3c0-1 3-1 3-7M10 20q2 2 4 0",
  list: "M4 6h.5m4 0H20M4 12h.5m4 0H20M4 18h.5m4 0H20",
};
export function Icon({
  name,
  size = 18,
}: {
  name: keyof typeof paths;
  size?: number;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={paths[name]} />
    </svg>
  );
}
export function Flower() {
  return (
    <svg
      viewBox="0 0 36 36"
      width="32"
      height="32"
      className="flower"
      aria-hidden="true"
    >
      {[0, 72, 144, 216, 288].map((a) => (
        <path
          key={a}
          transform={`rotate(${a} 18 18)`}
          d="M18 16C6 10 13 0 18 3c5-3 12 7 0 13Z"
          fill="currentColor"
        />
      ))}
      <circle cx="18" cy="18" r="3" fill="#df9a7e" />
    </svg>
  );
}

export function Row({
  title,
  hint,
  children,
}: {
  title: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <div className="field-row">
      <div>
        <strong>{title}</strong>
        {hint && <small>{hint}</small>}
      </div>
      {children}
    </div>
  );
}
export function Toggle({
  label,
  checked,
  onChange,
  hint,
}: {
  label: string;
  checked: boolean;
  onChange: (value: boolean) => void;
  hint?: string;
}) {
  return (
    <Row title={label} hint={hint}>
      <button
        type="button"
        role="switch"
        aria-label={label}
        aria-checked={checked}
        className="switch"
        onClick={() => onChange(!checked)}
      />
    </Row>
  );
}

export function Range({
  label,
  min,
  max,
  step,
  value,
  unit,
  onChange,
  live,
}: {
  label: string;
  min: number;
  max: number;
  step: number;
  value: number;
  unit: string;
  onChange: (value: number) => void;
  live?: (value: number) => void;
}) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  function commit() {
    if (draft !== value) onChange(draft);
  }
  return (
    <Row title={label}>
      <div className="range-control">
        <input
          type="range"
          aria-label={label}
          min={min}
          max={max}
          step={step}
          value={draft}
          onChange={(e) => {
            const v = e.currentTarget.valueAsNumber;
            setDraft(v);
            live?.(v);
          }}
          onPointerUp={commit}
          onBlur={commit}
          onKeyUp={commit}
        />
        <output>
          {draft}
          {unit}
        </output>
      </div>
    </Row>
  );
}
