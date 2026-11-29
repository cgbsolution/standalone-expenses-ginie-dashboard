"use client";

import { Suspense, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { ClipboardList, FileSpreadsheet, MessageSquareText } from "lucide-react";

import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { GenieChat } from "./genie-chat";
import { ExpenseForm } from "./expense-form";
import { BulkExpenseUpload } from "./bulk-expense-upload";

const MODES = ["form", "bulk", "chat"] as const;
type Mode = (typeof MODES)[number];

/**
 * The three ways to file an expense from the web: a form, an Excel bulk
 * upload, or the Genie chat. Each tab keeps its state when you switch away,
 * so a half-filled form or a long preview isn't lost.
 */
export function SubmitExpense({ myExpensesHref }: { myExpensesHref: string }) {
  return (
    <Suspense fallback={null}>
      <SubmitTabs myExpensesHref={myExpensesHref} />
    </Suspense>
  );
}

function SubmitTabs({ myExpensesHref }: { myExpensesHref: string }) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const requested = params.get("mode");
  const mode: Mode = MODES.includes(requested as Mode) ? (requested as Mode) : "form";
  // Mount a tab the first time it's opened, then keep it (the chat is an iframe that shouldn't reload).
  const [visited, setVisited] = useState<Set<Mode>>(() => new Set([mode]));

  const choose = (value: string) => {
    const next = value as Mode;
    setVisited((v) => new Set(v).add(next));
    router.replace(`${pathname}?mode=${next}`, { scroll: false });
  };

  const panel = "mt-5 data-[state=inactive]:hidden";

  return (
    <Tabs value={mode} onValueChange={choose}>
      <TabsList className="h-10">
        <TabsTrigger value="form" className="gap-1.5 px-4 py-1.5 text-sm">
          <ClipboardList className="h-4 w-4" /> Fill a form
        </TabsTrigger>
        <TabsTrigger value="bulk" className="gap-1.5 px-4 py-1.5 text-sm">
          <FileSpreadsheet className="h-4 w-4" /> Bulk upload
        </TabsTrigger>
        <TabsTrigger value="chat" className="gap-1.5 px-4 py-1.5 text-sm">
          <MessageSquareText className="h-4 w-4" /> Chat with Genie
        </TabsTrigger>
      </TabsList>

      <TabsContent value="form" forceMount className={panel}>
        {visited.has("form") || mode === "form" ? <ExpenseForm myExpensesHref={myExpensesHref} /> : null}
      </TabsContent>
      <TabsContent value="bulk" forceMount className={panel}>
        {visited.has("bulk") || mode === "bulk" ? <BulkExpenseUpload myExpensesHref={myExpensesHref} /> : null}
      </TabsContent>
      <TabsContent value="chat" forceMount className={panel}>
        {visited.has("chat") || mode === "chat" ? <GenieChat /> : null}
      </TabsContent>
    </Tabs>
  );
}
