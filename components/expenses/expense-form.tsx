"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import axios from "axios";
import { useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, CheckCircle2, Loader2, Plus, Receipt, Send, Trash2, UserCheck } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { apiErrorMessage } from "@/lib/api/client";
import {
  submitClaims,
  validateClaims,
  type ClaimsRequest,
  type IntakeIssue,
  type IntakeOptions,
  type SubmitResult,
  type ValidateResult,
} from "@/lib/api/expense-intake";
import {
  billProblems,
  claimableAmount,
  findCategory,
  hasProblems,
  newBill,
  parseAmountInput,
  receiptsBusy,
  sumAmounts,
  toBillInput,
  type BillField,
  type BillProblems,
  type DraftBill,
} from "@/lib/expense-intake/drafts";
import { useBillDrafts, useLeaveGuard } from "@/lib/expense-intake/use-bill-drafts";
import { useIntakeOptions } from "@/lib/hooks/use-expense-intake";
import { formatCurrency } from "@/lib/format";
import { cn } from "@/lib/utils";
import { CategorySelect, Field, TextArea, categoryHint, invalidRing } from "./fields";
import { ReceiptField } from "./receipt-field";
import { ReviewDialog, type ReviewWarning } from "./review-dialog";

export function IntakeUnavailable({ error }: { error: unknown }) {
  return (
    <div className="rounded-xl border border-destructive/30 bg-destructive/5 p-6 text-sm">
      <p className="font-medium">The expense form couldn&apos;t load.</p>
      <p className="mt-1 text-muted-foreground">{apiErrorMessage(error, "Please refresh the page.")}</p>
    </div>
  );
}

export function IntakeLoading() {
  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_320px]">
      <div className="space-y-4">
        <Skeleton className="h-20" />
        <Skeleton className="h-96" />
      </div>
      <Skeleton className="h-64" />
    </div>
  );
}

/** Why nothing can be filed right now, if anything. */
export function intakeBlocker(options: IntakeOptions): string | null {
  if (!options.approver) return options.approverError ?? "No approver is set for you. Ask your admin to set your manager.";
  if (!options.categories.length) return "Your workspace has no expense categories yet. Ask your admin to add some.";
  if (!options.storageReady) return "Receipt storage isn't set up on the server yet. Ask your admin.";
  return null;
}

export function ExpenseForm({ myExpensesHref }: { myExpensesHref: string }) {
  const { data: options, isLoading, error } = useIntakeOptions();
  if (isLoading) return <IntakeLoading />;
  if (!options) return <IntakeUnavailable error={error} />;
  return <FormBody options={options} myExpensesHref={myExpensesHref} />;
}

function FormBody({ options, myExpensesHref }: { options: IntakeOptions; myExpensesHref: string }) {
  const queryClient = useQueryClient();
  const drafts = useBillDrafts(() => [newBill({ date: options.today })], options.limits.maxFileMb);
  const { bills } = drafts;
  const [title, setTitle] = useState("");
  const [showErrors, setShowErrors] = useState(false);
  const [serverErrors, setServerErrors] = useState<Record<string, BillProblems>>({});
  const [topErrors, setTopErrors] = useState<string[]>([]);
  const [review, setReview] = useState<ValidateResult | null>(null);
  const [checking, setChecking] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [done, setDone] = useState<SubmitResult | null>(null);

  const problems = useMemo(
    () => Object.fromEntries(bills.map((b) => [b.key, billProblems(b, options)])) as Record<string, BillProblems>,
    [bills, options],
  );
  const busy = receiptsBusy(bills);
  const total = sumAmounts(bills.map((b) => Math.max(parseAmountInput(b.amount) || 0, 0)));
  const claimable = sumAmounts(bills.map((b) => claimableAmount(b, options)));
  const blocker = intakeBlocker(options);
  const dirty = bills.some((b) => b.amount || b.description || b.receipts.length || b.category);
  useLeaveGuard(!done && dirty);

  const request = (): ClaimsRequest => ({
    source: "form",
    claims: [{ title: title.trim(), items: bills.map(toBillInput) }],
  });

  const showServerErrors = (errors: IntakeIssue[]) => {
    const byBill: Record<string, BillProblems> = {};
    const top: string[] = [];
    for (const e of errors) {
      const bill = e.item === null || e.item === undefined ? undefined : bills[e.item];
      if (!bill) {
        top.push(e.message);
        continue;
      }
      const field = (e.field ?? "description") as BillField;
      byBill[bill.key] = { ...byBill[bill.key], [field]: e.message };
    }
    setServerErrors(byBill);
    setTopErrors(top);
    const first = bills.find((b) => byBill[b.key]);
    if (first) document.getElementById(`bill-${first.key}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
  };

  // What the server said no longer applies to a field that was just changed.
  const clearServerError = (key: string, fields: string[]) => {
    if (!serverErrors[key]) return;
    const next = { ...serverErrors[key] };
    for (const f of fields) delete next[f as BillField];
    setServerErrors({ ...serverErrors, [key]: next });
  };

  const edit = (key: string, patch: Partial<DraftBill>) => {
    drafts.updateBill(key, patch);
    clearServerError(key, Object.keys(patch));
  };

  const onReview = async () => {
    setShowErrors(true);
    if (busy) {
      toast.info("Receipts are still uploading — submit once they finish.");
      return;
    }
    const firstBad = bills.find((b) => hasProblems(problems[b.key] ?? {}));
    if (firstBad) {
      document.getElementById(`bill-${firstBad.key}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
      return;
    }
    setChecking(true);
    try {
      const result = await validateClaims(request());
      if (!result.ok) return showServerErrors(result.errors);
      setServerErrors({});
      setTopErrors([]);
      setReview(result);
    } catch (err) {
      toast.error(apiErrorMessage(err, "Could not check the expense."));
    } finally {
      setChecking(false);
    }
  };

  const onSubmit = async () => {
    setSubmitting(true);
    try {
      const result = await submitClaims(request());
      if (!result.created.length) {
        toast.error(result.failed[0]?.error ?? "Could not submit the expense.");
        return;
      }
      setReview(null);
      setDone(result);
      queryClient.invalidateQueries({ queryKey: ["expenses"] });
      toast.success("Expense submitted for approval");
    } catch (err) {
      const data = axios.isAxiosError(err) ? (err.response?.data as { errors?: IntakeIssue[] } | undefined) : undefined;
      if (data?.errors?.length) {
        setReview(null);
        showServerErrors(data.errors);
      }
      toast.error(apiErrorMessage(err, "Could not submit the expense."));
    } finally {
      setSubmitting(false);
    }
  };

  const reset = () => {
    drafts.replaceBills([newBill({ date: options.today })]);
    setTitle("");
    setDone(null);
    setShowErrors(false);
    setServerErrors({});
    setTopErrors([]);
  };

  const claim = done?.created[0];
  if (done && claim) {
    return (
      <div className="mx-auto max-w-lg rounded-xl border border-success/30 bg-success/5 p-8 text-center">
        <CheckCircle2 className="mx-auto h-10 w-10 text-success" />
        <h2 className="mt-3 text-lg font-semibold">Submitted for approval</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          <span className="font-medium text-foreground">{claim.title}</span> · {formatCurrency(Number(claim.total) || 0)}
          {options.approver ? <> went to {options.approver.name}.</> : null}
        </p>
        <div className="mt-6 flex flex-wrap justify-center gap-2">
          <Button asChild variant="outline">
            <Link href={myExpensesHref}>
              <Receipt className="h-4 w-4" /> View my expenses
            </Link>
          </Button>
          <Button onClick={reset}>
            <Plus className="h-4 w-4" /> Submit another
          </Button>
        </div>
      </div>
    );
  }

  const warnings: ReviewWarning[] = [...(review?.warnings ?? [])]
    .sort((a, b) => (a.item ?? -1) - (b.item ?? -1))
    .map((w) => ({
      label: bills.length > 1 && w.item !== null ? `Bill ${w.item + 1}` : "This bill",
      message: w.message,
    }));

  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_320px]">
      <div className="space-y-4">
        {blocker ? (
          <div className="flex items-start gap-2 rounded-lg border border-warning/40 bg-warning/5 px-4 py-3 text-sm">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
            <span>{blocker}</span>
          </div>
        ) : null}

        <div className="rounded-xl border border-border bg-card p-4 sm:p-5">
          <Field label="Claim title" htmlFor="claim-title" optional hint="Leave blank and the category is used, e.g. “Refreshment Expenses”.">
            <Input
              id="claim-title"
              value={title}
              maxLength={120}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g. Client visit to Pune, November"
            />
          </Field>
        </div>

        {bills.map((bill, i) => (
          <BillCard
            key={bill.key}
            index={i}
            bill={bill}
            options={options}
            problems={showErrors ? problems[bill.key] ?? {} : {}}
            serverProblems={serverErrors[bill.key] ?? {}}
            canRemove={bills.length > 1}
            onEdit={(patch) => edit(bill.key, patch)}
            onRemove={() => drafts.removeBill(bill.key)}
            onAddFiles={(files) => {
              drafts.addFiles(bill.key, files);
              clearServerError(bill.key, ["files"]);
            }}
            onAddUrl={(url) => {
              drafts.addUrl(bill.key, url);
              clearServerError(bill.key, ["files"]);
            }}
            onRemoveReceipt={(key) => {
              drafts.removeReceipt(bill.key, key);
              clearServerError(bill.key, ["files"]);
            }}
            onRetryReceipt={drafts.retryReceipt}
          />
        ))}

        <button
          type="button"
          onClick={() => {
            if (bills.length >= options.limits.maxBillsPerUpload) return;
            const last = bills[bills.length - 1];
            drafts.addBill({ date: last?.date || options.today });
          }}
          className="flex w-full items-center justify-center gap-2 rounded-xl border border-dashed border-border py-4 text-sm font-medium text-muted-foreground transition-colors hover:border-primary/60 hover:text-primary"
        >
          <Plus className="h-4 w-4" /> Add another bill to this claim
        </button>
      </div>

      <aside className="lg:sticky lg:top-20 lg:self-start">
        <div className="space-y-4 rounded-xl border border-border bg-card p-5">
          <p className="text-sm font-semibold">Summary</p>
          <dl className="space-y-2 text-sm">
            <div className="flex justify-between">
              <dt className="text-muted-foreground">Bills</dt>
              <dd className="tabular-nums">{bills.length}</dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-muted-foreground">Total</dt>
              <dd className="font-semibold tabular-nums">{formatCurrency(total)}</dd>
            </div>
            {claimable < total ? (
              <div className="flex justify-between">
                <dt className="text-muted-foreground">Claimable</dt>
                <dd className="tabular-nums text-warning">{formatCurrency(claimable)}</dd>
              </div>
            ) : null}
          </dl>
          {options.approver ? (
            <p className="flex items-start gap-2 rounded-lg bg-muted/40 px-3 py-2 text-xs">
              <UserCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" />
              <span>
                Goes to <span className="font-medium">{options.approver.name}</span> for approval
              </span>
            </p>
          ) : null}
          {topErrors.length ? (
            <ul className="space-y-1 text-xs text-destructive">
              {topErrors.map((m, i) => (
                <li key={i}>{m}</li>
              ))}
            </ul>
          ) : null}
          <Button className="w-full" onClick={onReview} disabled={!!blocker || checking || submitting}>
            {checking ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
            {busy ? `Uploading ${busy} receipt${busy === 1 ? "" : "s"}…` : checking ? "Checking…" : "Submit for approval"}
          </Button>
          <p className="text-[11px] text-muted-foreground">
            Your approver is notified straight away. You can follow it under My expenses.
          </p>
        </div>
      </aside>

      <ReviewDialog
        open={!!review}
        onOpenChange={(o) => !o && setReview(null)}
        claims={review?.claims ?? []}
        warnings={warnings}
        approver={review?.approver ?? options.approver}
        submitting={submitting}
        onConfirm={onSubmit}
      />
    </div>
  );
}

function BillCard({
  index,
  bill,
  options,
  problems,
  serverProblems,
  canRemove,
  onEdit,
  onRemove,
  onAddFiles,
  onAddUrl,
  onRemoveReceipt,
  onRetryReceipt,
}: {
  index: number;
  bill: DraftBill;
  options: IntakeOptions;
  problems: BillProblems;
  serverProblems: BillProblems;
  canRemove: boolean;
  onEdit: (patch: Partial<DraftBill>) => void;
  onRemove: () => void;
  onAddFiles: (files: File[]) => void;
  onAddUrl: (url: string) => void;
  onRemoveReceipt: (key: string) => void;
  onRetryReceipt: (key: string) => void;
}) {
  const id = (f: string) => `${bill.key}-${f}`;
  const err = (f: BillField) => serverProblems[f] ?? problems[f];
  const category = findCategory(options.categories, bill.category);
  const cap = category ? options.caps[category.normalized] : undefined;
  const amount = parseAmountInput(bill.amount);
  const overCap = !!cap && !cap.isActuals && Number.isFinite(amount) && amount > cap.cap;
  // A failed upload is worth saying at once, not only after pressing Submit
  // (the receipt itself shows why).
  const filesError = err("files") ?? (bill.receipts.some((r) => r.status === "error") ? "A receipt didn't attach. Retry it or remove it." : undefined);

  return (
    <section id={`bill-${bill.key}`} className="scroll-mt-24 rounded-xl border border-border bg-card p-4 sm:p-5">
      <div className="mb-4 flex items-center justify-between">
        <p className="text-sm font-semibold">Bill {index + 1}</p>
        {canRemove ? (
          <Button type="button" variant="ghost" size="sm" onClick={onRemove} className="text-muted-foreground hover:text-destructive">
            <Trash2 className="h-3.5 w-3.5" /> Remove
          </Button>
        ) : null}
      </div>

      <div className="grid gap-4 sm:grid-cols-3">
        <Field label="Bill date" htmlFor={id("date")} error={err("date")}>
          <Input
            id={id("date")}
            type="date"
            max={options.today}
            value={bill.date}
            onChange={(e) => onEdit({ date: e.target.value })}
            className={cn(err("date") && invalidRing)}
          />
        </Field>
        <Field label="Category" htmlFor={id("category")} error={err("category")} hint={categoryHint(category)}>
          <CategorySelect
            id={id("category")}
            value={bill.category}
            categories={options.categories}
            onChange={(category) => onEdit({ category })}
            invalid={!!err("category")}
          />
        </Field>
        <Field
          label="Amount (₹)"
          htmlFor={id("amount")}
          error={err("amount")}
          hint={
            cap && !cap.isActuals ? (
              <span className={cn(overCap && "text-warning")}>
                {overCap
                  ? `Over your ${formatCurrency(cap.cap)} limit — ${formatCurrency(cap.cap)} will be claimed.`
                  : `Your limit: ${formatCurrency(cap.cap)}`}
              </span>
            ) : undefined
          }
        >
          <Input
            id={id("amount")}
            inputMode="decimal"
            placeholder="0.00"
            value={bill.amount}
            onChange={(e) => onEdit({ amount: e.target.value })}
            className={cn("tabular-nums", err("amount") && invalidRing)}
          />
        </Field>
      </div>

      <div className="mt-4 grid gap-4 sm:grid-cols-2">
        <Field label="Vendor / merchant" htmlFor={id("vendor")} optional>
          <Input id={id("vendor")} value={bill.vendor} maxLength={120} onChange={(e) => onEdit({ vendor: e.target.value })} placeholder="e.g. Uber, Taj Hotels" />
        </Field>
        <Field label="Bill / invoice no." htmlFor={id("bill")} optional hint="Leave blank if the bill has none.">
          <Input id={id("bill")} value={bill.billNumber} maxLength={40} onChange={(e) => onEdit({ billNumber: e.target.value })} placeholder="e.g. INV-20431" />
        </Field>
      </div>

      <Field
        label="What was it for?"
        htmlFor={id("description")}
        error={err("description")}
        hint={`${bill.description.length}/${options.limits.maxDescription} · your approver reads this`}
        className="mt-4"
      >
        <TextArea
          id={id("description")}
          value={bill.description}
          maxLength={options.limits.maxDescription}
          onChange={(e) => onEdit({ description: e.target.value })}
          placeholder="e.g. Lunch with the Acme team after the quarterly review"
          invalid={!!err("description")}
        />
      </Field>

      <Field label="Receipt" error={filesError} className="mt-4">
        <ReceiptField
          receipts={bill.receipts}
          onAddFiles={onAddFiles}
          onAddUrl={onAddUrl}
          onRemove={onRemoveReceipt}
          onRetry={onRetryReceipt}
          required={category?.requiresBill}
          invalid={!!filesError}
          maxFileMb={options.limits.maxFileMb}
        />
      </Field>
    </section>
  );
}
