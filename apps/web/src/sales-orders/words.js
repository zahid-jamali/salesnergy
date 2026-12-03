import { useUiConfig } from '../ui-config/UiConfigContext.jsx';

/** The company's words for sales order, quotation, deal and customer (Settings > UI can rename them). */
export function useOrderWords() {
  const { labels } = useUiConfig().config;
  const order = labels.salesOrder ?? 'Sales order';
  return {
    order,
    orders: `${order}s`,
    orderLc: order.toLowerCase(),
    ordersLc: `${order.toLowerCase()}s`,
    quotation: labels.quotation ?? 'Quotation',
    deal: labels.deal ?? 'Deal',
    customer: labels.customer ?? 'Customer',
  };
}
