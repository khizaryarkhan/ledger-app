# Playbooks

A playbook is the written procedure the PAX agent follows for one accountant request, and the spec for the tools it still needs. Read `../README.md` and `../known-issues.md` first. Every playbook states the same rule: **NOTHING POSTS WITHOUT THE PERSON'S CLICK**, and every doubt is resolved by asking, never by guessing.

Each file has the same sections: Goal, What the user gives us, Steps, Matching rules, Ask the user when, Checks before drafting, The draft the person reviews, What posting does, Refusals and what to tell the user, Not possible today. A step marked `today:` names a route that exists; `needs new tool:` names a tool that does not.

## Supplier side
| Playbook | Use when |
|---|---|
| `bill-from-uploaded-document.md` | A supplier bill with no PO: supplier match, lines as items or accounts, tax, due date, duplicate check |
| `bill-against-po-and-receipt.md` | Three-way match: PO, goods receipt, invoice; quantities, price variance, partial billing |
| `supplier-credit-note.md` | `VendorCredit`: reason codes, goods returned or price credit, applying it to a bill |
| `pay-a-supplier-bill.md` | `BillPayment`: bank account, allocation to bills, part payment, credits, unapplied cash |
| `expense-or-receipt.md` | Paid at the time: `Expense` and the paying account |

## Customer side (written by the customer-side author; names fixed)
| Playbook | Use when |
|---|---|
| `invoice-from-handwritten-document.md` | A handwritten or scanned customer order or delivery note becomes an invoice |
| `invoice-without-order.md` | An invoice with no sales order behind it |
| `customer-payment.md` | Recording money received from a customer and applying it |
| `customer-credit-note.md` | A credit note to a customer, reason code, goods returned |
| `record-promise-or-dispute.md` | A promise to pay or a dispute on an invoice (the only writes the console can propose today) |

## New tools the supplier-side playbooks assume
`read_uploaded_document`, `ask_user`, `find_party`, `find_supplier_bill_duplicates`, `match_bill_to_receipts`, `bill_from_receipt_lines`, `propose_document` (dry-run plus click-to-apply for documents and payments), `attach_source_document`. Inputs and outputs are in the author's hand-off; until they exist, the agent must say what it cannot do and name the screen that does it.

## Keeping them true
A playbook ends every claim with its source. When a route, field or refusal message changes, update the playbook in the same change. If a playbook disagrees with a tool result, the tool is right: say so and flag the playbook.
