import { DyeLotDetail } from "@/components/dye-lots/detail";

export default function DyeLotPage({ params }: { params: { id: string } }) {
  return <DyeLotDetail id={params.id} />;
}
