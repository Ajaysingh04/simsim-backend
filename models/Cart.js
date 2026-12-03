import mongoose from 'mongoose';

const cartItemSchema = new mongoose.Schema(
  {
    product: { type: mongoose.Schema.Types.ObjectId, ref: 'Product' },
    productId: { type: String, required: true },
    name: { type: String, required: true },
    price: { type: Number, required: true },
    quantity: { type: Number, required: true, min: 1 },
    image: { type: String },
    isVeg: { type: Boolean, default: true },
    weight: { type: String }
  },
  { _id: false }
);

const cartSchema = new mongoose.Schema(
  {
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, unique: true, index: true },
    store: {
      id: { type: String },
      name: { type: String },
      distance: { type: Number }
    },
    items: [cartItemSchema],
    coupon: {
      code: { type: String },
      discountPercent: { type: Number },
      discountAmount: { type: Number }
    }
  },
  { timestamps: true }
);

const Cart = mongoose.model('Cart', cartSchema);
export default Cart;
