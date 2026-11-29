"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { apiErrorMessage } from "@/lib/api/client";
import { uploadReceipt, uploadReceiptFromUrl } from "@/lib/api/expense-intake";
import { draftKey, fileProblem, newBill, type DraftBill, type DraftReceipt } from "./drafts";

/** Uploads at once. Enough to keep a bulk sheet moving without flooding the server. */
const CONCURRENCY = 3;

/**
 * Bills being filled in, and the uploads behind their receipts. Adding a
 * receipt queues it; up to three upload at a time and each lands back on its
 * bill as a stored file (or an error to retry).
 */
export function useBillDrafts(initial: () => DraftBill[], maxFileMb: number) {
  const [bills, setBills] = useState<DraftBill[]>(initial);
  const [tick, setTick] = useState(0);
  const inflight = useRef(new Set<string>());
  const objectUrls = useRef(new Set<string>());

  const patchReceipt = useCallback((receiptKey: string, patch: Partial<DraftReceipt>) => {
    setBills((list) =>
      list.map((b) =>
        b.receipts.some((r) => r.key === receiptKey)
          ? { ...b, receipts: b.receipts.map((r) => (r.key === receiptKey ? { ...r, ...patch } : r)) }
          : b,
      ),
    );
  }, []);

  // Drain the queue.
  useEffect(() => {
    const queued: DraftReceipt[] = [];
    for (const b of bills) for (const r of b.receipts) if (r.status === "queued" && !inflight.current.has(r.key)) queued.push(r);
    const free = CONCURRENCY - inflight.current.size;
    for (const r of queued.slice(0, Math.max(free, 0))) {
      inflight.current.add(r.key);
      patchReceipt(r.key, { status: "uploading", progress: 0, error: undefined });
      // Every progress event re-renders the list; a bulk sheet only needs tenths.
      let shown = 0;
      const job =
        r.source === "url"
          ? uploadReceiptFromUrl(r.url ?? "")
          : uploadReceipt(r.blob as Blob, r.name, (progress) => {
              const step = Math.floor(progress * 10) / 10;
              if (step > shown) {
                shown = step;
                patchReceipt(r.key, { progress: step });
              }
            });
      job
        .then((res) =>
          patchReceipt(r.key, {
            status: "done",
            stored: res.file,
            previewUrl: res.previewUrl,
            name: res.file.filename,
            blob: undefined,
            progress: 1,
          }),
        )
        .catch((err) => patchReceipt(r.key, { status: "error", error: apiErrorMessage(err, "Upload failed.") }))
        .finally(() => {
          inflight.current.delete(r.key);
          setTick((t) => t + 1);
        });
    }
  }, [bills, tick, patchReceipt]);

  // Free local thumbnails when the page goes away.
  useEffect(() => {
    const urls = objectUrls.current;
    return () => urls.forEach((u) => URL.revokeObjectURL(u));
  }, []);

  const fileReceipt = useCallback(
    (blob: Blob, name: string, source: "file" | "embedded"): DraftReceipt => {
      const problem = fileProblem({ name, type: blob.type, size: blob.size }, maxFileMb);
      let localPreview: string | undefined;
      if (!problem && /^image\/(png|jpe?g)$/.test(blob.type)) {
        localPreview = URL.createObjectURL(blob);
        objectUrls.current.add(localPreview);
      }
      return {
        key: draftKey("r"),
        name,
        source,
        blob: problem ? undefined : blob,
        localPreview,
        status: problem ? "error" : "queued",
        error: problem ?? undefined,
      };
    },
    [maxFileMb],
  );

  const urlReceipt = useCallback((url: string): DraftReceipt => {
    const trimmed = url.trim();
    let name = trimmed;
    let problem: string | undefined;
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== "https:" && parsed.protocol !== "http:") problem = "Only http and https links can be fetched.";
      name = decodeURIComponent(parsed.pathname.split("/").filter(Boolean).pop() || parsed.hostname);
    } catch {
      problem = "That isn't a valid link.";
    }
    return { key: draftKey("r"), name, source: "url", url: trimmed, status: problem ? "error" : "queued", error: problem };
  }, []);

  const updateBill = useCallback((key: string, patch: Partial<DraftBill>) => {
    setBills((list) => list.map((b) => (b.key === key ? { ...b, ...patch } : b)));
  }, []);

  const addReceipts = useCallback((billKey: string, receipts: DraftReceipt[]) => {
    if (!receipts.length) return;
    setBills((list) => list.map((b) => (b.key === billKey ? { ...b, receipts: [...b.receipts, ...receipts] } : b)));
  }, []);

  const addFiles = useCallback(
    (billKey: string, files: File[]) => addReceipts(billKey, files.map((f) => fileReceipt(f, f.name, "file"))),
    [addReceipts, fileReceipt],
  );

  const addUrl = useCallback((billKey: string, url: string) => addReceipts(billKey, [urlReceipt(url)]), [addReceipts, urlReceipt]);

  const removeReceipt = useCallback((billKey: string, receiptKey: string) => {
    setBills((list) =>
      list.map((b) => {
        if (b.key !== billKey) return b;
        const gone = b.receipts.find((r) => r.key === receiptKey);
        if (gone?.localPreview) {
          URL.revokeObjectURL(gone.localPreview);
          objectUrls.current.delete(gone.localPreview);
        }
        return { ...b, receipts: b.receipts.filter((r) => r.key !== receiptKey) };
      }),
    );
  }, []);

  const retryReceipt = useCallback(
    (receiptKey: string) => {
      // Only something that can actually be sent again: a file still in hand, or a link.
      setBills((list) =>
        list.map((b) => ({
          ...b,
          receipts: b.receipts.map((r) =>
            r.key === receiptKey && r.status === "error" && (r.blob || r.url) ? { ...r, status: "queued", error: undefined } : r,
          ),
        })),
      );
    },
    [],
  );

  const addBill = useCallback((partial?: Partial<DraftBill>) => {
    const bill = newBill(partial);
    setBills((list) => [...list, bill]);
    return bill.key;
  }, []);

  const removeBill = useCallback((key: string) => {
    setBills((list) => {
      const gone = list.find((b) => b.key === key);
      gone?.receipts.forEach((r) => {
        if (r.localPreview) {
          URL.revokeObjectURL(r.localPreview);
          objectUrls.current.delete(r.localPreview);
        }
      });
      return list.filter((b) => b.key !== key);
    });
  }, []);

  const replaceBills = useCallback((next: DraftBill[]) => setBills(next), []);

  return {
    bills,
    updateBill,
    addBill,
    removeBill,
    replaceBills,
    addFiles,
    addUrl,
    addReceipts,
    fileReceipt,
    urlReceipt,
    removeReceipt,
    retryReceipt,
  };
}

/** Ask before leaving while there's unsent work on the page. */
export function useLeaveGuard(active: boolean) {
  useEffect(() => {
    if (!active) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [active]);
}
