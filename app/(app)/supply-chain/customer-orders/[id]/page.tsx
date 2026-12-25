import { CustomerOrderDetail } from "@/components/customer-orders/detail";

export default function CustomerOrderPage({ params }: { params: { id: string } }) {
  return <CustomerOrderDetail id={params.id} />;
}
