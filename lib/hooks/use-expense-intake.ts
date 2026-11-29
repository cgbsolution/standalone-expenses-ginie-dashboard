"use client";

import { useQuery } from "@tanstack/react-query";
import { getIntakeOptions } from "@/lib/api/expense-intake";
import { useAuthStore } from "@/stores/auth-store";

/** Categories, approver and limits for the signed-in person's expense form. */
export function useIntakeOptions() {
  const email = useAuthStore((s) => s.session?.user?.email ?? "");
  return useQuery({
    queryKey: ["expense-intake", "options", email],
    queryFn: getIntakeOptions,
    enabled: !!email,
    staleTime: 60_000,
  });
}
