"use client";

import Link from "next/link";
import { Plus } from "lucide-react";
import { TransactionsTab } from "@/components/transactions-tab";
import { ListPage, ListPageHeader } from "@/components/list-view";

/** QBO's "Expense transactions": every supplier-side document of the
 *  organisation in one list, each row naming its payee. Same feed and the same
 *  Customize / Print / Export controls as a supplier's own Transaction list. */
export default function ExpenseTransactionsPage() {
  return (
    <ListPage>
      <ListPageHeader title="Expense transactions" subtitle="Bills, expenses, credits, payments, orders and receipts across all suppliers">
        <Link href="/payables/bills"
          className="flex items-center h-8 px-3 text-xs font-medium rounded-md ring-1 ring-stone-700 bg-stone-800 text-stone-300 hover:text-stone-100">
          Pay bills
        </Link>
        <Link href="/accounting/new/Bill"
          className="flex items-center gap-1.5 h-8 px-3 text-xs font-medium rounded-md bg-primary hover:bg-primary-hover text-white">
          <Plus size={13} /> New bill
        </Link>
      </ListPageHeader>
      <div className="flex-1 overflow-y-auto px-6 py-4">
        <TransactionsTab scope="supplier" showPayee fetchUrl="/api/payables/transactions" />
      </div>
    </ListPage>
  );
}
