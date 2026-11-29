"use client";

import { useRef, useState } from "react";
import { AlertCircle, FileText, Link2, Loader2, Paperclip, Plus, RotateCw, Upload, X } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { signReceipt } from "@/lib/api/expense-intake";
import { ACCEPT_ATTR, isImageReceipt, type DraftReceipt } from "@/lib/expense-intake/drafts";
import { cn } from "@/lib/utils";

interface ReceiptFieldProps {
  receipts: DraftReceipt[];
  onAddFiles: (files: File[]) => void;
  onAddUrl: (url: string) => void;
  onRemove: (key: string) => void;
  onRetry: (key: string) => void;
  required?: boolean;
  invalid?: boolean;
  maxFileMb: number;
  /** One line for a table cell instead of a dropzone. */
  compact?: boolean;
}

/** Open a receipt in a new tab: the local file if we still have it, else a fresh signed link. */
async function openReceipt(r: DraftReceipt) {
  if (r.localPreview) return void window.open(r.localPreview, "_blank", "noopener");
  if (r.blob) {
    const url = URL.createObjectURL(r.blob);
    window.open(url, "_blank", "noopener");
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    return;
  }
  if (!r.stored) return;
  // Open the tab first: a window opened after an await is treated as a pop-up.
  const tab = window.open("", "_blank");
  if (tab) tab.opener = null;
  try {
    const url = await signReceipt(r.stored.blob_url);
    if (tab) tab.location.href = url;
    else window.open(url, "_blank", "noopener");
  } catch {
    tab?.close();
    toast.error("Could not open the receipt.");
  }
}

function LinkInput({ onAdd, autoFocus }: { onAdd: (url: string) => void; autoFocus?: boolean }) {
  const [value, setValue] = useState("");
  const add = () => {
    const urls = value.split(/[\s,]+/).map((u) => u.trim()).filter(Boolean);
    if (!urls.length) return;
    urls.forEach(onAdd);
    setValue("");
  };
  return (
    <div className="flex gap-2">
      <Input
        autoFocus={autoFocus}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            add();
          }
        }}
        placeholder="https://drive.google.com/file/d/…"
        className="h-8 text-xs"
        aria-label="Link to the receipt"
      />
      <Button type="button" size="sm" variant="secondary" onClick={add} disabled={!value.trim()}>
        Fetch
      </Button>
    </div>
  );
}

function StatusIcon({ r }: { r: DraftReceipt }) {
  if (r.status === "error") return <AlertCircle className="h-3.5 w-3.5 text-destructive" />;
  if (r.status === "queued" || r.status === "uploading") return <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" />;
  return null;
}

function statusText(r: DraftReceipt): string {
  if (r.status === "queued") return r.source === "url" ? "Waiting to fetch…" : "Waiting…";
  if (r.status === "uploading") {
    if (r.source === "url") return "Fetching from link…";
    return r.progress ? `Uploading ${Math.round(r.progress * 100)}%` : "Uploading…";
  }
  if (r.status === "error") return r.error ?? "Failed";
  return r.source === "url" ? "Fetched from link" : r.source === "embedded" ? "From the spreadsheet" : "Uploaded";
}

function Thumb({ r, size }: { r: DraftReceipt; size: "sm" | "lg" }) {
  const src = isImageReceipt(r) ? r.localPreview ?? r.previewUrl ?? undefined : undefined;
  const box = size === "lg" ? "h-14 w-14" : "h-7 w-7";
  return (
    <span className={cn("relative flex shrink-0 items-center justify-center overflow-hidden rounded-md border border-border bg-muted/50", box)}>
      {src ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={src} alt="" className="h-full w-full object-cover" onError={(e) => (e.currentTarget.style.display = "none")} />
      ) : (
        <FileText className={size === "lg" ? "h-5 w-5 text-muted-foreground" : "h-3.5 w-3.5 text-muted-foreground"} />
      )}
    </span>
  );
}

export function ReceiptField(props: ReceiptFieldProps) {
  return props.compact ? <CompactReceipts {...props} /> : <ReceiptDropzone {...props} />;
}

function ReceiptDropzone({ receipts, onAddFiles, onAddUrl, onRemove, onRetry, required, invalid, maxFileMb }: ReceiptFieldProps) {
  const input = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [showLink, setShowLink] = useState(false);

  return (
    <div className="space-y-2">
      <div
        role="button"
        tabIndex={0}
        onClick={() => input.current?.click()}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            input.current?.click();
          }
        }}
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          const files = Array.from(e.dataTransfer.files ?? []);
          if (files.length) onAddFiles(files);
        }}
        className={cn(
          "flex cursor-pointer flex-col items-center justify-center gap-1 rounded-lg border border-dashed px-4 py-5 text-center transition-colors",
          "hover:border-primary/60 hover:bg-primary/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
          dragging ? "border-primary bg-primary/5" : invalid ? "border-destructive/60" : "border-border bg-muted/20",
        )}
      >
        <Upload className="h-5 w-5 text-muted-foreground" />
        <p className="text-sm">
          <span className="font-medium text-primary">Choose files</span> or drop them here
        </p>
        <p className="text-xs text-muted-foreground">
          PDF, JPG or PNG, up to {maxFileMb} MB each{required ? " · required for this category" : " · optional"}
        </p>
        <input
          ref={input}
          type="file"
          multiple
          accept={ACCEPT_ATTR}
          className="hidden"
          onChange={(e) => {
            const files = Array.from(e.target.files ?? []);
            if (files.length) onAddFiles(files);
            e.target.value = "";
          }}
        />
      </div>

      {showLink ? (
        <LinkInput autoFocus onAdd={onAddUrl} />
      ) : (
        <button type="button" onClick={() => setShowLink(true)} className="flex items-center gap-1.5 text-xs font-medium text-primary hover:underline">
          <Link2 className="h-3.5 w-3.5" /> Add from a link instead
        </button>
      )}

      {receipts.length > 0 ? (
        <ul className="grid gap-2 sm:grid-cols-2">
          {receipts.map((r) => (
            <li
              key={r.key}
              className={cn(
                "flex items-center gap-3 rounded-lg border bg-background/40 p-2",
                r.status === "error" ? "border-destructive/40" : "border-border",
              )}
            >
              <button type="button" onClick={() => openReceipt(r)} disabled={r.status === "error" && !r.blob} className="shrink-0" aria-label={`Open ${r.name}`}>
                <Thumb r={r} size="lg" />
              </button>
              <div className="min-w-0 flex-1">
                <p className="truncate text-xs font-medium" title={r.url ?? r.name}>{r.name}</p>
                <p className={cn("mt-0.5 flex items-center gap-1 text-[11px]", r.status === "error" ? "text-destructive" : "text-muted-foreground")}>
                  <StatusIcon r={r} />
                  <span className="line-clamp-2">{statusText(r)}</span>
                </p>
              </div>
              {r.status === "error" && (r.blob || r.url) ? (
                <Button type="button" variant="ghost" size="icon-sm" aria-label="Retry" onClick={() => onRetry(r.key)}>
                  <RotateCw className="h-3.5 w-3.5" />
                </Button>
              ) : null}
              <Button type="button" variant="ghost" size="icon-sm" aria-label={`Remove ${r.name}`} onClick={() => onRemove(r.key)}>
                <X className="h-3.5 w-3.5" />
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function CompactReceipts({ receipts, onAddFiles, onAddUrl, onRemove, onRetry, invalid, maxFileMb }: ReceiptFieldProps) {
  const input = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);

  return (
    <div
      className={cn("flex min-w-[200px] flex-wrap items-center gap-1.5 rounded-md p-0.5", invalid && "ring-1 ring-destructive/60")}
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        const files = Array.from(e.dataTransfer.files ?? []);
        if (files.length) onAddFiles(files);
      }}
    >
      {receipts.map((r) => (
        <span
          key={r.key}
          title={`${r.name}\n${statusText(r)}`}
          className={cn(
            "group flex max-w-[180px] items-center gap-1 rounded-md border bg-background/60 py-0.5 pl-0.5 pr-1",
            r.status === "error" ? "border-destructive/50" : "border-border",
          )}
        >
          <button type="button" onClick={() => openReceipt(r)} className="shrink-0" aria-label={`Open ${r.name}`}>
            <Thumb r={r} size="sm" />
          </button>
          <span className="flex min-w-0 flex-col">
            <span className="truncate text-[11px] leading-tight">{r.name}</span>
            {r.status !== "done" ? (
              <span className={cn("truncate text-[10px] leading-tight", r.status === "error" ? "text-destructive" : "text-muted-foreground")}>
                {statusText(r)}
              </span>
            ) : null}
          </span>
          <StatusIcon r={r} />
          {r.status === "error" && (r.blob || r.url) ? (
            <button type="button" aria-label="Retry" onClick={() => onRetry(r.key)} className="text-muted-foreground hover:text-foreground">
              <RotateCw className="h-3 w-3" />
            </button>
          ) : null}
          <button type="button" aria-label={`Remove ${r.name}`} onClick={() => onRemove(r.key)} className="text-muted-foreground hover:text-destructive">
            <X className="h-3 w-3" />
          </button>
        </span>
      ))}

      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button type="button" variant="outline" size="sm" className="h-7 px-2 text-[11px]">
            {receipts.length ? <Plus className="h-3 w-3" /> : <Paperclip className="h-3 w-3" />}
            {receipts.length ? "" : "Attach"}
          </Button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-80 space-y-3 p-3">
          <Button
            type="button"
            size="sm"
            variant="secondary"
            className="w-full"
            onClick={() => {
              input.current?.click();
              setOpen(false);
            }}
          >
            <Upload className="h-3.5 w-3.5" /> Upload a file
          </Button>
          <div className="space-y-1.5">
            <p className="text-[11px] text-muted-foreground">or paste a public link</p>
            <LinkInput
              onAdd={(url) => {
                onAddUrl(url);
                setOpen(false);
              }}
            />
          </div>
          <p className="text-[10px] text-muted-foreground">PDF, JPG or PNG, up to {maxFileMb} MB.</p>
        </PopoverContent>
      </Popover>
      <input
        ref={input}
        type="file"
        multiple
        accept={ACCEPT_ATTR}
        className="hidden"
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          if (files.length) onAddFiles(files);
          e.target.value = "";
        }}
      />
    </div>
  );
}
