"use client";

import { PageHeader } from "@/components/shared/page-header";
import { SubmitExpense } from "@/components/expenses/submit-expense";

// Admins are also employees with their own claims, but the middleware keeps
// them out of /employee/*, so they file them here.
export default function AdminSubmitExpensePage({ params }: { params: { slug: string } }) {
  return (
    <>
      <PageHeader
        title="Submit expense"
        description="File your own expenses: fill in a form, upload many bills from Excel, or let Genie read your receipt"
      />
      <SubmitExpense myExpensesHref={`/t/${params.slug}/admin/expenses`} />
    </>
  );
}
