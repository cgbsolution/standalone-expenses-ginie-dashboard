"use client";

import * as React from "react";
import { Label } from "@/components/ui/label";
import type { IntakeCategory } from "@/lib/api/expense-intake";
import { findCategory } from "@/lib/expense-intake/drafts";
import { cn } from "@/lib/utils";

export function Field({
  label,
  htmlFor,
  error,
  hint,
  optional,
  className,
  children,
}: {
  label: string;
  htmlFor?: string;
  error?: string;
  hint?: React.ReactNode;
  optional?: boolean;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div className={cn("space-y-1.5", className)}>
      <Label htmlFor={htmlFor} className="text-xs">
        {label}
        {optional ? <span className="ml-1 font-normal text-muted-foreground">(optional)</span> : null}
      </Label>
      {children}
      {error ? (
        <p role="alert" className="text-[11px] text-destructive">{error}</p>
      ) : hint ? (
        <p className="text-[11px] text-muted-foreground">{hint}</p>
      ) : null}
    </div>
  );
}

const control =
  "w-full rounded-lg border bg-background/50 px-3 text-sm shadow-sm transition-colors placeholder:text-muted-foreground/70 " +
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:border-transparent disabled:cursor-not-allowed disabled:opacity-50";

export const invalidRing = "border-destructive/70 focus-visible:ring-destructive/40";

export const TextArea = React.forwardRef<HTMLTextAreaElement, React.TextareaHTMLAttributes<HTMLTextAreaElement> & { invalid?: boolean }>(
  ({ className, invalid, ...props }, ref) => (
    <textarea ref={ref} className={cn(control, "min-h-[72px] py-2", invalid ? invalidRing : "border-input", className)} {...props} />
  ),
);
TextArea.displayName = "TextArea";

export function CategorySelect({
  id,
  value,
  categories,
  onChange,
  invalid,
  compact,
}: {
  id?: string;
  value: string;
  categories: IntakeCategory[];
  onChange: (value: string) => void;
  invalid?: boolean;
  compact?: boolean;
}) {
  // A name from a spreadsheet that matches nothing stays visible, so it can be corrected.
  const unknown = value && !findCategory(categories, value) ? value : "";
  const selected = findCategory(categories, value)?.name ?? value;
  return (
    <select
      id={id}
      value={selected}
      onChange={(e) => onChange(e.target.value)}
      className={cn(control, compact ? "h-8 text-xs" : "h-10", invalid ? invalidRing : "border-input", !value && "text-muted-foreground")}
    >
      <option value="">Choose a category…</option>
      {unknown ? <option value={unknown}>{unknown} (not a category)</option> : null}
      {categories.map((c) => (
        <option key={c.name} value={c.name}>
          {categoryLabel(c, compact)}
        </option>
      ))}
    </select>
  );
}

/** What a category is called in a list: the catch-all says what it catches. */
export function categoryLabel(category: IntakeCategory, compact?: boolean): string {
  if (!category.manualEntry) return category.name;
  return compact ? `${category.name} (local bill)` : `${category.name} — any other local bill (water, electricity, courier…)`;
}

/** The line under the category field: what the catch-all is for. */
export function categoryHint(category: IntakeCategory | undefined): string | undefined {
  if (!category?.manualEntry) return undefined;
  return "For a bill with no category of its own: water, electricity, courier, stationery, repairs. Attach a photo of the bill if you have one.";
}
