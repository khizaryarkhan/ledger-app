import { redirect } from "next/navigation";

/** Where the QR code on an approval card leads: receiving, with this approval filled in. The address says nothing about the approval. */
export default function ApprovalCardPage({ params }: { params: { code: string } }) {
  redirect(`/supply-chain/customer-stock?card=${encodeURIComponent(params.code)}`);
}
