import apiClient from "./client";

/**
 * Filing expenses from the dashboard — the form and the Excel bulk upload.
 * Backend: expenses-backend routes/expenseIntake.js. The server decides who
 * submits, who approves, which categories and limits apply; the client only
 * sends what was typed and which uploaded receipts go with each bill.
 */

export interface IntakeCategory {
  name: string;
  normalized: string;
  requiresBill: boolean;
  glCode: string;
  /** The catch-all for any other local bill (water, electricity, courier…): "Other" in the chatbot. */
  manualEntry?: boolean;
  /** Other words for it, lower-case ("local bill", "water bill"): the chatbot's synonyms. */
  aliases?: string[];
}

export interface IntakeOptions {
  categories: IntakeCategory[];
  /** Per-category limit for the caller's grade, keyed by `normalized`. */
  caps: Record<string, { cap: number; isActuals: boolean }>;
  grade: string;
  approver: { email: string; name: string } | null;
  approverError: string | null;
  storageReady: boolean;
  limits: {
    maxFileMb: number;
    maxFilesPerBill: number;
    maxBillsPerUpload: number;
    maxDescription: number;
    acceptedTypes: string[];
  };
  /** The server's today (IST), YYYY-MM-DD — no bill may be dated after it. */
  today: string;
}

/** A receipt in private storage, as the server recorded it. */
export interface StoredReceipt {
  blob_url: string;
  filename: string;
  content_type: string;
  size_bytes: number;
  sha256: string;
}

export interface UploadedReceipt {
  file: StoredReceipt;
  /** Short-lived signed link for showing it; null if signing failed. */
  previewUrl: string | null;
  sourceUrl?: string;
}

export interface BillInput {
  date: string;
  category: string;
  amount: string | number;
  vendor?: string;
  billNumber?: string;
  description: string;
  files: { blob_url: string }[];
}

export interface ClaimInput {
  title?: string;
  items: BillInput[];
}

export interface ClaimsRequest {
  source: "form" | "bulk";
  claims: ClaimInput[];
}

/** claim / item index into the request; null = about the whole request. */
export interface IntakeIssue {
  claim: number | null;
  item: number | null;
  field?: string;
  kind?: "over_cap" | "duplicate_file" | "duplicate_bill";
  message: string;
}

export interface ClaimSummary {
  title: string;
  bills: number;
  total: number;
  claimTotal: number;
}

export interface ValidateResult {
  ok: boolean;
  errors: IntakeIssue[];
  warnings: IntakeIssue[];
  claims: ClaimSummary[];
  approver: { email: string; name: string } | null;
}

export interface SubmitResult {
  created: { claim: number; id: string; title: string; total: number }[];
  failed: { claim: number; error: string }[];
  warnings: IntakeIssue[];
}

export async function getIntakeOptions(): Promise<IntakeOptions> {
  const { data } = await apiClient.get<IntakeOptions>("/expense-intake/options");
  return data;
}

export async function uploadReceipt(
  file: Blob,
  name: string,
  onProgress?: (fraction: number) => void,
): Promise<UploadedReceipt> {
  const form = new FormData();
  form.append("file", file, name);
  const { data } = await apiClient.post<UploadedReceipt>("/expense-intake/receipts", form, {
    headers: { "Content-Type": "multipart/form-data" },
    timeout: 120_000,
    onUploadProgress: (e) => {
      if (onProgress && e.total) onProgress(e.loaded / e.total);
    },
  });
  return data;
}

/** The server downloads the file behind a public link and stores it. */
export async function uploadReceiptFromUrl(url: string): Promise<UploadedReceipt> {
  const { data } = await apiClient.post<UploadedReceipt>(
    "/expense-intake/receipts/from-url",
    { url },
    { timeout: 60_000 },
  );
  return data;
}

export async function validateClaims(body: ClaimsRequest): Promise<ValidateResult> {
  const { data } = await apiClient.post<ValidateResult>("/expense-intake/validate", body, { timeout: 60_000 });
  return data;
}

/** 422 → `err.response.data.errors` lists what to fix; nothing was filed. */
export async function submitClaims(body: ClaimsRequest): Promise<SubmitResult> {
  const { data } = await apiClient.post<SubmitResult>("/expense-intake/submit", body, { timeout: 120_000 });
  return data;
}

/** A fresh signed link for a stored receipt (the uploader may open it before filing). */
export async function signReceipt(blobUrl: string): Promise<string> {
  const { data } = await apiClient.get<{ url: string }>("/storage/sign", { params: { path: blobUrl } });
  return data.url;
}
