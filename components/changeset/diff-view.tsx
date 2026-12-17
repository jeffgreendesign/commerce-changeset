import Image from "next/image";
import { ArrowDownIcon, ArrowUpIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import type { OperationDiff } from "@/lib/changeset/types";

// ── Helpers ──────────────────────────────────────────────────────────

/** Fields whose values should be rendered as image thumbnails. */
function isImageField(field: string): boolean {
  return /^Image\s*URL$/i.test(field);
}

/** Fields whose values should be displayed as currency. */
export function isCurrencyField(field: string): boolean {
  // Match exact "Promo Price", "Base Price", bulk fields like "Promo Price (STR-001)", and plain "Price"
  return /^(?:Promo|Base)\s*Price(?:\s*\(.*\))?$|^Price$/.test(field);
}

function isNumericCurrency(value: string | number): boolean {
  const s = String(value).trim();
  return /^\$?\d+(\.\d{1,2})?$/.test(s);
}

function parseCurrency(value: string | number): number {
  return parseFloat(String(value).replace(/^\$/, ""));
}

export function formatValue(value: string | number | boolean, field?: string): string {
  const s = String(value);
  if (s === "" || s === "undefined" || s === "null") return "\u2014";
  if (field && isCurrencyField(field) && isNumericCurrency(s))
    return `$${parseCurrency(s).toFixed(2)}`;
  return s;
}

export function computeChange(
  before: string | number | boolean,
  after: string | number | boolean,
  field?: string,
): { percent: number; direction: "up" | "down" | "none" } | null {
  if (field && !isCurrencyField(field)) return null;
  const bStr = String(before).trim();
  const aStr = String(after).trim();
  if (!isNumericCurrency(bStr) || !isNumericCurrency(aStr)) return null;
  const b = parseCurrency(bStr);
  const a = parseCurrency(aStr);
  if (b === 0) return null;
  const pct = ((a - b) / b) * 100;
  return {
    percent: Math.abs(pct),
    direction: pct > 0 ? "up" : pct < 0 ? "down" : "none",
  };
}

// ── Component ────────────────────────────────────────────────────────

export function DiffView({ diffs }: { diffs: OperationDiff[] }) {
  if (diffs.length === 0) return null;

  return (
    <div className="space-y-2">
      {diffs.map((d, i) => {
        if (isImageField(d.field)) {
          const before = String(d.before).trim();
          const after = String(d.after).trim();
          const hasBefore = before !== "" && before !== "undefined" && before !== "null";
          const hasAfter = after !== "" && after !== "undefined" && after !== "null";
          if (!hasBefore && !hasAfter) return null;
          return (
            <div
              key={i}
              className="flex flex-col gap-2 rounded-md border bg-muted/30 px-3 py-2 text-xs"
            >
              <span className="font-medium">{d.field}</span>
              <div className="flex items-center gap-3">
                {hasBefore && (
                  <Image src={before} alt="before" width={64} height={64} className="rounded border object-cover opacity-50" />
                )}
                {hasBefore && hasAfter && (
                  <span className="text-muted-foreground">&rarr;</span>
                )}
                {hasAfter && (
                  <Image src={after} alt="after" width={64} height={64} className="rounded border object-cover" />
                )}
              </div>
            </div>
          );
        }

        const change = computeChange(d.before, d.after, d.field);
        return (
          <div
            key={i}
            className="flex flex-col gap-1 rounded-md border bg-muted/30 px-3 py-2 text-xs sm:flex-row sm:items-center sm:gap-4"
          >
            {/* Field name */}
            <span className="min-w-[100px] font-medium">{d.field}</span>

            {/* Before → After */}
            <div className="flex flex-1 items-center gap-2">
              <span
                className={cn(
                  "text-red-600 line-through dark:text-red-400",
                  ["", "undefined", "null"].includes(String(d.before).trim()) && "text-muted-foreground no-underline",
                )}
              >
                {formatValue(d.before, d.field)}
              </span>

              <span className="text-muted-foreground">&rarr;</span>

              <span className="font-medium text-emerald-600 dark:text-emerald-400">
                {formatValue(d.after, d.field)}
              </span>
            </div>

            {/* Change magnitude indicator */}
            {change && change.direction !== "none" && (
              <span
                className={cn(
                  "inline-flex items-center gap-0.5 rounded-full px-1.5 py-0.5 text-[10px] font-medium",
                  change.direction === "down" &&
                    "bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400",
                  change.direction === "up" &&
                    "bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-400",
                )}
              >
                {change.direction === "up" ? (
                  <ArrowUpIcon className="size-3" />
                ) : (
                  <ArrowDownIcon className="size-3" />
                )}
                {change.percent.toFixed(0)}%
              </span>
            )}
          </div>
        );
      })}
    </div>
  );
}
