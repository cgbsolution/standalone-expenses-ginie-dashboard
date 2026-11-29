import type { BillInput, IntakeCategory, IntakeOptions, StoredReceipt } from "@/lib/api/expense-intake";

/**
 * A bill being filled in — on the form, or one row of a bulk upload — and the
 * receipts attached to it. Receipts upload as soon as they're added, so by the
 * time someone presses Submit each one is already a stored file reference.
 */

export type ReceiptStatus = "queued" | "uploading" | "done" | "error";

export interface DraftReceipt {
  key: string;
  name: string;
  status: ReceiptStatus;
  /** Where it came from: picked/dropped, a link, or a picture inside the spreadsheet. */
  source: "file" | "url" | "embedded";
  /** The bytes, until uploaded (file / embedded). */
  blob?: Blob;
  /** The link to fetch (url). */
  url?: string;
  /** Local object URL for an image picked from disk — instant thumbnail. */
  localPreview?: string;
  /** Signed link from the server after upload. Expires after an hour. */
  previewUrl?: string | null;
  stored?: StoredReceipt;
  error?: string;
  progress?: number;
}

export interface DraftBill {
  key: string;
  /** Spreadsheet row it came from (bulk upload). */
  row?: number;
  /** Bulk upload only: bills sharing a claim title are filed as one claim. */
  claim: string;
  date: string;
  category: string;
  amount: string;
  vendor: string;
  billNumber: string;
  description: string;
  receipts: DraftReceipt[];
}

export type BillField = "date" | "category" | "amount" | "description" | "files" | "vendor" | "billNumber";
export type BillProblems = Partial<Record<BillField, string>>;

let counter = 0;
export function draftKey(prefix = "k"): string {
  counter += 1;
  return `${prefix}${Date.now().toString(36)}${counter.toString(36)}`;
}

export function newBill(partial: Partial<DraftBill> = {}): DraftBill {
  return {
    key: draftKey("b"),
    claim: "",
    date: "",
    category: "",
    amount: "",
    vendor: "",
    billNumber: "",
    description: "",
    receipts: [],
    ...partial,
  };
}

export const ACCEPTED_EXTENSIONS = [".pdf", ".jpg", ".jpeg", ".png"];
export const ACCEPT_ATTR = "application/pdf,image/jpeg,image/png,.pdf,.jpg,.jpeg,.png";

/** Why this file can't be attached, before spending an upload on it. */
export function fileProblem(file: { name: string; type?: string; size: number }, maxFileMb: number): string | null {
  const name = file.name.toLowerCase();
  if (/\.(heic|heif)$/.test(name) || /hei[cf]/.test(file.type ?? "")) {
    return "iPhone HEIC photos can't be attached. Export it as JPG (or set Camera → Formats → Most Compatible).";
  }
  const typeOk = ["application/pdf", "image/jpeg", "image/png"].includes(file.type ?? "");
  const extOk = ACCEPTED_EXTENSIONS.some((ext) => name.endsWith(ext));
  if (!typeOk && !extOk) return "Only PDF, JPG and PNG files can be attached.";
  if (file.size > maxFileMb * 1024 * 1024) return `Larger than ${maxFileMb} MB. Compress it or use a smaller scan.`;
  return null;
}

export function isImageReceipt(r: DraftReceipt): boolean {
  const type = r.stored?.content_type ?? r.blob?.type ?? "";
  if (type) return type.startsWith("image/");
  return /\.(png|jpe?g)$/i.test(r.name);
}

export function parseAmountInput(value: string): number {
  const text = String(value ?? "").replace(/[₹,\s]/g, "").replace(/^(rs\.?|inr)/i, "");
  return text === "" ? NaN : Number(text);
}

export function findCategory(categories: IntakeCategory[], name: string): IntakeCategory | undefined {
  const wanted = name.trim().toLowerCase();
  const norm = wanted.toUpperCase().replace(/[^A-Z0-9]/g, "");
  return categories.find((c) => c.name.toLowerCase() === wanted || c.normalized === norm);
}

function validIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

/** Whether anything has been typed or attached — an untouched bill is skipped, not an error. */
export function billIsBlank(b: DraftBill): boolean {
  return (
    !b.date && !b.category && !b.amount.trim() && !b.vendor.trim() && !b.billNumber.trim() &&
    !b.description.trim() && b.receipts.length === 0
  );
}

/** The same checks the server makes, for instant feedback. The server still decides. */
export function billProblems(b: DraftBill, options: IntakeOptions): BillProblems {
  const p: BillProblems = {};
  if (!b.date) p.date = "Enter the bill date.";
  else if (!validIsoDate(b.date)) p.date = "Enter a real date.";
  else if (b.date > options.today) p.date = "The bill date can't be in the future.";

  const category = b.category ? findCategory(options.categories, b.category) : undefined;
  if (!b.category) p.category = "Choose a category.";
  else if (!category) p.category = `"${b.category}" isn't one of your workspace's categories.`;

  const amount = parseAmountInput(b.amount);
  if (!b.amount.trim()) p.amount = "Enter the amount.";
  else if (!Number.isFinite(amount)) p.amount = "Enter a number, like 1250.50.";
  else if (amount <= 0) p.amount = "The amount must be more than zero.";

  if (!b.description.trim()) p.description = "Say what the expense was for.";
  else if (b.description.trim().length > options.limits.maxDescription) {
    p.description = `Keep it under ${options.limits.maxDescription} characters.`;
  }

  const failed = b.receipts.find((r) => r.status === "error");
  const ready = b.receipts.filter((r) => r.status === "done").length;
  const pending = b.receipts.some((r) => r.status === "queued" || r.status === "uploading");
  if (failed) p.files = `${failed.name}: ${failed.error ?? "didn't upload"} Retry it or remove it.`;
  else if (b.receipts.length > options.limits.maxFilesPerBill) p.files = `Attach at most ${options.limits.maxFilesPerBill} files.`;
  else if (category?.requiresBill && !ready && !pending) p.files = `A receipt is required for ${category.name}.`;
  return p;
}

export function hasProblems(p: BillProblems): boolean {
  return Object.keys(p).length > 0;
}

export function receiptsBusy(bills: DraftBill[]): number {
  return bills.reduce((n, b) => n + b.receipts.filter((r) => r.status === "queued" || r.status === "uploading").length, 0);
}

export function toBillInput(b: DraftBill): BillInput {
  return {
    date: b.date,
    category: b.category,
    amount: b.amount.trim(),
    vendor: b.vendor.trim(),
    billNumber: b.billNumber.trim(),
    description: b.description.trim(),
    files: b.receipts.filter((r) => r.status === "done" && r.stored).map((r) => ({ blob_url: r.stored!.blob_url })),
  };
}

/** What will actually be reimbursed for this bill, after the grade's limit. */
export function claimableAmount(b: DraftBill, options: IntakeOptions): number {
  const amount = parseAmountInput(b.amount);
  if (!Number.isFinite(amount) || amount <= 0) return 0;
  const category = findCategory(options.categories, b.category);
  const cap = category ? options.caps[category.normalized] : undefined;
  if (!cap || cap.isActuals) return amount;
  return Math.min(amount, cap.cap);
}

export function sumAmounts(values: number[]): number {
  return values.reduce((s, v) => s + Math.round(v * 100), 0) / 100;
}
