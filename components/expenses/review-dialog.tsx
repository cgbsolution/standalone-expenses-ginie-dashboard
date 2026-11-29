"use client";

import { AlertTriangle, Loader2, Send, UserCheck } from "lucide-react";

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import type { ClaimSummary } from "@/lib/api/expense-intake";
import { formatCurrency } from "@/lib/format";

export interface ReviewWarning {
  /** Where it is: "Bill 2", "Row 14". */
  label: string;
  message: string;
}

interface ReviewDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  claims: ClaimSummary[];
  warnings: ReviewWarning[];
  approver: { email: string; name: string } | null;
  submitting: boolean;
  onConfirm: () => void;
}

/** The last look before filing: what goes where, and anything the approver will be told. */
export function ReviewDialog({ open, onOpenChange, claims, warnings, approver, submitting, onConfirm }: ReviewDialogProps) {
  const bills = claims.reduce((n, c) => n + c.bills, 0);
  const total = claims.reduce((s, c) => s + c.total, 0);
  const claimTotal = claims.reduce((s, c) => s + c.claimTotal, 0);
  const capped = Math.round(claimTotal * 100) < Math.round(total * 100);

  return (
    <Dialog open={open} onOpenChange={(o) => !submitting && onOpenChange(o)}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            Submit {claims.length} claim{claims.length === 1 ? "" : "s"} for approval?
          </DialogTitle>
          <DialogDescription>
            {bills} bill{bills === 1 ? "" : "s"} · {formatCurrency(total)}
            {capped ? <> · {formatCurrency(claimTotal)} claimable after policy limits</> : null}
          </DialogDescription>
        </DialogHeader>

        {approver ? (
          <p className="flex items-center gap-2 rounded-lg border border-border bg-muted/30 px-3 py-2 text-xs">
            <UserCheck className="h-3.5 w-3.5 text-primary" />
            Goes to <span className="font-medium">{approver.name}</span>
            <span className="text-muted-foreground">({approver.email})</span>
          </p>
        ) : null}

        {claims.length > 1 ? (
          <ul className="max-h-40 space-y-1 overflow-y-auto rounded-lg border border-border p-2 text-xs">
            {claims.map((c, i) => (
              <li key={i} className="flex items-center justify-between gap-3">
                <span className="truncate">{c.title || `Claim ${i + 1}`}</span>
                <span className="shrink-0 tabular-nums text-muted-foreground">
                  {c.bills > 1 ? `${c.bills} bills · ` : ""}
                  {formatCurrency(c.total)}
                </span>
              </li>
            ))}
          </ul>
        ) : null}

        {warnings.length > 0 ? (
          <div className="rounded-lg border border-warning/40 bg-warning/5 p-3">
            <p className="flex items-center gap-1.5 text-xs font-medium text-warning">
              <AlertTriangle className="h-3.5 w-3.5" /> Please check {warnings.length === 1 ? "this" : `these ${warnings.length}`}
            </p>
            <ul className="mt-2 max-h-44 space-y-1.5 overflow-y-auto text-xs">
              {warnings.map((w, i) => (
                <li key={i}>
                  <span className="font-medium">{w.label}:</span> <span className="text-muted-foreground">{w.message}</span>
                </li>
              ))}
            </ul>
            <p className="mt-2 text-[11px] text-muted-foreground">
              You can still submit. Possible duplicates are pointed out to your approver.
            </p>
          </div>
        ) : null}

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={submitting}>
            Back to editing
          </Button>
          <Button onClick={onConfirm} disabled={submitting}>
            {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
            {submitting ? "Submitting…" : warnings.length ? "Submit anyway" : "Submit"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
