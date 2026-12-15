export const isOrderPaymentSettled = (paymentDetails) =>
  paymentDetails?.method === 'cod' || ['paid', 'completed'].includes(paymentDetails?.status);
