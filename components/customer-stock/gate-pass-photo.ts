import { upload } from "@vercel/blob/client";

/** Upload a photo straight to storage, then record it. `api` is the record's photo route; its /token route signs the upload. Throws with words. */
async function uploadPhoto(folder: string, api: string, file: File) {
  const blob = await upload(`${folder}/${file.name}`, file, { access: "public", handleUploadUrl: `${api}/token` });
  const res = await fetch(api, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ blobUrl: blob.url, filename: file.name, contentType: file.type }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error || "Could not save the photo");
}

export const uploadGatePassPhoto = (receiptId: string, file: File) => uploadPhoto(`receipt-photos/${receiptId}`, `/api/customer-stock/${receiptId}/photo`, file);
export const uploadSamplePhoto = (sampleId: string, file: File) => uploadPhoto(`sample-photos/${sampleId}`, `/api/customer-stock/samples/${sampleId}/photo`, file);
export const uploadColourPhoto = (shadeId: string, file: File) => uploadPhoto(`colour-photos/${shadeId}`, `/api/customer-stock/shades/${shadeId}/photo`, file);
export const uploadDipPhoto = (dipId: string, file: File) => uploadPhoto(`lab-dip-photos/${dipId}`, `/api/customer-stock/lab-dips/${dipId}/photo`, file);
