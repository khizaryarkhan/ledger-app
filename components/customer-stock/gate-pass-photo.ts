import { upload } from "@vercel/blob/client";

/** Upload a gate pass photo straight to storage, then record it on the receipt. Throws with words on failure. */
export async function uploadGatePassPhoto(receiptId: string, file: File) {
  const blob = await upload(`receipt-photos/${receiptId}/${file.name}`, file, {
    access: "public", handleUploadUrl: `/api/customer-stock/${receiptId}/photo/token`,
  });
  const res = await fetch(`/api/customer-stock/${receiptId}/photo`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ blobUrl: blob.url, filename: file.name, contentType: file.type }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error || "Could not save the photo");
}
