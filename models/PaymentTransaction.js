import mongoose from 'mongoose';

const paymentTransactionSchema = new mongoose.Schema(
  {
    order: { type: mongoose.Schema.Types.ObjectId, ref: 'Order', index: true },
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', index: true },
    idempotencyKey: { type: String, unique: true, sparse: true },
    gateway: { type: String, enum: ['razorpay', 'stripe', 'wallet', 'cod', 'none'], default: 'razorpay' },
    method: { type: String, default: 'online' },
    razorpayOrderId: { type: String, index: true },
    razorpayPaymentId: { type: String, index: true },
    razorpaySignature: { type: String },
    amount: { type: Number, required: true },
    currency: { type: String, default: 'INR' },
    status: {
      type: String,
      enum: ['created', 'pending', 'paid', 'failed', 'refund_requested', 'refunded'],
      default: 'created'
    },
    failureReason: { type: String },
    refundId: { type: String },
    refundStatus: { type: String }
  },
  { timestamps: true }
);

const PaymentTransaction = mongoose.model('PaymentTransaction', paymentTransactionSchema);
export default PaymentTransaction;
