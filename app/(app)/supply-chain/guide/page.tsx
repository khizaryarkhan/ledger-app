import { GuideLayout } from "@/components/guide";
import { DYEING_GUIDE } from "@/lib/guide-dyeing";

export default function DyehouseGuidePage() {
  return <GuideLayout title={DYEING_GUIDE.title} subtitle={DYEING_GUIDE.subtitle} sections={DYEING_GUIDE.sections} />;
}
