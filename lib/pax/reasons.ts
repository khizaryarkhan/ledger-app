// Chooses a journal purpose or a credit reason from the wording of the entry, so a person is
// not made to pick a code and a model does not guess one. Pure and conservative: it only
// names a reason when a keyword says so, and falls back to "other" otherwise. The card says
// the reason was chosen for them, so a wrong choice is visible before anything is applied.

const RULES_JOURNAL: readonly [string, RegExp][] = [
  ["payroll", /\b(salar|payroll|paye|wages?|pension|national insurance|nic\b)/i],
  ["depreciation", /depreciat|amortis|amortiz/i],
  ["prepayment", /prepay|prepaid/i],
  ["accrual", /accru/i],
  ["provision", /provision/i],
  ["fx_revaluation", /revaluation|unrealised|unrealized|exchange (gain|loss|difference)/i],
  ["write_off", /write[- ]?off|bad debt/i],
  ["correction", /\b(correct|correction|error|mistake|misposted|wrongly)/i],
  ["reclass", /reclass|re-?allocat|\btransfer\b.*\b(to|from)\b|clearing|suspense/i],
];

const RULES_CREDIT: readonly [string, RegExp][] = [
  ["goods_returned", /\breturn(ed|s)?\b/i],
  ["damaged", /damag|defect|faulty/i],
  ["wrong_item", /wrong (item|product|goods)|incorrect (item|product)/i],
  ["short_delivery", /short(age)?[- ]?(deliver|ship|supply)|not delivered|undelivered/i],
  ["billing_error", /billing error|duplicate|double[- ]?(billed|charged)|overcharg|invoiced in error|error/i],
  ["discount", /discount|rebate|early payment/i],
  ["goodwill", /goodwill|gesture/i],
  ["price_adjustment", /price (adjust|change|correction|difference)|repric/i],
];

function firstMatch(rules: readonly [string, RegExp][], text: string): string {
  for (const [code, re] of rules) if (re.test(text)) return code;
  return "other";
}

/** The text is the memo, every line description and every account name. */
export function inferJournalReason(texts: readonly (string | null | undefined)[]): string {
  return firstMatch(RULES_JOURNAL, texts.filter(Boolean).join(" \n "));
}

export function inferCreditReason(texts: readonly (string | null | undefined)[]): string {
  return firstMatch(RULES_CREDIT, texts.filter(Boolean).join(" \n "));
}
