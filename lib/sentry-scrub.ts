/** Private links carry their key in the address. An error report keeps the page it happened on, never the key. */
const KEYED = /(\/(?:customer-window|portal|owner-portal|supplier-portal|approver)\/)[A-Za-z0-9_-]{16,}/g;

export function withoutPrivateLinks<T>(event: T): T | null {
  try { return JSON.parse(JSON.stringify(event).replace(KEYED, "$1[link]")) as T; }
  catch { return null; }   // one that cannot be checked is not sent
}
