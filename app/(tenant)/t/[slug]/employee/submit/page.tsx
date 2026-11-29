"use client";

import Link from "next/link";
import { Receipt } from "lucide-react";

import { PageHeader } from "@/components/shared/page-header";
import { SubmitExpense } from "@/components/expenses/submit-expense";
import { Button } from "@/components/ui/button";

export default function SubmitExpensePage({ params }: { params: { slug: string } }) {
  const myExpenses = `/t/${params.slug}/employee/expenses`;
  return (
    <>
      <PageHeader
        title="Submit expense"
        description="Fill in a form, upload many bills from Excel, or let Genie read your receipt"
        actions={
          <Button asChild size="sm" variant="outline">
            <Link href={myExpenses}>
              <Receipt className="h-4 w-4" />
              My expenses
            </Link>
          </Button>
        }
      />
      <SubmitExpense myExpensesHref={myExpenses} />
    </>
  );
}
