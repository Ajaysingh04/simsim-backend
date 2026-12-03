import mongoose from 'mongoose';
import Cart from '../models/Cart.js';
import Product from '../models/Product.js';

// @desc    Get user's persisted cart with live stock check
// @route   GET /api/cart
// @access  Private
export const getCart = async (req, res) => {
  try {
    const cart = await Cart.findOne({ user: req.user._id }).lean();
    if (!cart) {
      return res.json({ items: [], store: null, coupon: null, outOfStockIds: [] });
    }

    const outOfStockIds = [];
    const validIds = cart.items
      .map((i) => i.productId)
      .filter((id) => mongoose.Types.ObjectId.isValid(id));

    if (validIds.length > 0) {
      const dbProducts = await Product.find({ _id: { $in: validIds } })
        .select('inStock stockQuantity price')
        .lean();
      const map = new Map(dbProducts.map((p) => [p._id.toString(), p]));
      cart.items = cart.items.map((item) => {
        const live = map.get(item.productId);
        const available = live ? live.inStock !== false && (live.stockQuantity === undefined || live.stockQuantity > 0) : true;
        if (!available) outOfStockIds.push(item.productId);
        return {
          ...item,
          id: item.productId,
          price: live?.price ?? item.price,
          inStock: available
        };
      });
    }

    res.json({
      items: cart.items || [],
      store: cart.store || null,
      coupon: cart.coupon || null,
      outOfStockIds
    });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// @desc    Sync user's cart to database
// @route   POST /api/cart/sync
// @access  Private
export const syncCart = async (req, res) => {
  try {
    const { items = [], store = null, coupon = null } = req.body;
    const normalizedItems = items.map((item) => {
      const pid = String(item.id || item._id || item.productId || '');
      return {
        product: mongoose.Types.ObjectId.isValid(pid) ? pid : undefined,
        productId: pid,
        name: item.name || 'Item',
        price: Number(item.price || 0),
        quantity: Math.max(1, Number(item.quantity || 1)),
        image: item.image || '',
        isVeg: item.isVeg !== false,
        weight: item.weight || ''
      };
    }).filter((i) => i.productId);

    const cart = await Cart.findOneAndUpdate(
      { user: req.user._id },
      {
        user: req.user._id,
        store: store || null,
        items: normalizedItems,
        coupon: coupon || null
      },
      { upsert: true, new: true }
    );

    res.json({
      items: cart.items.map((i) => ({ ...i.toObject(), id: i.productId })),
      store: cart.store,
      coupon: cart.coupon
    });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// @desc    Clear user's cart in database
// @route   DELETE /api/cart
// @access  Private
export const clearServerCart = async (req, res) => {
  try {
    await Cart.findOneAndDelete({ user: req.user._id });
    res.json({ message: 'Cart cleared' });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};
