/**
 * Messages with a dyeing customer (pure, client-safe). A message is only words: it approves nothing, changes no order and starts nothing.
 * Our own private notes are kept elsewhere on purpose, so nothing written here can be mistaken for one.
 */

export const MESSAGE_MAX = 2000, NAME_MAX = 80;
export type ChatMessage = { id: string; orderId: string | null; fromCustomer: boolean; author: string; aboutColour: boolean; body: string; at: string };
export type NewMessage = { orderId: string | null; body: string; aboutColour: boolean };

const isUuid = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
// Line breaks stay; every other control character goes.
const words = (v: unknown) => (typeof v === "string" ? v.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0009\u000b-\u001f\u007f]+/g, " ").replace(/\n{3,}/g, "\n\n").trim() : "");

/** What was typed, on either side. Only these fields are ever read. */
export function readMessage(raw: any): { message: NewMessage } | { error: string } {
  const body = words(raw?.body), orderId = raw?.orderId ?? null;
  if (!body) return { error: "Write your message." };
  if (body.length > MESSAGE_MAX) return { error: `Keep it under ${MESSAGE_MAX} characters.` };
  if (orderId !== null && !isUuid(orderId)) return { error: "Choose the order again." };
  return { message: { orderId, body, aboutColour: raw?.aboutColour === true } };
}
/** Nobody signs in on the customer's page, so every message says who wrote it. */
export function readAuthor(raw: any): { author: string } | { error: string } {
  const author = words(raw?.saidBy).replace(/\s+/g, " ");
  if (!author) return { error: "Please give your name." };
  return author.length > NAME_MAX ? { error: `Keep the name under ${NAME_MAX} characters.` } : { author };
}

export const inThread = <T extends { orderId: string | null }>(all: T[], orderId: string | null): T[] => all.filter(m => m.orderId === orderId);

/** A conversation where the customer still waits for us. */
export type OpenThread = { partyId: string; partyName: string; orderId: string | null; orderRef: string | null; count: number; colour: boolean; other: boolean; hours: number; last: string };
export const REPLY_WITHIN_HOURS = 24;

/** When it was written, on the reader's own clock. */
export const saidAt = (at: string): string => new Date(at).toLocaleString("en-GB", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
