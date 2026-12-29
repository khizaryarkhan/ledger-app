/**
 * The jobs people do in a dye house (pure, client-safe). A job decides which work list and which menu someone opens on.
 * It is NOT access: what a person may do is their role (lib/roles.ts), and every screen stays reachable by its address.
 */

export const WORK_ROLES = ["store", "planner", "lab", "buyer", "kitchen", "machine", "dyemaster", "finishing", "quality", "dispatch", "accounts", "manager"] as const;
export type WorkRole = (typeof WORK_ROLES)[number];
export const isWorkRole = (v: unknown): v is WorkRole => WORK_ROLES.includes(v as WorkRole);

type Info = {
  label: string; does: string;
  /** Always at hand on the work list, whether or not anything is waiting. */
  shortcuts: { label: string; href: string }[];
  /** The menu this job needs, on top of My Work. */
  menu: string[];
};

const S = "/supply-chain";
export const WORK_ROLE_INFO: Record<WorkRole, Info> = {
  store: { label: "Store keeper", does: "Receives customers' fabric and returned goods, and what we buy.",
    shortcuts: [{ label: "Receive goods", href: `${S}/customer-stock?new=1` }, { label: "Record a return", href: `${S}/rework-returns` }, { label: "Receive dyes and chemicals", href: `${S}/receiving?new=1` }],
    menu: [`${S}/samples`, `${S}/customer-orders`, `${S}/customer-stock`, `${S}/rework-returns`, `${S}/receiving`, "/accounting/reports/stock-status", `${S}/adjustments`, "/accounting/reports/lot-traceability", `${S}/customer-materials`] },
  planner: { label: "Planner", does: "Makes dye lots, sets the route and puts batches on machines.",
    shortcuts: [{ label: "Job board", href: `${S}/jobs` }, { label: "Batch schedule", href: `${S}/schedule` }, { label: "New customer order", href: `${S}/customer-orders?new=1` }],
    menu: [`${S}/jobs`, `${S}/customer-orders`, `${S}/dye-lots`, `${S}/formulas`, `${S}/schedule`, `${S}/loads`, `${S}/rework-returns`, `${S}/work-centres`, `${S}/on-time`] },
  lab: { label: "Lab", does: "Tests samples, gets each colour approved by the customer and keeps the formulas.",
    shortcuts: [{ label: "Samples", href: `${S}/samples` }, { label: "Colour approvals", href: `${S}/colour-approvals` }, { label: "Formulas", href: `${S}/formulas` }, { label: "Customer orders", href: `${S}/customer-orders` }],
    menu: [`${S}/samples`, `${S}/colour-approvals`, `${S}/customer-orders`, `${S}/dye-lots`, `${S}/formulas`] },
  buyer: { label: "Buyer", does: "Keeps dyes and chemicals in stock and orders what is short.",
    shortcuts: [{ label: "New purchase order", href: "/accounting/new/PurchaseOrder" }, { label: "Reorder suggestions", href: `${S}/reorder` }, { label: "Goods receipts", href: `${S}/receiving` }],
    menu: ["/payables/suppliers", "/accounting/trade/purchase-orders", `${S}/receiving`, "/payables/bills", "/accounting/products", "/accounting/reports/stock-status", `${S}/reorder`] },
  kitchen: { label: "Dye kitchen", does: "Weighs the dyes and chemicals of the next batches.",
    shortcuts: [{ label: "Kitchen station", href: `${S}/station?station=kitchen` }],
    menu: [`${S}/station`, `${S}/formulas`, "/accounting/reports/stock-status"] },
  machine: { label: "Machine operator", does: "Starts batches once the checks pass.",
    shortcuts: [{ label: "Machine station", href: `${S}/station?station=machine` }],
    menu: [`${S}/station`, `${S}/schedule`] },
  dyemaster: { label: "Dye master", does: "Checks the shade in the bath, tops up and drains.",
    shortcuts: [{ label: "Shade station", href: `${S}/station?station=shade` }],
    menu: [`${S}/station`, `${S}/loads`, `${S}/formulas`, `${S}/dye-lots`] },
  finishing: { label: "Finishing", does: "Records each finishing step and the finished weight.",
    shortcuts: [{ label: "Finishing station", href: `${S}/station?station=finishing` }],
    menu: [`${S}/station`, `${S}/dye-lots`] },
  quality: { label: "Quality", does: "Tests finished goods and decides what is held.",
    shortcuts: [{ label: "Inspection station", href: `${S}/station?station=inspection` }, { label: "Dye lots", href: `${S}/dye-lots` }],
    menu: [`${S}/station`, `${S}/dye-lots`, `${S}/loads`, `${S}/load-reports`] },
  dispatch: { label: "Dispatch", does: "Sends finished goods back with their challan.",
    shortcuts: [{ label: "Deliveries", href: `${S}/customer-deliveries` }],
    menu: [`${S}/customer-deliveries`, `${S}/dye-lots`, `${S}/customer-statement`, `${S}/on-time`] },
  accounts: { label: "Accounts", does: "Bills the work delivered and follows payment.",
    shortcuts: [{ label: "Receive payment", href: "/accounting/new/Payment" }, { label: "Invoices", href: "/invoices" }, { label: "Pay a bill", href: "/accounting/new/BillPayment" }],
    menu: [`${S}/customer-deliveries`, `${S}/loss-claims`, `${S}/customer-statement`, "/customers", "/invoices", "/board", "/payables/suppliers", "/payables/bills", `${S}/margin`] },
  manager: { label: "Manager", does: "Sees what is late, stopped or over-booked, and decides.",
    shortcuts: [{ label: "Dyehouse dashboard", href: `${S}/dyehouse` }, { label: "Job board", href: `${S}/jobs` }, { label: "Batch schedule", href: `${S}/schedule` }],
    menu: [] },   // everything
};

export const MY_WORK_HREF = `${S}/my-work`;

/** Whether a menu entry belongs to this job. No job, or a manager, sees the whole menu. */
export const inWorkMenu = (role: WorkRole | null, href: string) =>
  !role || !WORK_ROLE_INFO[role].menu.length || href === MY_WORK_HREF || WORK_ROLE_INFO[role].menu.includes(href.split("?")[0]);
