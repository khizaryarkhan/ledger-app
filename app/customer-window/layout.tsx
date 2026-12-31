import type { Metadata } from "next";

/** The address is the key to the page: it is not sent on to other sites and not listed. */
export const metadata: Metadata = { title: "Your orders", robots: { index: false, follow: false }, referrer: "no-referrer" };

export default function CustomerWindowLayout({ children }: { children: React.ReactNode }) {
  return children;
}
