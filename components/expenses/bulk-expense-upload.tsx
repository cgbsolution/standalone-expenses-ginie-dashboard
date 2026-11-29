"use client";

import { useMemo, useRef, useState } from "react";
import Link from "next/link";
import axios from "axios";
import { useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  Filter,
  Layers,
  Loader2,
  Plus,
  Receipt,
  RotateCcw,
  Send,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { apiErrorMessage } from "@/lib/api/client";
import {
  submitClaims,
  validateClaims,
  type ClaimsRequest,
  type IntakeIssue,
  type IntakeOptions,
  type ValidateResult,
} from "@/lib/api/expense-intake";
import {
  billProblems,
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
import { downloadExpenseTemplate, parseExpenseFile } from "@/lib/expense-intake/sheet";
import { useBillDrafts, useLeaveGuard } from "@/lib/expense-intake/use-bill-drafts";
import { useIntakeOptions } from "@/lib/hooks/use-expense-intake";
import { formatCurrency } from "@/lib/format";
import { cn } from "@/lib/utils";
import { IntakeLoading, IntakeUnavailable, intakeBlocker } from "./expense-form";
import { CategorySelect, invalidRing } from "./fields";
import { ReceiptField } from "./receipt-field";
import { ReviewDialog, type ReviewWarning } from "./review-dialog";

const FIELD_LABELS: Record<BillField, string> = {
  date: "Date",
  category: "Category",
  amount: "Amount",
  description: "Description",
  files: "Receipt",
  vendor: "Vendor",
  billNumber: "Bill no.",
};

/** Bills sharing a claim title become one claim; each untitled bill is its own. */
function groupBills(bills: DraftBill[]): DraftBill[][] {
  const groups: DraftBill[][] = [];
  const byTitle = new Map<string, DraftBill[]>();
  for (const b of bills) {
    const title = b.claim.trim().toLowerCase();
    if (!title) {
      groups.push([b]);
      continue;
    }
    let group = byTitle.get(title);
    if (!group) {
      group = [];
      byTitle.set(title, group);
      groups.push(group);
    }
    group.push(b);
  }
  return groups;
}

const rowLabel = (b: DraftBill, index: number) => (b.row ? `Row ${b.row}` : `New row ${index + 1}`);

export function BulkExpenseUpload({ myExpensesHref }: { myExpensesHref: string }) {
  const { data: options, isLoading, error } = useIntakeOptions();
  if (isLoading) return <IntakeLoading />;
  if (!options) return <IntakeUnavailable error={error} />;
  return <BulkBody options={options} myExpensesHref={myExpensesHref} />;
}

function BulkBody({ options, myExpensesHref }: { options: IntakeOptions; myExpensesHref: string }) {
  const queryClient = useQueryClient();
  const drafts = useBillDrafts(() => [], options.limits.maxFileMb);
  const { bills } = drafts;
  const fileInput = useRef<HTMLInputElement>(null);

  const [fileName, setFileName] = useState<string | null>(null);
  const [notes, setNotes] = useState<string[]>([]);
  const [parseError, setParseError] = useState<string | null>(null);
  const [parsing, setParsing] = useState(false);
  const [templating, setTemplating] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [onlyProblems, setOnlyProblems] = useState(false);
  const [serverErrors, setServerErrors] = useState<Record<string, BillProblems>>({});
  const [topErrors, setTopErrors] = useState<string[]>([]);
  const [review, setReview] = useState<{ result: ValidateResult; groups: DraftBill[][] } | null>(null);
  const [checking, setChecking] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [filed, setFiled] = useState<{ claims: number; bills: number; total: number }>({ claims: 0, bills: 0, total: 0 });
  const [groupTitle, setGroupTitle] = useState("");
  const [groupOpen, setGroupOpen] = useState(false);

  const max = options.limits.maxBillsPerUpload;
  const blocker = intakeBlocker(options);
  useLeaveGuard(bills.length > 0);

  const problems = useMemo(() => {
    const out: Record<string, BillProblems> = {};
    for (const b of bills) out[b.key] = { ...billProblems(b, options), ...serverErrors[b.key] };
    return out;
  }, [bills, options, serverErrors]);
  const problemsOf = (b: DraftBill): BillProblems => problems[b.key] ?? {};
  const badRows = bills.filter((b) => hasProblems(problemsOf(b))).length;
  const busy = receiptsBusy(bills);
  const total = sumAmounts(bills.map((b) => Math.max(parseAmountInput(b.amount) || 0, 0)));
  const groups = groupBills(bills);
  const visible = onlyProblems ? bills.filter((b) => hasProblems(problemsOf(b))) : bills;

  const clearServerError = (key: string, fields: string[]) => {
    if (!serverErrors[key]) return;
    const next = { ...serverErrors[key] };
    for (const f of fields) delete next[f as BillField];
    setServerErrors((all) => ({ ...all, [key]: next }));
  };

  const edit = (key: string, patch: Partial<DraftBill>) => {
    drafts.updateBill(key, patch);
    clearServerError(key, Object.keys(patch));
  };

  async function onTemplate() {
    setTemplating(true);
    try {
      await downloadExpenseTemplate(options.categories, max);
    } catch {
      toast.error("Could not build the template.");
    } finally {
      setTemplating(false);
    }
  }

  async function onFile(file: File) {
    if (bills.length && !window.confirm(`Replace the ${bills.length} row${bills.length === 1 ? "" : "s"} in the preview with ${file.name}?`)) return;
    setParsing(true);
    setParseError(null);
    try {
      const parsed = await parseExpenseFile(file, options.categories);
      if (!parsed.rows.length) throw new Error("No expense rows found. Fill one row per bill below the header row.");
      if (parsed.rows.length > max) {
        throw new Error(`That file has ${parsed.rows.length} expense rows. Upload at most ${max} at a time — split it into smaller files.`);
      }
      const next = parsed.rows.map((r) =>
        newBill({
          row: r.row,
          claim: r.claim,
          date: r.date,
          category: r.category,
          amount: r.amount,
          vendor: r.vendor,
          billNumber: r.billNumber,
          description: r.description,
          receipts: [
            ...r.images.map((img) => drafts.fileReceipt(img.blob, img.name, "embedded")),
            ...r.urls.map((u) => drafts.urlReceipt(u)),
          ],
        }),
      );
      drafts.replaceBills(next);
      setNotes(parsed.notes);
      setFileName(file.name);
      setServerErrors({});
      setTopErrors([]);
      setOnlyProblems(false);
      const receiptCount = next.reduce((n, b) => n + b.receipts.length, 0);
      toast.success(
        `Read ${next.length} row${next.length === 1 ? "" : "s"}` +
          (receiptCount ? ` · fetching ${receiptCount} receipt${receiptCount === 1 ? "" : "s"}` : ""),
      );
    } catch (err) {
      setParseError(err instanceof Error ? err.message : "Couldn't read that file.");
    } finally {
      setParsing(false);
    }
  }

  const request = (g: DraftBill[][]): ClaimsRequest => ({
    source: "bulk",
    claims: g.map((group) => ({ title: group[0]?.claim.trim() ?? "", items: group.map(toBillInput) })),
  });

  const showServerErrors = (errors: IntakeIssue[], g: DraftBill[][]) => {
    const byBill: Record<string, BillProblems> = {};
    const top: string[] = [];
    for (const e of errors) {
      const bill = e.claim === null || e.item === null ? undefined : g[e.claim]?.[e.item];
      if (!bill) {
        top.push(e.message);
        continue;
      }
      const field = (e.field ?? "description") as BillField;
      byBill[bill.key] = { ...byBill[bill.key], [field]: e.message };
    }
    setServerErrors(byBill);
    setTopErrors(top);
    if (Object.keys(byBill).length) setOnlyProblems(true);
  };

  async function onReview() {
    if (busy) {
      toast.info(`${busy} receipt${busy === 1 ? " is" : "s are"} still uploading — submit once they finish.`);
      return;
    }
    if (badRows) {
      setOnlyProblems(true);
      toast.error(`${badRows} row${badRows === 1 ? " needs" : "s need"} fixing first.`);
      return;
    }
    const g = groupBills(bills);
    setChecking(true);
    try {
      const result = await validateClaims(request(g));
      if (!result.ok) return showServerErrors(result.errors, g);
      setServerErrors({});
      setTopErrors([]);
      setReview({ result, groups: g });
    } catch (err) {
      toast.error(apiErrorMessage(err, "Could not check the rows."));
    } finally {
      setChecking(false);
    }
  }

  async function onSubmit() {
    if (!review) return;
    const g = review.groups;
    setSubmitting(true);
    try {
      const result = await submitClaims(request(g));
      const createdKeys = new Set(result.created.flatMap((c) => (g[c.claim] ?? []).map((b) => b.key)));
      const filedBills = result.created.reduce((n, c) => n + (g[c.claim]?.length ?? 0), 0);
      const filedTotal = sumAmounts(result.created.map((c) => Number(c.total) || 0));
      setFiled((f) => ({ claims: f.claims + result.created.length, bills: f.bills + filedBills, total: sumAmounts([f.total, filedTotal]) }));
      drafts.replaceBills(bills.filter((b) => !createdKeys.has(b.key)));
      setReview(null);
      if (result.created.length) queryClient.invalidateQueries({ queryKey: ["expenses"] });
      if (result.failed.length) {
        setTopErrors([`${result.failed.length} claim${result.failed.length === 1 ? "" : "s"} couldn't be saved. They're still below — submit again.`]);
        toast.error(`${result.created.length} filed, ${result.failed.length} failed.`);
      } else {
        toast.success(`${result.created.length} claim${result.created.length === 1 ? "" : "s"} submitted for approval`);
      }
    } catch (err) {
      const data = axios.isAxiosError(err) ? (err.response?.data as { errors?: IntakeIssue[] } | undefined) : undefined;
      if (data?.errors?.length) {
        setReview(null);
        showServerErrors(data.errors, g);
      }
      toast.error(apiErrorMessage(err, "Could not submit."));
    } finally {
      setSubmitting(false);
    }
  }

  function startOver() {
    if (bills.length && !window.confirm("Clear all rows from the preview?")) return;
    drafts.replaceBills([]);
    setFileName(null);
    setNotes([]);
    setParseError(null);
    setServerErrors({});
    setTopErrors([]);
    setOnlyProblems(false);
  }

  // In sheet order, so they read top to bottom like the table.
  const warnings: ReviewWarning[] = review
    ? review.result.warnings
        .map((w) => {
          const bill = w.claim !== null && w.item !== null ? review.groups[w.claim]?.[w.item] : undefined;
          const index = bill ? bills.indexOf(bill) : -1;
          return { index, label: bill ? rowLabel(bill, index) : "Upload", message: w.message };
        })
        .sort((a, b) => a.index - b.index)
    : [];

  const dropzone = (
    <div
      role="button"
      tabIndex={0}
      onClick={() => fileInput.current?.click()}
      onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && fileInput.current?.click()}
      onDragOver={(e) => {
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragging(false);
        const file = e.dataTransfer.files?.[0];
        if (file) onFile(file);
      }}
      className={cn(
        "flex cursor-pointer flex-col items-center justify-center gap-2 rounded-lg border border-dashed px-4 py-8 text-center transition-colors",
        "hover:border-primary/60 hover:bg-primary/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        dragging ? "border-primary bg-primary/5" : "border-border bg-muted/20",
      )}
    >
      {parsing ? <Loader2 className="h-6 w-6 animate-spin text-primary" /> : <Upload className="h-6 w-6 text-muted-foreground" />}
      <p className="text-sm">
        {parsing ? "Reading the file…" : <><span className="font-medium text-primary">Choose the filled-in file</span> or drop it here</>}
      </p>
      <p className="text-xs text-muted-foreground">.xlsx or .csv · up to {max} rows</p>
    </div>
  );

  return (
    <div className="space-y-4">
      <input
        ref={fileInput}
        type="file"
        accept=".xlsx,.xlsm,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) onFile(file);
          e.target.value = "";
        }}
      />

      {blocker ? (
        <div className="flex items-start gap-2 rounded-lg border border-warning/40 bg-warning/5 px-4 py-3 text-sm">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
          <span>{blocker}</span>
        </div>
      ) : null}

      {filed.claims > 0 ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-success/30 bg-success/5 px-4 py-3">
          <p className="flex items-center gap-2 text-sm">
            <CheckCircle2 className="h-4 w-4 text-success" />
            <span>
              <span className="font-medium">{filed.claims} claim{filed.claims === 1 ? "" : "s"}</span> ({filed.bills} bill
              {filed.bills === 1 ? "" : "s"}, {formatCurrency(filed.total)}) submitted for approval.
            </span>
          </p>
          <Button asChild size="sm" variant="outline">
            <Link href={myExpensesHref}>
              <Receipt className="h-4 w-4" /> View my expenses
            </Link>
          </Button>
        </div>
      ) : null}

      {bills.length === 0 ? (
        <div className="grid gap-4 md:grid-cols-2">
          <div className="rounded-xl border border-border bg-card p-5">
            <p className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">Step 1</p>
            <p className="mt-1 font-semibold">Download the template</p>
            <p className="mt-2 text-sm text-muted-foreground">
              One row per bill: date, category, amount and what it was for. Vendor, bill number and a claim title are
              optional. The Category column has a dropdown of your workspace&apos;s categories.
            </p>
            <ul className="mt-3 space-y-1.5 text-xs text-muted-foreground">
              <li>• <span className="text-foreground">Receipt as a link</span>: paste a Google Drive, Dropbox or any public link to the bill.</li>
              <li>• <span className="text-foreground">Receipt as a picture</span>: insert the photo over the row&apos;s Receipt cell.</li>
              <li>• <span className="text-foreground">Or neither</span>: attach files in the preview after uploading.</li>
              <li>• Rows with the same claim title are filed together as one claim.</li>
            </ul>
            <Button className="mt-4" variant="outline" onClick={onTemplate} disabled={templating || !options.categories.length}>
              {templating ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
              Download Excel template
            </Button>
          </div>
          <div className="rounded-xl border border-border bg-card p-5">
            <p className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">Step 2</p>
            <p className="mt-1 font-semibold">Upload it and check the preview</p>
            <p className="mb-4 mt-2 text-sm text-muted-foreground">
              Nothing is filed until you press Submit. Every row can be edited in the preview, and receipts behind links
              are downloaded and stored with your claim.
            </p>
            {dropzone}
            {parseError ? <p className="mt-3 text-xs text-destructive">{parseError}</p> : null}
            <button
              type="button"
              className="mt-3 text-xs font-medium text-primary hover:underline"
              onClick={() => {
                drafts.addBill({ date: options.today });
                setFileName(null);
              }}
            >
              or type the rows in here instead
            </button>
          </div>
        </div>
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card px-4 py-3">
            <div className="flex min-w-0 items-center gap-2 text-sm">
              <FileSpreadsheet className="h-4 w-4 shrink-0 text-primary" />
              <span className="truncate font-medium">{fileName ?? "Typed in"}</span>
              <span className="text-muted-foreground">
                · {bills.length} row{bills.length === 1 ? "" : "s"} · {groups.length} claim{groups.length === 1 ? "" : "s"} · {formatCurrency(total)}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button size="sm" variant="ghost" onClick={() => fileInput.current?.click()} disabled={parsing}>
                {parsing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />} Replace file
              </Button>
              <Button size="sm" variant="ghost" onClick={onTemplate} disabled={templating}>
                <Download className="h-3.5 w-3.5" /> Template
              </Button>
              <Button size="sm" variant="ghost" onClick={startOver}>
                <RotateCcw className="h-3.5 w-3.5" /> Start over
              </Button>
            </div>
          </div>

          {parseError ? <p className="text-xs text-destructive">{parseError}</p> : null}

          {notes.length ? (
            <div className="rounded-lg border border-warning/40 bg-warning/5 px-4 py-3 text-xs">
              <div className="flex items-start justify-between gap-3">
                <ul className="space-y-1">
                  {notes.slice(0, 8).map((n, i) => (
                    <li key={i}>{n}</li>
                  ))}
                  {notes.length > 8 ? <li className="text-muted-foreground">…and {notes.length - 8} more.</li> : null}
                </ul>
                <button type="button" aria-label="Dismiss" onClick={() => setNotes([])} className="text-muted-foreground hover:text-foreground">
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          ) : null}

          <div className="flex flex-wrap items-center gap-2">
            <Popover open={groupOpen} onOpenChange={setGroupOpen}>
              <PopoverTrigger asChild>
                <Button size="sm" variant="outline">
                  <Layers className="h-3.5 w-3.5" /> Group into claims
                </Button>
              </PopoverTrigger>
              <PopoverContent align="start" className="w-80 space-y-3 p-3">
                <p className="text-xs text-muted-foreground">
                  File every row together as one claim, or each row as its own claim. You can also set the claim title row by row.
                </p>
                <div className="flex gap-2">
                  <Input
                    value={groupTitle}
                    onChange={(e) => setGroupTitle(e.target.value)}
                    placeholder="e.g. November expenses"
                    maxLength={120}
                    className="h-8 text-xs"
                  />
                  <Button
                    size="sm"
                    disabled={!groupTitle.trim()}
                    onClick={() => {
                      drafts.replaceBills(bills.map((b) => ({ ...b, claim: groupTitle.trim() })));
                      setGroupOpen(false);
                    }}
                  >
                    One claim
                  </Button>
                </div>
                <Button
                  size="sm"
                  variant="secondary"
                  className="w-full"
                  onClick={() => {
                    drafts.replaceBills(bills.map((b) => ({ ...b, claim: "" })));
                    setGroupOpen(false);
                  }}
                >
                  One claim per row
                </Button>
              </PopoverContent>
            </Popover>
            <Button size="sm" variant="outline" onClick={() => drafts.addBill({ date: options.today })} disabled={bills.length >= max}>
              <Plus className="h-3.5 w-3.5" /> Add row
            </Button>
            <Button
              size="sm"
              variant={onlyProblems ? "secondary" : "ghost"}
              onClick={() => setOnlyProblems((v) => !v)}
              disabled={!badRows && !onlyProblems}
            >
              <Filter className="h-3.5 w-3.5" />
              {onlyProblems ? "Show all rows" : `Only rows to fix${badRows ? ` (${badRows})` : ""}`}
            </Button>
            <div className="ml-auto flex items-center gap-3">
              {badRows ? (
                <span className="text-xs text-destructive">
                  {badRows} row{badRows === 1 ? "" : "s"} to fix
                </span>
              ) : busy ? null : (
                <span className="text-xs text-success">All rows look good</span>
              )}
              <Button size="sm" onClick={onReview} disabled={!!blocker || checking || submitting || !bills.length}>
                {checking || busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
                {busy ? `Uploading ${busy} receipt${busy === 1 ? "" : "s"}…` : checking ? "Checking…" : `Review & submit ${groups.length} claim${groups.length === 1 ? "" : "s"}`}
              </Button>
            </div>
          </div>

          {topErrors.length ? (
            <ul className="space-y-1 rounded-lg border border-destructive/30 bg-destructive/5 px-4 py-2 text-xs text-destructive">
              {topErrors.map((m, i) => (
                <li key={i}>{m}</li>
              ))}
            </ul>
          ) : null}

          <div className="overflow-x-auto rounded-xl border border-border bg-card">
            <table className="w-full min-w-[1500px] text-xs">
              <thead className="bg-muted/40 text-[11px] uppercase tracking-wider text-muted-foreground">
                <tr>
                  <th className="w-12 px-2 py-2 text-left font-medium">Row</th>
                  <th className="w-40 px-2 py-2 text-left font-medium">Claim title</th>
                  <th className="w-36 px-2 py-2 text-left font-medium">Date *</th>
                  <th className="w-52 px-2 py-2 text-left font-medium">Category *</th>
                  <th className="w-28 px-2 py-2 text-left font-medium">Amount ₹ *</th>
                  <th className="min-w-[240px] px-2 py-2 text-left font-medium">Description *</th>
                  <th className="w-64 px-2 py-2 text-left font-medium">Receipts</th>
                  <th className="w-36 px-2 py-2 text-left font-medium">Vendor</th>
                  <th className="w-28 px-2 py-2 text-left font-medium">Bill no.</th>
                  <th className="w-10 px-2 py-2" />
                </tr>
              </thead>
              <tbody>
                {visible.map((b) => {
                  const p = problemsOf(b);
                  const issues = Object.entries(p) as [BillField, string][];
                  const bad = (f: BillField) => (p[f] ? invalidRing : "");
                  return (
                    <BulkRow
                      key={b.key}
                      bill={b}
                      index={bills.indexOf(b)}
                      issues={issues}
                      bad={bad}
                      options={options}
                      onEdit={(patch) => edit(b.key, patch)}
                      onRemove={() => drafts.removeBill(b.key)}
                      onAddFiles={(files) => {
                        drafts.addFiles(b.key, files);
                        clearServerError(b.key, ["files"]);
                      }}
                      onAddUrl={(url) => {
                        drafts.addUrl(b.key, url);
                        clearServerError(b.key, ["files"]);
                      }}
                      onRemoveReceipt={(key) => drafts.removeReceipt(b.key, key)}
                      onRetryReceipt={drafts.retryReceipt}
                    />
                  );
                })}
                {!visible.length ? (
                  <tr>
                    <td colSpan={10} className="px-4 py-8 text-center text-muted-foreground">
                      Nothing left to fix.
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
        </>
      )}

      <ReviewDialog
        open={!!review}
        onOpenChange={(o) => !o && setReview(null)}
        claims={review?.result.claims ?? []}
        warnings={warnings}
        approver={review?.result.approver ?? options.approver}
        submitting={submitting}
        onConfirm={onSubmit}
      />
    </div>
  );
}

function BulkRow({
  bill,
  index,
  issues,
  bad,
  options,
  onEdit,
  onRemove,
  onAddFiles,
  onAddUrl,
  onRemoveReceipt,
  onRetryReceipt,
}: {
  bill: DraftBill;
  index: number;
  issues: [BillField, string][];
  bad: (f: BillField) => string;
  options: IntakeOptions;
  onEdit: (patch: Partial<DraftBill>) => void;
  onRemove: () => void;
  onAddFiles: (files: File[]) => void;
  onAddUrl: (url: string) => void;
  onRemoveReceipt: (key: string) => void;
  onRetryReceipt: (key: string) => void;
}) {
  const cell = "h-8 text-xs";
  return (
    <>
      <tr className={cn("border-t border-border align-top", issues.length && "bg-destructive/[0.03]")}>
        <td className="px-2 py-2 pt-3.5 font-mono text-[11px] text-muted-foreground" title={bill.row ? `Row ${bill.row} of the sheet` : "Added here"}>
          {bill.row ?? `+${index + 1}`}
        </td>
        <td className="px-2 py-2">
          <Input className={cell} value={bill.claim} maxLength={120} onChange={(e) => onEdit({ claim: e.target.value })} placeholder="Own claim" aria-label="Claim title" />
        </td>
        <td className="px-2 py-2">
          <Input type="date" className={cn(cell, bad("date"))} max={options.today} value={bill.date} onChange={(e) => onEdit({ date: e.target.value })} aria-label="Bill date" />
        </td>
        <td className="px-2 py-2">
          <CategorySelect compact value={bill.category} categories={options.categories} onChange={(category) => onEdit({ category })} invalid={!!bad("category")} />
        </td>
        <td className="px-2 py-2">
          <Input className={cn(cell, "tabular-nums", bad("amount"))} inputMode="decimal" value={bill.amount} onChange={(e) => onEdit({ amount: e.target.value })} placeholder="0.00" aria-label="Amount" />
        </td>
        <td className="px-2 py-2">
          <Input
            className={cn(cell, bad("description"))}
            value={bill.description}
            maxLength={options.limits.maxDescription}
            onChange={(e) => onEdit({ description: e.target.value })}
            placeholder="What it was for"
            title={bill.description}
            aria-label="Description"
          />
        </td>
        <td className="px-2 py-1.5">
          <ReceiptField
            compact
            receipts={bill.receipts}
            onAddFiles={onAddFiles}
            onAddUrl={onAddUrl}
            onRemove={onRemoveReceipt}
            onRetry={onRetryReceipt}
            invalid={!!bad("files")}
            maxFileMb={options.limits.maxFileMb}
          />
        </td>
        <td className="px-2 py-2">
          <Input className={cell} value={bill.vendor} maxLength={120} onChange={(e) => onEdit({ vendor: e.target.value })} aria-label="Vendor" />
        </td>
        <td className="px-2 py-2">
          <Input className={cell} value={bill.billNumber} maxLength={40} onChange={(e) => onEdit({ billNumber: e.target.value })} aria-label="Bill number" />
        </td>
        <td className="px-1 py-2">
          <Button type="button" variant="ghost" size="icon-sm" aria-label="Remove row" onClick={onRemove}>
            <Trash2 className="h-3.5 w-3.5 text-muted-foreground" />
          </Button>
        </td>
      </tr>
      {issues.length ? (
        <tr className="bg-destructive/[0.03]">
          <td />
          <td colSpan={9} className="px-2 pb-2 text-[11px] text-destructive">
            {issues.map(([f, m]) => `${FIELD_LABELS[f]}: ${m}`).join("  ·  ")}
          </td>
        </tr>
      ) : null}
    </>
  );
}
