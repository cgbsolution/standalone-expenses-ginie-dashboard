import type { Workbook, Worksheet, CellValue } from "exceljs";
import { parseCsv } from "@/lib/csv";
import type { IntakeCategory } from "@/lib/api/expense-intake";
import { findCategory, parseAmountInput } from "./drafts";

/**
 * The bulk-upload spreadsheet: the template people download, and reading it
 * back. Reading is forgiving — headers are matched loosely, dates come in any
 * common form, and a receipt can be a link (typed, a hyperlink, or an
 * =IMAGE()/=HYPERLINK() formula) or a picture inserted over the row.
 */

export type SheetField = "date" | "category" | "amount" | "description" | "vendor" | "billNumber" | "receipt" | "claim";

export const TEMPLATE_COLUMNS: { key: SheetField; header: string; width: number; note?: string }[] = [
  { key: "date", header: "Date *", width: 15, note: "The date on the bill, e.g. 15-Nov-2026." },
  { key: "category", header: "Category *", width: 32, note: "Pick one of your workspace's categories from the list." },
  { key: "amount", header: "Amount (₹) *", width: 15, note: "The bill total, in rupees. Numbers only." },
  { key: "description", header: "Description *", width: 44, note: "What it was for. Your approver reads this." },
  { key: "vendor", header: "Vendor / merchant", width: 26 },
  { key: "billNumber", header: "Bill / invoice no.", width: 20, note: "Leave blank if the bill has none; one is generated." },
  {
    key: "receipt",
    header: "Receipt link or picture",
    width: 46,
    note:
      "Paste a link to the bill (Google Drive, Dropbox or any public link; separate several with commas), " +
      "or insert a photo of the bill over this cell: Insert → Pictures → Place over Cells. " +
      "You can also attach receipts in the preview after uploading.",
  },
  {
    key: "claim",
    header: "Claim title (optional)",
    width: 28,
    note: "Rows with the same title are filed together as one claim. Leave blank to file each row as its own claim.",
  },
];

const ALIASES: Record<string, SheetField> = {
  date: "date", billdate: "date", invoicedate: "date", expensedate: "date", dateofexpense: "date",
  transactiondate: "date", receiptdate: "date",
  category: "category", expensetype: "category", type: "category", expensecategory: "category", head: "category",
  expensehead: "category",
  amount: "amount", total: "amount", billamount: "amount", invoiceamount: "amount", value: "amount", cost: "amount",
  description: "description", narration: "description", purpose: "description", details: "description",
  notes: "description", remarks: "description", whatwasitfor: "description", particulars: "description",
  vendor: "vendor", vendormerchant: "vendor", merchant: "vendor", vendorname: "vendor", payee: "vendor",
  shop: "vendor", supplier: "vendor", merchantname: "vendor",
  billinvoiceno: "billNumber", billno: "billNumber", billnumber: "billNumber", invoiceno: "billNumber",
  invoicenumber: "billNumber", receiptno: "billNumber", receiptnumber: "billNumber", billinvoicenumber: "billNumber",
  referenceno: "billNumber",
  receiptlinkorpicture: "receipt", receipt: "receipt", receipts: "receipt", receipturl: "receipt",
  receiptlink: "receipt", billimage: "receipt", image: "receipt", imageurl: "receipt", link: "receipt", url: "receipt",
  attachment: "receipt", attachments: "receipt", billurl: "receipt", billlink: "receipt", file: "receipt",
  photo: "receipt", receiptimage: "receipt",
  claimtitle: "claim", claim: "claim", title: "claim", report: "claim", group: "claim", claimname: "claim",
};

export function headerField(text: string): SheetField | null {
  const n = String(text ?? "").toLowerCase().replace(/\(optional\)/g, "").replace(/[^a-z0-9]/g, "");
  if (!n) return null;
  if (ALIASES[n]) return ALIASES[n];
  if (n.startsWith("amount")) return "amount";
  if (n.startsWith("receipt") && !n.includes("no") && !n.includes("number")) return "receipt";
  if (n.startsWith("date")) return "date";
  return null;
}

export interface ParsedRow {
  /** Row number in the sheet (1-based, as Excel shows it). */
  row: number;
  date: string;
  category: string;
  amount: string;
  description: string;
  vendor: string;
  billNumber: string;
  claim: string;
  urls: string[];
  images: { blob: Blob; name: string }[];
}

export interface ParsedSheet {
  rows: ParsedRow[];
  /** Things worth telling the person (unreadable dates, pictures with no row…). */
  notes: string[];
  sheetName: string;
}

// ── Dates ────────────────────────────────────────────────────────────────────

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
};

function isoDate(y: number, m: number, d: number): string {
  if (!y || !m || !d || m > 12 || d > 31) return "";
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return "";
  return date.toISOString().slice(0, 10);
}

const fullYear = (y = "") => (y.length === 2 ? 2000 + Number(y) : Number(y));
const monthNumber = (name = "") => MONTHS[name.slice(0, 3).toLowerCase()] ?? 0;

/** An Excel serial day number → YYYY-MM-DD. */
export function fromExcelSerial(serial: number): string {
  if (!Number.isFinite(serial) || serial < 20000 || serial > 80000) return "";
  const d = new Date(Math.round((Math.floor(serial) - 25569) * 86400000));
  return d.toISOString().slice(0, 10);
}

/**
 * Most ways a date gets typed. Numeric dates are read day-first (15/11/2026),
 * as written in India, unless only month-first makes sense (11/15/2026).
 */
export function parseDateText(raw: string): string {
  const s = String(raw ?? "").trim().replace(/\s+/g, " ");
  if (!s) return "";
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T ].*)?$/.exec(s);
  if (m) return isoDate(Number(m[1]), Number(m[2]), Number(m[3]));
  m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})(?: .*)?$/.exec(s);
  if (m) {
    let d = Number(m[1]);
    let mo = Number(m[2]);
    if (mo > 12 && d <= 12) [d, mo] = [mo, d];
    return isoDate(fullYear(m[3]), mo, d);
  }
  m = /^(\d{1,2})(?:st|nd|rd|th)?[ \-/.]*([A-Za-z]{3,9})\.?[ \-/.,]*(\d{2}|\d{4})$/.exec(s);
  if (m) return isoDate(fullYear(m[3]), monthNumber(m[2]), Number(m[1]));
  m = /^([A-Za-z]{3,9})\.?[ \-/.]*(\d{1,2})(?:st|nd|rd|th)?[ ,\-/.]*(\d{2}|\d{4})$/.exec(s);
  if (m) return isoDate(fullYear(m[3]), monthNumber(m[1]), Number(m[2]));
  if (/^\d{5}(\.\d+)?$/.test(s)) return fromExcelSerial(Number(s));
  return "";
}

function dateFromDateObject(d: Date): string {
  // exceljs reads Excel dates as UTC midnight; a hair of float error must not
  // tip it into the previous day.
  return new Date(d.getTime() + 1000).toISOString().slice(0, 10);
}

// ── Cell values ──────────────────────────────────────────────────────────────

type AnyCell = CellValue | { [key: string]: unknown } | undefined;

function valueText(v: AnyCell): string {
  if (v === null || v === undefined) return "";
  if (v instanceof Date) return dateFromDateObject(v);
  if (typeof v === "object") {
    const o = v as Record<string, unknown>;
    if (Array.isArray(o.richText)) return (o.richText as { text?: string }[]).map((t) => t.text ?? "").join("");
    if ("hyperlink" in o) return valueText((o.text as AnyCell) ?? (o.hyperlink as string));
    if ("result" in o) return valueText(o.result as AnyCell);
    return "";
  }
  return String(v);
}

function isErrorValue(v: AnyCell): boolean {
  return !!v && typeof v === "object" && !(v instanceof Date) && "error" in (v as object);
}

const URL_PATTERN = /https?:\/\/[^\s,;"'<>()]+/gi;

function urlsIn(text: string): string[] {
  return (text.match(URL_PATTERN) ?? []).map((u) => u.replace(/[.)\]]+$/, ""));
}

function cellUrls(v: AnyCell): string[] {
  const found: string[] = [];
  if (v && typeof v === "object" && !(v instanceof Date)) {
    const o = v as Record<string, unknown>;
    if (typeof o.hyperlink === "string") found.push(o.hyperlink);
    for (const f of [o.formula, o.sharedFormula]) if (typeof f === "string") found.push(...urlsIn(f));
  }
  found.push(...urlsIn(valueText(v)));
  return [...new Set(found.filter((u) => /^https?:\/\//i.test(u)))];
}

function amountText(v: AnyCell): string {
  if (typeof v === "number") return String(Math.round(v * 100) / 100);
  const raw = valueText(v).trim();
  const n = parseAmountInput(raw);
  return Number.isFinite(n) ? String(Math.round(n * 100) / 100) : raw;
}

function dateText(v: AnyCell): string {
  if (v instanceof Date) return dateFromDateObject(v);
  if (typeof v === "number") return fromExcelSerial(v);
  if (v && typeof v === "object" && "result" in (v as object)) return dateText((v as { result: AnyCell }).result);
  return parseDateText(valueText(v));
}

/** The workspace category a typed name means, or the name as typed when unclear. */
export function matchCategory(raw: string, categories: IntakeCategory[]): string {
  const text = raw.trim();
  if (!text) return "";
  const exact = findCategory(categories, text);
  if (exact) return exact.name;
  // The chatbot's own synonyms: "Local bill", "water bill", "misc" → Other.
  const lower = text.toLowerCase().replace(/\s+/g, " ");
  const alias = categories.find((c) => c.aliases?.includes(lower));
  if (alias) return alias.name;
  const norm = text.toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (norm.length >= 3) {
    const near = categories.filter((c) => c.normalized.includes(norm) || norm.includes(c.normalized));
    if (near.length === 1 && near[0]) return near[0].name;
  }
  return text;
}

// ── Reading a file ───────────────────────────────────────────────────────────

async function loadExcelJS() {
  const mod = await import("exceljs");
  return (mod as unknown as { default?: typeof mod }).default ?? mod;
}

type Grid = { get(row: number, col: number): AnyCell; rowCount: number; colCount: number };

/** The header row (within the first 10) and which column holds which field. */
function findHeader(grid: Grid): { row: number; columns: Map<number, SheetField> } | null {
  let best: { row: number; columns: Map<number, SheetField> } | null = null;
  for (let r = 1; r <= Math.min(10, grid.rowCount); r++) {
    const columns = new Map<number, SheetField>();
    const seen = new Set<SheetField>();
    for (let c = 1; c <= grid.colCount; c++) {
      const field = headerField(valueText(grid.get(r, c)));
      if (field && !seen.has(field)) {
        seen.add(field);
        columns.set(c, field);
      }
    }
    if (seen.has("amount") && columns.size >= 2 && (!best || columns.size > best.columns.size)) best = { row: r, columns };
  }
  return best;
}

function readRows(grid: Grid, header: { row: number; columns: Map<number, SheetField> }, notes: string[]): ParsedRow[] {
  const rows: ParsedRow[] = [];
  for (let r = header.row + 1; r <= grid.rowCount; r++) {
    const row: ParsedRow = {
      row: r, date: "", category: "", amount: "", description: "", vendor: "", billNumber: "", claim: "", urls: [], images: [],
    };
    let rawDate = "";
    for (const [c, field] of header.columns) {
      const v = grid.get(r, c);
      switch (field) {
        case "date":
          rawDate = valueText(v).trim();
          row.date = dateText(v);
          break;
        case "amount":
          row.amount = amountText(v);
          break;
        case "receipt":
          row.urls = cellUrls(v);
          if (isErrorValue(v)) {
            notes.push(
              `Row ${r}: the receipt cell shows an error. If it holds a picture placed in the cell, right-click it → Picture → Place over Cells, then upload again.`,
            );
          }
          break;
        default:
          row[field] = valueText(v).replace(/\s+/g, " ").trim();
      }
    }
    if (rawDate && !row.date) notes.push(`Row ${r}: couldn't read the date "${rawDate.slice(0, 30)}". Pick it in the preview.`);
    rows.push(row);
  }
  return rows;
}

const isEmpty = (r: ParsedRow) =>
  !r.date && !r.category && !r.amount && !r.description && !r.vendor && !r.billNumber && !r.claim &&
  r.urls.length === 0 && r.images.length === 0;

async function readXlsx(file: File): Promise<ParsedSheet> {
  const ExcelJS = await loadExcelJS();
  const wb: Workbook = new ExcelJS.Workbook();
  await wb.xlsx.load(await file.arrayBuffer());

  const sheets = wb.worksheets.filter((ws) => !/^(instructions|lists)$/i.test(ws.name) && ws.state === "visible");
  const ordered = [
    ...sheets.filter((ws) => /^expenses$/i.test(ws.name)),
    ...sheets.filter((ws) => !/^expenses$/i.test(ws.name)),
  ];
  for (const ws of ordered) {
    const grid = worksheetGrid(ws);
    const header = findHeader(grid);
    if (!header) continue;
    const notes: string[] = [];
    const rows = readRows(grid, header, notes);
    attachImages(wb, ws, rows, header.row, notes);
    const kept = rows.filter((r) => !isEmpty(r));
    // Someone may paste a column of bill photos and fill the rest in the preview.
    const photoOnly = kept.filter((r) => r.images.length && !r.date && !r.category && !r.amount && !r.description);
    if (photoOnly.length) {
      notes.push(
        `${photoOnly.length === 1 ? `Row ${photoOnly[0]?.row} has` : `Rows ${photoOnly.map((r) => r.row).join(", ")} have`} only a picture. Fill in the details in the preview.`,
      );
    }
    return { rows: kept, notes, sheetName: ws.name };
  }
  throw new Error("Couldn't find the expense columns. Use the template, or make sure the first row has headers like Date, Category, Amount and Description.");
}

function worksheetGrid(ws: Worksheet): Grid {
  return {
    get: (r, c) => ws.getRow(r).getCell(c).value,
    rowCount: ws.rowCount,
    colCount: Math.max(ws.columnCount, ws.actualColumnCount, 1),
  };
}

/** Pictures inserted over a row become that row's receipts. */
function attachImages(wb: Workbook, ws: Worksheet, rows: ParsedRow[], headerRow: number, notes: string[]) {
  const byRow = new Map(rows.map((r) => [r.row, r]));
  const counts = new Map<number, number>();
  for (const placed of ws.getImages()) {
    const media = wb.getImage(Number(placed.imageId)) as { buffer?: ArrayBufferLike | Uint8Array; extension?: string } | undefined;
    if (!media?.buffer) continue;
    const sheetRow = Math.floor(placed.range.tl.nativeRow) + 1;
    if (sheetRow <= headerRow) continue;
    const target = byRow.get(sheetRow);
    if (!target) {
      notes.push(`A picture on row ${sheetRow} isn't next to an expense, so it was left out.`);
      continue;
    }
    const ext = (media.extension || "png").toLowerCase();
    const type = ext === "jpg" || ext === "jpeg" ? "image/jpeg" : `image/${ext}`;
    const n = (counts.get(sheetRow) ?? 0) + 1;
    counts.set(sheetRow, n);
    const bytes = media.buffer instanceof Uint8Array ? media.buffer : new Uint8Array(media.buffer);
    target.images.push({
      blob: new Blob([bytes as BlobPart], { type }),
      name: `row-${sheetRow}-picture-${n}.${ext === "jpeg" ? "jpg" : ext}`,
    });
  }
}

async function readCsv(file: File): Promise<ParsedSheet> {
  const cells = parseCsv(await file.text());
  const grid: Grid = {
    get: (r, c) => cells[r - 1]?.[c - 1] ?? "",
    rowCount: cells.length,
    colCount: cells.reduce((n, row) => Math.max(n, row.length), 0),
  };
  const header = findHeader(grid);
  if (!header) {
    throw new Error("Couldn't find the expense columns. The first row needs headers like Date, Category, Amount and Description.");
  }
  const notes: string[] = [];
  const rows = readRows(grid, header, notes).filter((r) => !isEmpty(r));
  return { rows, notes, sheetName: file.name };
}

export async function parseExpenseFile(file: File, categories: IntakeCategory[]): Promise<ParsedSheet> {
  const name = file.name.toLowerCase();
  let parsed: ParsedSheet;
  if (name.endsWith(".csv")) parsed = await readCsv(file);
  else if (name.endsWith(".xlsx") || name.endsWith(".xlsm")) {
    try {
      parsed = await readXlsx(file);
    } catch (err) {
      if (err instanceof Error && err.message.startsWith("Couldn't find")) throw err;
      throw new Error("Couldn't open that workbook. Save it as .xlsx (not password-protected) and try again.");
    }
  } else if (name.endsWith(".xls")) {
    throw new Error("Old .xls files can't be read. In Excel choose File → Save As → Excel Workbook (.xlsx).");
  } else {
    throw new Error("Upload the filled-in template as .xlsx or .csv.");
  }
  for (const row of parsed.rows) row.category = matchCategory(row.category, categories);
  return parsed;
}

// ── The template ─────────────────────────────────────────────────────────────

export async function downloadExpenseTemplate(categories: IntakeCategory[], maxRows: number) {
  const ExcelJS = await loadExcelJS();
  const wb: Workbook = new ExcelJS.Workbook();
  wb.creator = "ExpGenie";
  wb.created = new Date();

  const ws = wb.addWorksheet("Expenses", { views: [{ state: "frozen", ySplit: 1 }] });
  ws.columns = TEMPLATE_COLUMNS.map((c) => ({ header: c.header, key: c.key, width: c.width }));
  const header = ws.getRow(1);
  header.font = { bold: true, color: { argb: "FFFFFFFF" } };
  header.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF087AA7" } };
  header.alignment = { vertical: "middle" };
  header.height = 24;
  const catchAll = categories.find((c) => c.manualEntry);
  TEMPLATE_COLUMNS.forEach((c, i) => {
    const note =
      c.key === "category" && catchAll
        ? `${c.note} Any other local bill (water, electricity, courier…) goes under ${catchAll.name}.`
        : c.note;
    if (note) ws.getCell(1, i + 1).note = note;
  });

  const lists = wb.addWorksheet("Lists", { state: "hidden" });
  lists.getCell("A1").value = "Categories";
  categories.forEach((c, i) => (lists.getCell(i + 2, 1).value = c.name));
  const categoryRange = `Lists!$A$2:$A$${Math.max(categories.length + 1, 2)}`;

  const col = (key: SheetField) => TEMPLATE_COLUMNS.findIndex((c) => c.key === key) + 1;
  for (let r = 2; r <= maxRows + 1; r++) {
    const date = ws.getCell(r, col("date"));
    date.numFmt = "dd-mmm-yyyy";
    date.dataValidation = {
      type: "date",
      operator: "greaterThan",
      allowBlank: true,
      showErrorMessage: true,
      errorTitle: "Bill date",
      error: "Enter the bill date, e.g. 15-Nov-2026.",
      formulae: [new Date(Date.UTC(2000, 0, 1))],
    };
    if (categories.length) {
      ws.getCell(r, col("category")).dataValidation = {
        type: "list",
        allowBlank: true,
        showErrorMessage: true,
        errorStyle: "warning",
        errorTitle: "Category",
        error: "Pick one of your workspace's categories from the list.",
        formulae: [categoryRange],
      };
    }
    const amount = ws.getCell(r, col("amount"));
    amount.numFmt = "#,##0.00";
    amount.dataValidation = {
      type: "decimal",
      operator: "greaterThan",
      allowBlank: true,
      showErrorMessage: true,
      errorTitle: "Amount",
      error: "Enter the amount as a number, e.g. 1250.50.",
      formulae: [0],
    };
    for (const key of ["description", "receipt"] as SheetField[]) {
      ws.getCell(r, col(key)).alignment = { wrapText: true, vertical: "top" };
    }
  }

  const help = wb.addWorksheet("Instructions");
  help.getColumn(1).width = 110;
  const lines: [string, "title" | "h" | "p"][] = [
    ["Filing expenses in bulk", "title"],
    ["1. Fill one row per bill on the Expenses sheet. Columns marked * are required.", "p"],
    ["2. Save the file and upload it on the Submit expense page (Bulk upload tab).", "p"],
    ["3. Check the preview: fix anything highlighted, add or replace receipts, then submit.", "p"],
    ["", "p"],
    ["Receipts", "h"],
    ["• A link: paste the bill's link into the Receipt column. Google Drive and Dropbox share links work;", "p"],
    ["  the file must be shared so anyone with the link can view it. Separate several links with commas.", "p"],
    ["• A picture: click the row's Receipt cell, then Insert → Pictures → Place over Cells.", "p"],
    ["  (Pictures placed *in* a cell can't be read. Right-click → Picture → Place over Cells.)", "p"],
    ["• Or leave it blank and attach the file in the preview after uploading.", "p"],
    ["Files must be PDF, JPG or PNG. ExpGenie downloads and stores each one with your claim.", "p"],
    ["", "p"],
    ["Claims", "h"],
    ["Each row is filed as its own claim. To file several bills together, give them the same Claim title.", "p"],
    [`Up to ${maxRows} rows can be uploaded at once.`, "p"],
    ["", "p"],
    ["Categories in your workspace", "h"],
    ...categories.map(
      (c) =>
        [
          `• ${c.name}${c.manualEntry ? " — any other local bill: water, electricity, courier, stationery, repairs" : ""}${c.requiresBill ? " (receipt required)" : ""}`,
          "p",
        ] as [string, "p"],
    ),
  ];
  lines.forEach(([text, kind], i) => {
    const cell = help.getCell(i + 1, 1);
    cell.value = text;
    if (kind === "title") cell.font = { bold: true, size: 14, color: { argb: "FF087AA7" } };
    if (kind === "h") cell.font = { bold: true };
  });

  const buffer = await wb.xlsx.writeBuffer();
  const blob = new Blob([buffer], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "expense-upload-template.xlsx";
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
