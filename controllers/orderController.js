import Order from '../models/Order.js';
import User from '../models/User.js';
import Product from '../models/Product.js';
import Store from '../models/Store.js';
import Coupon from '../models/Coupon.js';
import Settings from '../models/Settings.js';
import DeliveryAssignment from '../models/DeliveryAssignment.js';
import PaymentTransaction from '../models/PaymentTransaction.js';
import WalletTransaction from '../models/WalletTransaction.js';
import { notifyCustomer } from './notificationController.js';
import Stripe from 'stripe';
import Razorpay from 'razorpay';
import dotenv from 'dotenv';
import crypto from 'crypto';
import { isOrderPaymentSettled } from '../utils/orderEligibility.js';

dotenv.config();

// Initialize Stripe & Razorpay (with mock fallbacks)
const stripe = process.env.STRIPE_SECRET_KEY && !process.env.STRIPE_SECRET_KEY.includes('mock')
  ? new Stripe(process.env.STRIPE_SECRET_KEY)
  : null;

const razorpayKeyId = process.env.RAZORPAY_KEY_ID?.trim();
const razorpayKeySecret = process.env.RAZORPAY_KEY_SECRET?.trim();
const razorpay = razorpayKeyId && razorpayKeySecret &&
  !razorpayKeyId.includes('mock') && !razorpayKeyId.includes('your_') && !razorpayKeySecret.includes('your_')
  ? new Razorpay({ key_id: razorpayKeyId, key_secret: razorpayKeySecret })
  : null;

// @desc    Create Razorpay Intent (without saving DB order)
// @route   POST /api/orders/razorpay-intent
// @access  Private (JWT Access)
import mongoose from 'mongoose';

export const createRazorpayIntent = async (req, res) => {
  let { storeId, items, paymentMethod, couponCode } = req.body;

  try {
    const razorpayKeyId = process.env.RAZORPAY_KEY_ID?.trim();
    const razorpayKeySecret = process.env.RAZORPAY_KEY_SECRET?.trim();
    const hasLiveRazorpay = razorpayKeyId && razorpayKeySecret && !razorpayKeyId.includes('your_') && !razorpayKeySecret.includes('your_') && razorpay;
    if (!hasLiveRazorpay) {
      return res.status(503).json({
        code: 'PAYMENT_GATEWAY_NOT_CONFIGURED',
        message: 'Razorpay test credentials are not configured on the server.'
      });
    }

    if (!Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ message: 'No items in payment request.' });
    }

    let subtotal = 0;
    let productStoreId = null;
    for (const item of items) {
      const productId = item.productId || item.product || item.id || item._id;
      if (!mongoose.Types.ObjectId.isValid(productId)) {
        return res.status(400).json({ message: 'One or more cart items are no longer available. Remove them and choose items from the live catalog.' });
      }
      const quantity = Number(item.quantity);
      if (!Number.isInteger(quantity) || quantity <= 0) {
        return res.status(400).json({ message: 'Invalid item quantity.' });
      }
      const productItem = await Product.findById(productId).select('price store name');
      if (!productItem || !productItem.store) {
        return res.status(400).json({ message: 'A cart item is unavailable from a delivery store. Refresh the catalog and try again.' });
      }
      const itemStoreId = productItem.store.toString();
      if (productStoreId && productStoreId !== itemStoreId) {
        return res.status(400).json({ message: 'Your cart contains items from different stores. Place separate orders for each store.' });
      }
      productStoreId = itemStoreId;
      subtotal += Number(productItem.price) * quantity;
    }

    // Match the order creation path: prefer the real product store, then a valid
    // requested store, then the configured store. Never invent a store ID here.
    const store = productStoreId ? await Store.findById(productStoreId) : null;
    if (!store) return res.status(400).json({ message: 'The selected product store is unavailable. Refresh the catalog and try again.' });
    storeId = store._id.toString();

    let discount = 0;
    if (couponCode) {
      const coupon = await Coupon.findOne({ code: couponCode.toUpperCase(), isActive: true });
      if (coupon) {
        const now = new Date();
        if (now >= coupon.validFrom && now <= coupon.validTo && subtotal >= coupon.minOrderValue) {
          discount = Math.round((subtotal * coupon.discountPercent) / 100);
          if (coupon.maxDiscount && discount > coupon.maxDiscount) discount = coupon.maxDiscount;
        }
      }
    }

    const distance = store.distance || 2;
    const deliveryFee = subtotal >= 500 ? 0 : 40;
    const codCharge = paymentMethod === 'cod' ? 15 : 0;
    const extraDistanceSurcharge = distance > 5 ? Math.ceil(distance - 5) * 4.75 : 0;
    
    // Fetch custom charges from settings
    const settings = await Settings.findOne();
    const customCharges = settings?.customCharges?.filter(c => c.isActive && (c.season === 'all' || c.season === settings.activeSeason)) || [];
    let customChargesTotal = 0;
    customCharges.forEach(charge => {
      if (charge.type === 'percentage') {
        customChargesTotal += Math.round(subtotal * (charge.value / 100));
      } else {
        customChargesTotal += charge.value;
      }
    });

    const grandTotal = subtotal + deliveryFee + codCharge + extraDistanceSurcharge + customChargesTotal - discount;

    if (razorpay) {
      const rzpOrder = await razorpay.orders.create({
        amount: Math.round(grandTotal * 100), // paise
        currency: 'INR',
        receipt: `intent_${Date.now()}`
      });
      return res.status(200).json({
        razorpayOrderId: rzpOrder.id,
        amount: Math.round(grandTotal * 100),
        currency: 'INR',
        key: process.env.RAZORPAY_KEY_ID.trim()
      });
    } else {
      return res.status(503).json({
        code: 'PAYMENT_GATEWAY_NOT_CONFIGURED',
        message: 'Razorpay test credentials are not configured on the server.'
      });
    }
  } catch (error) {
    console.error("Razorpay Intent Error: ", error);
    res.status(500).json({ message: error.message });
  }
};

// @desc    Place a new checkout order and save verification details
// @route   POST /api/orders
// @access  Private (JWT Access)
export const createOrder = async (req, res) => {
  let { storeId, items, deliveryAddress, paymentMethod, couponCode, preVerified, razorpayPaymentDetails, idempotencyKey, deliveryInstructions, deliverySlot } = req.body;

  try {
    if (!items || items.length === 0) {
      return res.status(400).json({ message: 'No items in order' });
    }

    // Idempotency guard: prevent duplicate orders/payments on double-tap or retry
    if (idempotencyKey) {
      const existingTx = await PaymentTransaction.findOne({ idempotencyKey }).populate('order');
      if (existingTx?.order) {
        const existingPopulated = await Order.findById(existingTx.order._id)
          .populate('store', 'name bannerImage distance address owner')
          .populate('user', 'name email phone')
          .populate('items.product', 'name image price isVeg');
        return res.status(200).json({
          message: 'Order already processed',
          order: existingPopulated || existingTx.order,
          duplicatePrevented: true
        });
      }
    }

    // 1. Resolve actual store from product items if storeId is missing, invalid or fallback
    let resolvedStoreId = null;
    for (const item of items) {
      const productId = item.productId || item.product || item.id || item._id;
      if (!mongoose.Types.ObjectId.isValid(productId)) {
        return res.status(400).json({ message: 'One or more cart items are no longer available. Refresh the live catalog and try again.' });
      }
      const quantity = Number(item.quantity);
      if (!Number.isInteger(quantity) || quantity <= 0) {
        return res.status(400).json({ message: 'Invalid item quantity.' });
      }
      const productDoc = await Product.findById(productId).select('store');
      if (!productDoc?.store) {
        return res.status(400).json({ message: 'A cart item is unavailable from a delivery store. Refresh the catalog and try again.' });
      }
      const itemStoreId = productDoc.store.toString();
      if (resolvedStoreId && resolvedStoreId !== itemStoreId) {
        return res.status(400).json({ message: 'Your cart contains items from different stores. Place separate orders for each store.' });
      }
      resolvedStoreId = itemStoreId;
    }

    if (resolvedStoreId && mongoose.Types.ObjectId.isValid(resolvedStoreId)) {
      for (const item of items) {
        const productId = item.productId || item.product || item.id || item._id;
        if (!mongoose.Types.ObjectId.isValid(productId)) {
          return res.status(400).json({ message: 'One or more cart items are no longer available. Refresh the live catalog and try again.' });
        }
        const productDoc = await Product.findById(productId).select('store');
        if (!productDoc?.store || productDoc.store.toString() !== resolvedStoreId) {
          return res.status(400).json({ message: 'Your cart contains unavailable items or items from different stores. Refresh the catalog and try again.' });
        }
      }
      storeId = resolvedStoreId;
    } else {
      return res.status(400).json({ message: 'Could not identify the store for these cart items. Refresh the live catalog and try again.' });
    }

    // 1. Calculate subtotals and pull product item details
    let subtotal = 0;
    const dbItems = [];

    for (const item of items) {
      let productItem = null;
      const productId = item.productId || item.product || item.id || item._id;
      if (mongoose.Types.ObjectId.isValid(productId)) {
        productItem = await Product.findById(productId);
      }
      
      if (productItem) {
        subtotal += productItem.price * item.quantity;
        dbItems.push({
          product: productItem._id,
          quantity: item.quantity,
          price: productItem.price
        });
      } else {
        // Seamless Quick Commerce Fallback: Map to store product or generate item entry without rejecting 404
        const fallbackProd = await Product.findOne({}) || null;
        const itemPrice = item.price || (fallbackProd ? fallbackProd.price : 120);
        subtotal += itemPrice * item.quantity;
        dbItems.push({
          product: fallbackProd ? fallbackProd._id : new mongoose.Types.ObjectId(),
          quantity: item.quantity,
          price: itemPrice
        });
      }
    }

    // 2. Coupon Validation
    let discount = 0;
    let couponAppliedId = null;

    if (couponCode) {
      const coupon = await Coupon.findOne({ code: couponCode.toUpperCase(), isActive: true });
      if (coupon) {
        const now = new Date();
        const withinDates = (!coupon.validFrom || now >= coupon.validFrom) && (!coupon.validTo || now <= coupon.validTo);
        const withinTotalLimit = !coupon.usageLimit || coupon.usedCount < coupon.usageLimit;
        const userEntry = (coupon.usedBy || []).find((u) => u.user && u.user.toString() === String(orderUserId));
        const withinUserLimit = !coupon.perUserLimit || !userEntry || userEntry.count < coupon.perUserLimit;
        let passesFirstOrder = true;
        if (coupon.firstOrderOnly && orderUserId) {
          const prior = await Order.countDocuments({ user: orderUserId, status: { $ne: 'cancelled' } });
          if (prior > 0) passesFirstOrder = false;
        }

        if (withinDates && withinTotalLimit && withinUserLimit && passesFirstOrder && subtotal >= (coupon.minOrderValue || 0)) {
          if (coupon.discountType === 'flat') {
            discount = Math.min(subtotal, Number(coupon.discountValue || 0));
          } else {
            const pct = Number(coupon.discountValue || coupon.discountPercent || 0);
            discount = Math.round((subtotal * pct) / 100);
            if (coupon.maxDiscount && discount > coupon.maxDiscount) {
              discount = coupon.maxDiscount;
            }
          }
          couponAppliedId = coupon._id;

          coupon.usedCount = (coupon.usedCount || 0) + 1;
          if (orderUserId) {
            if (userEntry) userEntry.count += 1;
            else coupon.usedBy.push({ user: orderUserId, count: 1 });
          }
          await coupon.save().catch(() => {});
        }
      }
    }

    let distance = 2;
    if (mongoose.Types.ObjectId.isValid(storeId)) {
      const store = await Store.findById(storeId);
      if (store) distance = store.distance || 2;
    }
    
    const deliveryFee = subtotal >= 500 ? 0 : 40; // Free delivery above 500
    
    // Calculate COD Charge (5 rupees per km)
    const codCharge = paymentMethod === 'cod' ? 15 : 0;
    const extraDistanceSurcharge = distance > 5 ? Math.ceil(distance - 5) * 4.75 : 0;
    
    // Calculate Custom Charges (incl GST)
    const settings = await Settings.findOne();
    const activeCustomCharges = settings?.customCharges?.filter(c => c.isActive && (c.season === 'all' || c.season === settings.activeSeason)) || [];
    let customChargesTotal = 0;
    const appliedCharges = [];
    
    activeCustomCharges.forEach(charge => {
      let amt = 0;
      if (charge.type === 'percentage') {
        amt = Math.round(subtotal * (charge.value / 100));
      } else {
        amt = charge.value;
      }
      customChargesTotal += amt;
      appliedCharges.push({ name: charge.name, amount: amt });
    });

    const grandTotal = subtotal + deliveryFee + codCharge + extraDistanceSurcharge + customChargesTotal - discount;

    // Normalize delivery address
    const normalizedAddress = {
      street: typeof deliveryAddress === 'string'
        ? deliveryAddress
        : (deliveryAddress?.street || deliveryAddress?.address || deliveryAddress?.formattedAddress || 'Customer Address'),
      city: typeof deliveryAddress === 'object' && deliveryAddress?.city ? deliveryAddress.city : 'Noida',
      state: typeof deliveryAddress === 'object' && deliveryAddress?.state ? deliveryAddress.state : 'Uttar Pradesh',
      zipCode: typeof deliveryAddress === 'object' ? (deliveryAddress.zipCode || deliveryAddress.pincode || deliveryAddress.postalCode || '201301') : '201301'
    };

    // Normalize payment method
    let normalizedPaymentMethod = (paymentMethod || 'upi').toLowerCase();
    if (!['cod', 'card', 'upi', 'online', 'wallet', 'netbanking'].includes(normalizedPaymentMethod)) {
      normalizedPaymentMethod = 'upi';
    }

    // 4. Resolve Customer User ID and exact Customer details
    let resolvedCustomerName = req.body.customerName || req.body.user?.name || req.body.deliveryAddress?.customerName || req.user?.name || 'Customer';
    resolvedCustomerName = resolvedCustomerName.replace(/\s*\(Demo\)/gi, '').replace(/\bDemo\b/gi, '').trim() || 'Customer';
    const resolvedCustomerPhone = req.body.customerPhone || req.body.user?.phone || req.body.deliveryAddress?.customerPhone || req.body.deliveryAddress?.phone || req.user?.phone || '+91 98765 43210';
    const resolvedCustomerEmail = req.body.customerEmail || req.body.user?.email || req.user?.email || 'customer@simsim.com';

    let orderUserId = req.user?._id;
    if (!orderUserId) {
      const customerEmail = resolvedCustomerEmail;
      let defaultUser = await User.findOne({ email: customerEmail });
      if (!defaultUser) {
        defaultUser = await User.findOne({ role: 'user' });
      }
      if (!defaultUser) {
        defaultUser = await User.create({
          name: resolvedCustomerName,
          email: customerEmail,
          phone: resolvedCustomerPhone,
          role: 'user',
          password: 'SimSimUser123!'
        });
      } else if (defaultUser.name && (defaultUser.name.includes('Demo') || defaultUser.name === 'Customer')) {
        defaultUser.name = resolvedCustomerName;
        await defaultUser.save();
      }
      orderUserId = defaultUser._id;
    }

    // 4. Create Order database record
    const order = await Order.create({
      user: orderUserId,
      customerName: resolvedCustomerName,
      customerPhone: resolvedCustomerPhone,
      customerEmail: resolvedCustomerEmail,
      store: storeId,
      items: dbItems,
      deliveryAddress: normalizedAddress,
      billDetails: {
        subtotal,
        deliveryFee,
        tax: 0, // Migrated to appliedCharges
        codCharge,
        extraDistanceSurcharge,
        appliedCharges,
        discount,
        grandTotal
      },
      couponApplied: couponAppliedId,
      deliveryInstructions: deliveryInstructions || '',
      deliverySlot: deliverySlot || 'express_10_min',
      pickupCode: crypto.randomInt(100000, 1000000).toString(),
      deliveryOtp: crypto.randomInt(1000, 10000).toString(),
      status: normalizedPaymentMethod === 'cod' ? 'placed' : 'pending_payment',
      paymentDetails: {
        method: normalizedPaymentMethod,
        status: 'pending',
        gateway: normalizedPaymentMethod === 'cod' ? 'none' : 'razorpay'
      }
    });

    // 4b. Quick Commerce: Decrement Inventory Stock & Emit Real-time Stock Alerts
    for (const item of dbItems) {
      if (item.product) {
        await Product.findByIdAndUpdate(item.product, {
          $inc: { stockQuantity: -item.quantity, soldCount: item.quantity }
        });

        const updatedProduct = await Product.findById(item.product).populate('category', 'name');
        if (updatedProduct) {
          if (updatedProduct.stockQuantity <= 0) {
            updatedProduct.stockQuantity = 0;
          }
          if (updatedProduct.stockQuantity < 50) {
            updatedProduct.inStock = false;
            await updatedProduct.save();
          }
          if (global.io) {
            global.io.emit('productStockUpdated', {
              productId: updatedProduct._id,
              stockQuantity: updatedProduct.stockQuantity,
              inStock: updatedProduct.inStock
            });
            if (updatedProduct.stockQuantity < 50 || !updatedProduct.inStock) {
              const catName = updatedProduct.category?.name || 'Catalog';
              global.io.to('admin_room').emit('vendorOutOfStockAlert', {
                productId: updatedProduct._id,
                productName: updatedProduct.name,
                categoryName: catName,
                message: `Your ${catName} item "${updatedProduct.name}" is out of stock (${updatedProduct.stockQuantity} pcs left)!`,
                createdAt: new Date().toISOString()
              });
            }
          }
        }
      }
    }

    // 5. Server-side Payment Verification (never trust client preVerified without HMAC signature)
    let isSignatureVerified = false;
    if (normalizedPaymentMethod === 'wallet') {
      const walletUser = await User.findById(orderUserId);
      if (!walletUser || (walletUser.walletBalance || 0) < grandTotal) {
        await Order.findByIdAndDelete(order._id).catch(() => {});
        return res.status(400).json({
          message: `Insufficient ZELZI Wallet balance. Available: ₹${walletUser?.walletBalance || 0}, Required: ₹${grandTotal}`
        });
      }
      walletUser.walletBalance -= grandTotal;
      await walletUser.save();
      isSignatureVerified = true;
      order.status = 'placed';
      order.paymentDetails.status = 'paid';
      order.paymentDetails.gateway = 'none';
      order.paymentDetails.paymentId = `WLT_ORD_${Date.now()}`;
      await order.save();
      await WalletTransaction.create({
        user: walletUser._id,
        type: 'debit',
        amount: grandTotal,
        balanceAfter: walletUser.walletBalance,
        reason: `Order payment #${String(order._id).slice(-6).toUpperCase()}`,
        orderId: order._id,
        paymentId: order.paymentDetails.paymentId
      }).catch(() => {});
    } else if (normalizedPaymentMethod !== 'cod' && razorpayPaymentDetails) {
      const hasRzpSig =
        razorpayPaymentDetails.razorpay_order_id &&
        razorpayPaymentDetails.razorpay_payment_id &&
        razorpayPaymentDetails.razorpay_signature;

      if (hasRzpSig && process.env.RAZORPAY_KEY_SECRET) {
        const sign = `${razorpayPaymentDetails.razorpay_order_id}|${razorpayPaymentDetails.razorpay_payment_id}`;
        const expectedSign = crypto
          .createHmac('sha256', process.env.RAZORPAY_KEY_SECRET)
          .update(sign)
          .digest('hex');

        if (razorpayPaymentDetails.razorpay_signature !== expectedSign) {
          await PaymentTransaction.create({
            order: order._id,
            user: orderUserId,
            idempotencyKey: idempotencyKey || undefined,
            gateway: 'razorpay',
            method: normalizedPaymentMethod,
            razorpayOrderId: razorpayPaymentDetails.razorpay_order_id,
            razorpayPaymentId: razorpayPaymentDetails.razorpay_payment_id,
            amount: grandTotal,
            status: 'failed',
            failureReason: 'Invalid Razorpay signature'
          }).catch(() => {});
          return res.status(400).json({ message: 'Invalid payment signature' });
        }

        isSignatureVerified = true;
        order.status = 'placed';
        order.paymentDetails.status = 'paid';
        order.paymentDetails.paymentId = razorpayPaymentDetails.razorpay_payment_id;
        await order.save();
      } else if (
        process.env.ALLOW_DEMO_TOKENS === 'true' &&
        process.env.NODE_ENV !== 'production' &&
        preVerified
      ) {
        isSignatureVerified = true;
        order.status = 'placed';
        order.paymentDetails.status = 'paid';
        order.paymentDetails.paymentId = razorpayPaymentDetails.razorpay_payment_id || `dev_rzp_${Date.now()}`;
        await order.save();
      }
    }

    await PaymentTransaction.create({
      order: order._id,
      user: orderUserId,
      idempotencyKey: idempotencyKey || undefined,
      gateway: normalizedPaymentMethod === 'cod' ? 'cod' : 'razorpay',
      method: normalizedPaymentMethod,
      razorpayOrderId: razorpayPaymentDetails?.razorpay_order_id,
      razorpayPaymentId: order.paymentDetails.paymentId,
      razorpaySignature: isSignatureVerified ? razorpayPaymentDetails?.razorpay_signature : undefined,
      amount: grandTotal,
      status: normalizedPaymentMethod === 'cod' ? 'pending' : (isSignatureVerified ? 'paid' : 'created')
    }).catch(() => {});

    await order.populate('deliveryPartner', 'name phone avatar');
    await order.populate('user', 'name phone email avatar');

    await notifyCustomer({
      userId: orderUserId,
      title: isSignatureVerified ? 'Order & Payment Confirmed' : 'Order Placed',
      message: `Your ZELZI order #${String(order._id).slice(-6).toUpperCase()} for ₹${grandTotal} has been placed.`,
      type: 'order',
      orderId: order._id
    });

    // Populate the newly created order so frontend gets full item & store info
    const populatedOrder = await Order.findById(order._id)
      .populate('store', 'name bannerImage distance address owner')
      .populate('user', 'name email phone')
      .populate('items.product', 'name image price isVeg');

    // Trigger websocket for vendor, delivery partners and admins to pick it up in real time
    const rawOrderObj = populatedOrder ? populatedOrder.toObject() : order.toObject();
    const orderData = {
      ...rawOrderObj,
      orderNumber: rawOrderObj.orderNumber || `SIM-${(rawOrderObj._id).toString().slice(-4).toUpperCase()}`,
      totalAmount: rawOrderObj.billDetails?.grandTotal || grandTotal,
      user: {
        _id: rawOrderObj.user?._id || orderUserId,
        name: resolvedCustomerName,
        phone: resolvedCustomerPhone,
        email: resolvedCustomerEmail
      },
      deliveryAddress: typeof rawOrderObj.deliveryAddress === 'string'
        ? rawOrderObj.deliveryAddress
        : (rawOrderObj.deliveryAddress?.street || 'Sector 62, Noida')
    };

    if (global.io) {
      // Order details are visible only to the owning store and administrators.
      if (storeId) {
        const storeRoom = global.io.to(`store_${storeId}`);
        storeRoom.emit('newOrder', orderData);
        storeRoom.emit('newOrderReceived', orderData);
        storeRoom.emit('new_order', orderData);
      }

      global.io.to('admin_room').emit('adminNotification', {
        title: 'New Order Received',
        message: `Order #${(order._id).toString().slice(-6).toUpperCase()} received from ${populatedOrder?.user?.name || 'Customer'}.`,
        date: new Date().toISOString()
      });
    }

    // Return populated order
    res.status(201).json({ order: populatedOrder || order });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// @desc    Get order details by ID
// @route   GET /api/orders/:id
// @access  Private (JWT Access)
export const getOrderById = async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(404).json({ message: 'Order not found' });
    }

    const order = await Order.findById(req.params.id).select('+deliveryOtp')
      .populate('user', 'name email phone avatar')
      .populate('store', 'name bannerImage description distance deliveryTime')
      .populate('items.product', 'name image isVeg')
      .populate('deliveryPartner', 'name phone avatar');

    if (!order) {
      return res.status(404).json({ message: 'Order not found' });
    }

    if (req.user.role === 'user' && String(order.user?._id || order.user) !== String(req.user._id)) {
      return res.status(403).json({ message: 'You cannot access this order.' });
    }
    if (req.user.role === 'delivery' && String(order.deliveryPartner?._id || order.deliveryPartner || '') !== String(req.user._id)) {
      return res.status(403).json({ message: 'This order is not assigned to you.' });
    }
    if (req.user.role === 'partner') {
      const store = await Store.findOne({
        $or: [{ owner: req.user._id }, { vendor: req.user._id }, { partner: req.user._id }, { user: req.user._id }]
      }).select('_id');
      if (!store || String(order.store?._id || order.store) !== String(store._id)) {
        return res.status(403).json({ message: 'This order does not belong to your store.' });
      }
    }
    if (!['admin', 'user', 'delivery', 'partner'].includes(req.user.role)) {
      return res.status(403).json({ message: 'You cannot access this order.' });
    }

    res.json(order);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// @desc    Return the customer delivery PIN for their own order
// @route   GET /api/orders/:id/delivery-pin
export const getCustomerDeliveryPin = async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(404).json({ message: 'Order not found' });
    }
    const order = await Order.findById(req.params.id).select('user status deliveredAt +deliveryOtp');
    if (!order) return res.status(404).json({ message: 'Order not found' });
    if (req.user?.role !== 'user' || String(order.user) !== String(req.user._id)) {
      return res.status(403).json({ message: 'Only the customer who placed this order can view its delivery PIN.' });
    }
    if (['delivered', 'cancelled'].includes(order.status)) {
      return res.status(409).json({ message: 'This order is no longer awaiting delivery verification.' });
    }
    if (!/^\d{4}$/.test(order.deliveryOtp || '')) {
      return res.status(404).json({ message: 'Delivery PIN is not available for this order yet.' });
    }
    return res.json({ orderId: order._id, status: order.status, deliveryOtp: order.deliveryOtp });
  } catch (error) {
    return res.status(500).json({ message: error.message });
  }
};

// @desc    Get logged in user orders
// @route   GET /api/orders/myorders
// @access  Private (JWT Access)
export const getMyOrders = async (req, res) => {
  try {
    const query = req.user?._id ? { user: req.user._id } : {};
    const orders = await Order.find(query).select('+deliveryOtp')
      .populate('user', 'name email phone avatar')
      .populate('store', 'name bannerImage')
      .populate('items.product', 'name price image')
      .populate('deliveryPartner', 'name phone avatar')
      .sort({ createdAt: -1 })
      .limit(50);
    res.json(orders);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// @desc    Get all orders (Admin only)
// @route   GET /api/orders/admin/all
// @access  Private/Admin
export const getAllOrders = async (req, res) => {
  try {
    const orders = await Order.find({})
      .populate('store', 'name bannerImage')
      .populate('user', 'name email phone avatar')
      .populate('deliveryPartner', 'name phone avatar')
      .sort({ createdAt: -1 });
    const assignments = await DeliveryAssignment.find({ orderId: { $in: orders.map((order) => order._id) } })
      .select('orderId deliveryPartnerId assignmentStatus assignedAt acceptedAt arrivedAt pickupOtpVerification.isVerified pickupOtpVerification.verifiedAt pickupOtpVerification.verifiedBy pickedUpAt deliveredAt failureReason issueReported handoverNotes estimatedDeliveryTime')
      .populate('deliveryPartnerId', 'name phone avatar')
      .lean();
    const assignmentByOrderId = new Map(assignments.map((assignment) => [String(assignment.orderId), assignment]));
    res.json(orders.map((order) => ({
      ...order.toObject(),
      deliveryAssignment: assignmentByOrderId.get(String(order._id)) || null
    })));
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// @desc    Get orders for Store Partner
// @route   GET /api/orders/partner
// @access  Private/Partner
export const getPartnerOrders = async (req, res) => {
  try {
    // 1. Find all stores owned by this partner or where partner is staff
    const stores = await Store.find({
      $or: [
        { owner: req.user._id },
        { 'staff.user': req.user._id }
      ]
    });
    const storeIds = stores.map(r => r._id);
    
    // 2. Find all orders belonging to those stores
    let query = { store: { $in: storeIds } };
    if (req.user.role === 'admin' && storeIds.length === 0) {
      query = {}; // Admin can view all
    }

    const orders = await Order.find(query)
      .populate('user', 'name email phone avatar')
      .populate('deliveryPartner', 'name phone avatar')
      .populate('items.product', 'name image isVeg')
      .sort({ createdAt: -1 });
      
    res.json(orders);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// @desc    Get delivery partner assigned orders
// @route   GET /api/delivery/assigned
// @access  Private/Delivery
export const getAssignedOrders = async (req, res) => {
  try {
    const userId = req.user?._id;
    const activeStatuses = [
      'pending_payment',
      'placed',
      'confirmed',
      'preparing',
      'ready',
      'ready_for_pickup',
      'accepted',
      'searching_rider',
      'rider_assigned',
      'picked_up',
      'out_for_delivery',
      'out-for-delivery'
    ];
    const recentCutoff = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const query = {
      $and: [
        {
          $or: [
            { deliveryPartner: userId, status: { $in: activeStatuses } },
            { deliveryPartner: null, status: { $in: ['ready_for_pickup', 'rider_assigned'] }, createdAt: { $gte: recentCutoff } }
          ]
        },
        {
          $or: [
            { 'paymentDetails.method': 'cod' },
            { 'paymentDetails.status': { $in: ['paid', 'completed'] } }
          ]
        }
      ]
    };

    const orders = await Order.find(query).select('+deliveryOtp +pickupCode')
      .populate('store', 'name bannerImage coordinates deliveryAddress address')
      .populate('user', 'name phone email avatar')
      .populate('deliveryPartner', 'name phone avatar')
      .populate('items.product', 'name price image')
      .sort({ createdAt: -1 })
      .limit(30);

    const assignments = await DeliveryAssignment.find({ orderId: { $in: orders.map((order) => order._id) } })
      .select('orderId assignmentStatus arrivedAt')
      .lean();
    const assignmentByOrderId = new Map(assignments.map((assignment) => [String(assignment.orderId), assignment]));
    const normalized = orders.map(o => {
      const obj = o.toObject ? o.toObject() : o;
      const assignment = assignmentByOrderId.get(String(obj._id));
      const isAssignedToThisRider = String(obj.deliveryPartner?._id || obj.deliveryPartner || '') === String(userId);
      return {
        ...obj,
        deliveryOtp: isAssignedToThisRider ? obj.deliveryOtp : undefined,
        pickupCode: isAssignedToThisRider ? obj.pickupCode : undefined,
        user: isAssignedToThisRider ? obj.user : undefined,
        customerName: isAssignedToThisRider ? ((obj.user?.name || obj.customerName || 'Customer').replace(/\s*\(Demo\)/gi, '').trim()) : undefined,
        customerPhone: isAssignedToThisRider ? (obj.user?.phone || obj.customerPhone) : undefined,
        deliveryAddress: isAssignedToThisRider ? obj.deliveryAddress : undefined,
        orderNumber: obj.orderNumber || `ZEL-${(obj._id || '').toString().slice(-4).toUpperCase()}`,
        totalAmount: obj.totalAmount || obj.billDetails?.grandTotal || 0,
        assignmentStatus: assignment?.assignmentStatus || null,
        arrivedAt: assignment?.arrivedAt || null,
        customerAvatar: isAssignedToThisRider ? (obj.user?.avatar || '') : '',
        store: obj.store ? {
          _id: obj.store._id,
          name: obj.store.name,
          address: obj.store.address || obj.store.deliveryAddress,
          deliveryAddress: typeof (obj.store.address || obj.store.deliveryAddress) === 'string'
            ? (obj.store.address || obj.store.deliveryAddress)
            : [
                (obj.store.address || obj.store.deliveryAddress)?.street,
                (obj.store.address || obj.store.deliveryAddress)?.city,
                (obj.store.address || obj.store.deliveryAddress)?.state,
                (obj.store.address || obj.store.deliveryAddress)?.zipCode
              ].filter(Boolean).join(', '),
          coordinates: obj.store.coordinates
        } : undefined
      };
    });

    res.json(normalized);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// @desc    Update order status
// @route   PUT /api/orders/:id/status
// @access  Private/Admin or Delivery
export const updateOrderStatus = async (req, res) => {
  const { status, paymentStatus, deliveryPartnerId, codPaidViaQr, codCashCollected, deliveryOtp } = req.body;

  try {
    const orderQuery = Order.findById(req.params.id);
    if (req.user?.role === 'delivery') orderQuery.select('+deliveryOtp +pickupCode');
    const order = await orderQuery
      .populate('store', 'name bannerImage coordinates deliveryAddress')
      .populate('user', 'name phone email');
    if (!order) {
      return res.status(404).json({ message: 'Order not found' });
    }

    const role = req.user?.role;
    const riderAssignment = role === 'delivery'
      ? await DeliveryAssignment.findOne({ orderId: order._id }).select('assignmentStatus')
      : null;
    if (!['admin', 'partner', 'delivery'].includes(role)) {
      return res.status(403).json({ message: 'You are not allowed to update order status.' });
    }

    if (role === 'partner') {
      const Store = (await import('../models/Store.js')).default;
      const store = await Store.findOne({
        $or: [
          { owner: req.user._id },
          { vendor: req.user._id },
          { partner: req.user._id },
          { user: req.user._id }
        ]
      }).select('_id');
      if (!store || order.store?._id?.toString() !== store._id.toString()) {
        return res.status(403).json({ message: 'This order does not belong to your store.' });
      }
      const partnerStatuses = ['confirmed', 'preparing', 'ready', 'ready_for_pickup', 'picked_up', 'cancelled'];
      if (status && !partnerStatuses.includes(status)) {
        return res.status(403).json({ message: 'Your role cannot set this order status.' });
      }
      if (['confirmed', 'preparing', 'ready', 'ready_for_pickup'].includes(status) && !isOrderPaymentSettled(order.paymentDetails)) {
        return res.status(409).json({ message: 'This order is waiting for verified payment and cannot be prepared or dispatched yet.' });
      }
    }

    if (role === 'delivery') {
      if (!isOrderPaymentSettled(order.paymentDetails)) {
        return res.status(409).json({ message: 'This order is waiting for verified payment and cannot be dispatched yet.' });
      }
      const assignedRiderId = order.deliveryPartner?._id || order.deliveryPartner;
      const isAssignedRider = String(assignedRiderId || '') === String(req.user._id);
      const canClaim = !order.deliveryPartner && status === 'rider_assigned' &&
        ['ready_for_pickup', 'rider_assigned'].includes(order.status) &&
        Boolean(order.pickupCode) &&
        ['PENDING', 'ASSIGNMENT_REQUESTED'].includes(riderAssignment?.assignmentStatus);
      if (!isAssignedRider && !canClaim) {
        return res.status(403).json({ message: 'This order is assigned to another delivery partner.' });
      }
      const deliveryStatuses = ['rider_assigned', 'delivered'];
      if (status && !deliveryStatuses.includes(status)) {
        return res.status(403).json({ message: 'Your role cannot set this order status.' });
      }
      if (status === 'delivered' && (!order.deliveryOtp || String(deliveryOtp || '').trim() !== order.deliveryOtp)) {
        return res.status(400).json({ message: 'A valid customer delivery PIN is required.' });
      }
      if (status === 'delivered' && order.paymentDetails?.method === 'cod' && !codPaidViaQr && !codCashCollected) {
        return res.status(400).json({ message: 'Confirm that COD cash was collected before completing delivery.' });
      }
    }
    if (status) {
      order.status = status;
      if (status === 'out-for-delivery' && !order.pickedUpAt) order.pickedUpAt = new Date();
      if (status === 'delivered') {
        order.deliveredAt = new Date();
        if (codPaidViaQr) {
          order.codPaidViaQr = true;
          order.paymentDetails.status = 'completed';
        }
        if (codCashCollected && order.paymentDetails?.method === 'cod') {
          order.codCashCollected = true;
          order.codCashCollectedAt = new Date();
          order.paymentDetails.status = 'completed';
        }
      }
    }
    if (role === 'admin' && paymentStatus) order.paymentDetails.status = paymentStatus;
    if (role === 'admin' && deliveryPartnerId) order.deliveryPartner = deliveryPartnerId;
    else if (role === 'delivery' && req.user?._id && !order.deliveryPartner) {
      order.deliveryPartner = req.user._id;
    }

    await order.save();
    if (role === 'delivery' && status === 'rider_assigned') {
      await DeliveryAssignment.findOneAndUpdate(
        { orderId: order._id, assignmentStatus: { $in: ['PENDING', 'ASSIGNMENT_REQUESTED'] } },
        {
          assignmentStatus: 'ACCEPTED',
          deliveryPartnerId: req.user._id,
          acceptedAt: new Date(),
          assignedAt: new Date()
        }
      );
    }
    if (role === 'delivery' && status === 'delivered') {
      await DeliveryAssignment.findOneAndUpdate(
        { orderId: order._id },
        {
          assignmentStatus: 'DELIVERED',
          deliveryPartnerId: req.user._id,
          deliveredAt: order.deliveredAt
        }
      );
    }
    await order.populate('deliveryPartner', 'name phone avatar');
    await order.populate('user', 'name phone email avatar');

    // Trigger websocket status dispatch hook
    if (global.io) {
      global.io.to(`order_${order._id}`).emit('orderStatusUpdated', {
        orderId: order._id,
        status: order.status,
        paymentStatus: order.paymentDetails.status,
        deliveryPartner: order.deliveryPartner,
        pickedUpAt: order.pickedUpAt,
        deliveredAt: order.deliveredAt,
        codPaidViaQr: order.codPaidViaQr,
        codCashCollected: order.codCashCollected
      });

      // Emit to admin dashboard
      global.io.to('admin_room').emit('adminOrderUpdate', {
        orderId: order._id,
        status: order.status,
        paymentStatus: order.paymentDetails.status,
        pickedUpAt: order.pickedUpAt,
        deliveredAt: order.deliveredAt,
        deliveryPartner: order.deliveryPartner,
        codPaidViaQr: order.codPaidViaQr,
        codCashCollected: order.codCashCollected
      });

      // Send live notification popup to Admin
      const riderName = req.user?.name || 'Delivery Partner';
      let notifTitle = 'Order Update';
      let notifMsg = `Order #${String(order._id).slice(-6)} is now ${order.status}`;

      if (order.status === 'confirmed') {
        notifTitle = 'Order Claimed';
        notifMsg = `${riderName} accepted order #${String(order._id).slice(-6)}`;
      } else if (role === 'delivery' && order.status === 'rider_assigned') {
        notifTitle = 'Rider Accepted Delivery';
        notifMsg = `${riderName} accepted delivery #${String(order._id).slice(-6)}`;
      } else if (order.status === 'out-for-delivery') {
        notifTitle = 'Out For Delivery';
        notifMsg = `${riderName} picked up order #${String(order._id).slice(-6)} and is on the way!`;
      } else if (order.status === 'delivered') {
        notifTitle = 'Order Delivered';
        notifMsg = `${riderName} successfully delivered order #${String(order._id).slice(-6)}`;
      }

      global.io.to('admin_room').emit('adminNotification', {
        title: notifTitle,
        message: notifMsg,
        orderId: order._id,
        status: order.status,
        date: new Date()
      });

      // If it became preparing or ready, let delivery partners know!
      if (order.status === 'ready_for_pickup' && !order.deliveryPartner && order.pickupCode) {
        global.io.to('delivery_partners').emit('newOrderAvailable', {
          _id: order._id,
          orderNumber: order.orderNumber,
          status: order.status,
          totalAmount: order.billDetails?.grandTotal || order.totalAmount || 0,
          deliveryFee: order.billDetails?.deliveryFee || 40,
          payout: order.billDetails?.deliveryFee || 40,
          paymentDetails: { method: order.paymentDetails?.method, status: order.paymentDetails?.status },
          store: order.store
        });
      }
    }

    const custMsgMap = {
      confirmed: ['Order Accepted', `Store accepted your order #${String(order._id).slice(-6).toUpperCase()}.`],
      preparing: ['Packing Started', `Your order #${String(order._id).slice(-6).toUpperCase()} is being packed.`],
      ready: ['Ready for Dispatch', `Your order #${String(order._id).slice(-6).toUpperCase()} is packed and waiting for a rider.`],
      rider_assigned: ['Rider Assigned', `A delivery partner has been assigned to order #${String(order._id).slice(-6).toUpperCase()}.`],
      'out-for-delivery': ['Out for Delivery', `Your rider is on the way with order #${String(order._id).slice(-6).toUpperCase()}!`],
      out_for_delivery: ['Out for Delivery', `Your rider is on the way with order #${String(order._id).slice(-6).toUpperCase()}!`],
      arrived: ['Rider Arrived', `Your rider has reached your location for order #${String(order._id).slice(-6).toUpperCase()}.`],
      delivered: ['Order Delivered', `Order #${String(order._id).slice(-6).toUpperCase()} has been delivered. Enjoy!`],
      cancelled: ['Order Cancelled', `Order #${String(order._id).slice(-6).toUpperCase()} was cancelled.`]
    };
    const custPair = custMsgMap[order.status];
    if (custPair && order.user) {
      await notifyCustomer({
        userId: order.user._id || order.user,
        title: custPair[0],
        message: custPair[1],
        type: 'order',
        orderId: order._id
      });
    }

    res.json(order);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// @desc    Persist rider arrival at the assigned store before pickup verification
// @route   POST /api/orders/:id/arrived-at-store
// @access  Private/Delivery
export const markRiderArrivedAtStore = async (req, res) => {
  try {
    const order = await Order.findById(req.params.id).select('_id store status deliveryPartner paymentDetails');
    if (!order) return res.status(404).json({ message: 'Order not found.' });
    if (String(order.deliveryPartner || '') !== String(req.user?._id || '')) {
      return res.status(403).json({ message: 'This order is assigned to another delivery partner.' });
    }
    if (!isOrderPaymentSettled(order.paymentDetails)) {
      return res.status(409).json({ message: 'This order is not eligible for pickup.' });
    }
    if (!['rider_assigned', 'ready_for_pickup'].includes(order.status)) {
      return res.status(409).json({ message: 'This order is not waiting at the store for pickup.' });
    }
    const assignment = await DeliveryAssignment.findOne({ orderId: order._id, deliveryPartnerId: req.user._id });
    if (!assignment || !['ACCEPTED', 'ARRIVING', 'ARRIVED'].includes(assignment.assignmentStatus)) {
      return res.status(409).json({ message: 'Accept the pickup request before marking store arrival.' });
    }
    assignment.assignmentStatus = 'ARRIVED';
    assignment.arrivedAt = assignment.arrivedAt || new Date();
    await assignment.save();
    if (global.io) {
      const update = { orderId: order._id, assignmentStatus: assignment.assignmentStatus, arrivedAt: assignment.arrivedAt };
      global.io.to('admin_room').emit('adminOrderUpdate', update);
      global.io.to(`store_${order.store}`).emit(`order_${order._id}_delivery`, update);
    }
    return res.json({ message: 'Store arrival recorded. Verify the pickup code with the vendor.', orderId: order._id, assignmentStatus: assignment.assignmentStatus, arrivedAt: assignment.arrivedAt });
  } catch (error) {
    return res.status(500).json({ message: error.message });
  }
};

// @desc    Store Pickup QR Scan by Delivery Partner
// @route   POST /api/orders/:id/pickup-scan
// @access  Private/Delivery or Admin or Partner
export const pickupScanOrder = async (req, res) => {
  try {
    const { pickupCode } = req.body || {};
    const order = await Order.findById(req.params.id).select('+pickupCode')
      .populate('store', 'name bannerImage coordinates deliveryAddress')
      .populate('user', 'name phone email');

    if (!order) {
      return res.status(404).json({ message: 'Order not found' });
    }

    if (!order.deliveryPartner || String(order.deliveryPartner) !== String(req.user._id)) {
      return res.status(403).json({ message: 'This order is assigned to another delivery partner.' });
    }
    if (!['rider_assigned', 'ready_for_pickup'].includes(order.status)) {
      return res.status(409).json({ message: 'This order is not waiting for pickup verification.' });
    }
    const assignment = await DeliveryAssignment.findOne({ orderId: order._id, deliveryPartnerId: req.user._id });
    if (!assignment || assignment.assignmentStatus !== 'ARRIVED' || !assignment.arrivedAt) {
      return res.status(409).json({ message: 'Record arrival at the store before verifying the pickup code.' });
    }
    if (!order.pickupCode || String(pickupCode || '').trim() !== order.pickupCode) {
      return res.status(400).json({ message: 'Invalid pickup code.' });
    }

    order.pickedUpAt = order.pickedUpAt || new Date();
    order.status = 'out-for-delivery';
    await order.save();
    assignment.assignmentStatus = 'PICKUP_VERIFICATION_PENDING';
    assignment.pickedUpAt = order.pickedUpAt;
    await assignment.save();
    await order.populate('deliveryPartner', 'name phone avatar');
    await order.populate('user', 'name phone email avatar');

    const riderName = req.user?.name || 'Delivery Partner';

    if (global.io) {
      global.io.to(`order_${order._id}`).emit('orderStatusUpdated', {
        orderId: order._id,
        status: 'out-for-delivery',
        pickedUpAt: order.pickedUpAt,
        deliveryPartner: order.deliveryPartner
      });

      global.io.to(`order_${order._id}`).emit('orderPickedUp', {
        orderId: order._id,
        pickedUpAt: order.pickedUpAt,
        deliveryPartner: order.deliveryPartner
      });

      global.io.to('admin_room').emit('adminOrderUpdate', {
        orderId: order._id,
        status: 'out-for-delivery',
        pickedUpAt: order.pickedUpAt,
        deliveryPartner: order.deliveryPartner
      });

      global.io.to('admin_room').emit('adminNotification', {
        title: 'Order Picked Up',
        message: `${riderName} picked up order #${String(order._id).slice(-6)} from store`,
        orderId: order._id,
        status: 'out-for-delivery',
        date: new Date()
      });
    }

    res.json({
      message: 'Pickup verified successfully. Customer details unlocked.',
      order
    });
  } catch (error) {
    console.error('Pickup scan error:', error);
    res.status(500).json({ message: error.message });
  }
};

// @desc    Submit 2-way rating for order (Rider or Customer)
// @route   POST /api/orders/:id/rate
// @access  Private (User or Delivery or Admin)
export const rateOrder = async (req, res) => {
  const { riderRating, customerRating, feedback } = req.body;

  try {
    const order = await Order.findById(req.params.id);
    if (!order) {
      return res.status(404).json({ message: 'Order not found' });
    }

    if (!order.rating) {
      order.rating = {};
    }

    if (riderRating !== undefined) {
      order.rating.riderRating = Number(riderRating);
    }
    if (customerRating !== undefined) {
      order.rating.customerRating = Number(customerRating);
    }
    if (feedback) {
      order.rating.feedback = feedback;
    }

    await order.save();
    await order.populate('deliveryPartner', 'name phone avatar');
    await order.populate('user', 'name phone email avatar');

    if (global.io) {
      global.io.to(`order_${order._id}`).emit('orderRated', {
        orderId: order._id,
        rating: order.rating
      });

      global.io.to('admin_room').emit('adminOrderUpdate', {
        orderId: order._id,
        rating: order.rating
      });
    }

    res.json({ message: 'Rating submitted successfully', rating: order.rating });
  } catch (error) {
    console.error('Rating submission error:', error);
    res.status(500).json({ message: error.message });
  }
};

// @desc    Update delivery live GPS coordinates
// @route   PUT /api/delivery/coordinates
// @access  Private/Delivery
export const updateDeliveryCoordinates = async (req, res) => {
  const { orderId, lat, lng } = req.body;

  try {
    const order = await Order.findById(orderId);
    if (!order) {
      return res.status(404).json({ message: 'Order not found' });
    }
    if (String(order.deliveryPartner || '') !== String(req.user._id)) {
      return res.status(403).json({ message: 'This order is not assigned to you.' });
    }

    order.deliveryCoordinates = { lat: parseFloat(lat), lng: parseFloat(lng) };
    await order.save();
    await order.populate('deliveryPartner', 'name phone avatar');
    await order.populate('user', 'name phone email avatar');

    // Broadcast GPS location via Socket
    if (global.io) {
      global.io.to(`order_${orderId}`).emit('coordinatesUpdated', {
        orderId,
        coordinates: order.deliveryCoordinates
      });
    }

    res.json({ message: 'Coordinates shared successfully' });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// @desc    Cancel an order
// @route   PUT /api/orders/:id/cancel
// @access  Private (JWT Access)
export const cancelOrder = async (req, res) => {
  try {
    const order = await Order.findById(req.params.id);
    if (!order) {
      return res.status(404).json({ message: 'Order not found' });
    }

    if (order.user.toString() !== req.user._id.toString()) {
      return res.status(403).json({ message: 'Unauthorized access to cancel order' });
    }

    if (['out-for-delivery', 'out_for_delivery', 'picked_up', 'delivered', 'cancelled'].includes(order.status)) {
      return res.status(400).json({ message: `Cannot cancel order in ${order.status} state` });
    }

    order.status = 'cancelled';
    order.cancellationReason = req.body?.reason || 'Cancelled by customer';

    // Restore product stock on cancellation
    for (const item of order.items || []) {
      if (item.product) {
        await Product.findByIdAndUpdate(item.product, {
          $inc: { stockQuantity: item.quantity },
          $set: { inStock: true }
        }).catch(() => {});
      }
    }
    
    // Automatically trigger refund to wallet or gateway if payment was completed
    if (order.paymentDetails.method === 'wallet' && ['paid', 'completed'].includes(order.paymentDetails.status)) {
      const refundAmt = order.billDetails?.grandTotal || 0;
      const wUser = await User.findByIdAndUpdate(
        order.user,
        { $inc: { walletBalance: refundAmt } },
        { new: true }
      );
      if (wUser) {
        await WalletTransaction.create({
          user: wUser._id,
          type: 'credit',
          amount: refundAmt,
          balanceAfter: wUser.walletBalance,
          reason: `Refund for cancelled order #${String(order._id).slice(-6).toUpperCase()}`,
          orderId: order._id
        }).catch(() => {});
      }
      order.paymentDetails.status = 'refunded';
    } else if (order.paymentDetails.method !== 'cod' && ['paid', 'completed'].includes(order.paymentDetails.status)) {
      order.paymentDetails.status = 'refund_requested';
    }

    await order.save();
    await order.populate('deliveryPartner', 'name phone avatar');
    await order.populate('user', 'name phone email avatar');

    // Notify others via socket
    if (global.io) {
      global.io.to(`order_${order._id}`).emit('orderStatusUpdated', {
        orderId: order._id,
        status: order.status,
        paymentStatus: order.paymentDetails.status
      });
      global.io.to('admin_room').emit('adminOrderUpdate', {
        orderId: order._id,
        status: order.status,
        paymentStatus: order.paymentDetails.status
      });
    }

    await notifyCustomer({
      userId: order.user?._id || order.user,
      title: 'Order Cancelled',
      message: `Your order #${String(order._id).slice(-6).toUpperCase()} was cancelled.${
        order.paymentDetails?.status === 'refund_requested' ? ' Refund has been initiated.' : ''
      }`,
      type: 'order',
      orderId: order._id
    });

    res.json(order);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// @desc    Request a refund for a cancelled order
// @route   PUT /api/orders/:id/refund
// @access  Private (JWT Access)
export const requestRefund = async (req, res) => {
  try {
    const order = await Order.findById(req.params.id);
    if (!order) {
      return res.status(404).json({ message: 'Order not found' });
    }

    if (order.user.toString() !== req.user._id.toString()) {
      return res.status(403).json({ message: 'Unauthorized' });
    }

    if (order.status !== 'cancelled') {
      return res.status(400).json({ message: 'Order must be cancelled first' });
    }

    if (order.paymentDetails.method === 'cod') {
      return res.status(400).json({ message: 'COD orders cannot be refunded' });
    }

    if (!['paid', 'completed'].includes(order.paymentDetails.status)) {
      return res.status(400).json({ message: 'Payment must be completed to request a refund' });
    }

    order.paymentDetails.status = 'refund_requested';
    await order.save();
    await order.populate('deliveryPartner', 'name phone avatar');
    await order.populate('user', 'name phone email avatar');

    if (global.io) {
      global.io.to(`order_${order._id}`).emit('orderStatusUpdated', {
        orderId: order._id,
        status: order.status,
        paymentStatus: order.paymentDetails.status
      });
      global.io.to('admin_room').emit('adminOrderUpdate', {
        orderId: order._id,
        status: order.status,
        paymentStatus: order.paymentDetails.status
      });
    }

    res.json(order);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// @desc    Verify Razorpay payment
// @route   POST /api/orders/verify-payment
// @access  Private (JWT Access)
export const verifyPayment = async (req, res) => {
  const { razorpay_order_id, razorpay_payment_id, razorpay_signature, orderId } = req.body;

  try {
    if (!process.env.RAZORPAY_KEY_SECRET) {
      return res.status(503).json({ message: 'Razorpay verification is not configured on server.' });
    }
    const sign = razorpay_order_id + "|" + razorpay_payment_id;
    const expectedSign = crypto
      .createHmac("sha256", process.env.RAZORPAY_KEY_SECRET)
      .update(sign.toString())
      .digest("hex");

    if (razorpay_signature === expectedSign) {
      const order = await Order.findById(orderId);
      if (order) {
        order.paymentDetails.status = 'paid';
        order.paymentDetails.paymentId = razorpay_payment_id;
        if (order.status === 'pending_payment') order.status = 'placed';
        await order.save();
        await PaymentTransaction.findOneAndUpdate(
          { order: order._id },
          {
            razorpayOrderId: razorpay_order_id,
            razorpayPaymentId: razorpay_payment_id,
            razorpaySignature: razorpay_signature,
            status: 'paid'
          },
          { upsert: true, new: true }
        ).catch(() => {});
        await order.populate('deliveryPartner', 'name phone avatar');
        await order.populate('user', 'name phone email avatar');
        await order.populate('store', 'name bannerImage distance address');
        await order.populate('items.product', 'name price image isVeg');
        await notifyCustomer({
          userId: order.user?._id || order.user,
          title: 'Payment Confirmed',
          message: `Payment received for order #${String(order._id).slice(-6).toUpperCase()}.`,
          type: 'order',
          orderId: order._id
        });
        if (global.io && order.store?._id) {
          const verifiedOrder = order.toObject();
          verifiedOrder.orderNumber = verifiedOrder.orderNumber || `ZEL-${String(order._id).slice(-4).toUpperCase()}`;
          verifiedOrder.totalAmount = verifiedOrder.totalAmount || verifiedOrder.billDetails?.grandTotal || 0;
          verifiedOrder.customerName = verifiedOrder.customerName || verifiedOrder.user?.name || 'Customer';
          verifiedOrder.customerPhone = verifiedOrder.customerPhone || verifiedOrder.user?.phone || '';
          global.io.to(`store_${order.store._id}`).emit('newOrderReceived', verifiedOrder);
        }
        return res.status(200).json({ message: "Payment verified successfully", order });
      } else {
        return res.status(404).json({ message: "Order not found" });
      }
    } else {
      await PaymentTransaction.findOneAndUpdate(
        { order: orderId },
        { status: 'failed', failureReason: 'Invalid signature sent' }
      ).catch(() => {});
      return res.status(400).json({ message: "Invalid signature sent!" });
    }
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// @desc    Retry payment for a pending/failed order
// @route   POST /api/orders/:id/retry-payment
// @access  Private (JWT Access)
export const retryPayment = async (req, res) => {
  try {
    const order = await Order.findById(req.params.id);
    if (!order) return res.status(404).json({ message: 'Order not found' });
    if (req.user?.role === 'user' && order.user?.toString() !== req.user._id.toString()) {
      return res.status(403).json({ message: 'Unauthorized' });
    }
    if (['paid', 'completed'].includes(order.paymentDetails?.status)) {
      return res.status(400).json({ message: 'Order is already paid' });
    }
    const amountPaise = Math.round((order.billDetails?.grandTotal || 0) * 100);
    if (razorpay) {
      const rzpOrder = await razorpay.orders.create({
        amount: amountPaise,
        currency: 'INR',
        receipt: `retry_${order._id}`
      });
      await PaymentTransaction.create({
        order: order._id,
        user: order.user,
        gateway: 'razorpay',
        method: order.paymentDetails?.method || 'online',
        razorpayOrderId: rzpOrder.id,
        amount: order.billDetails?.grandTotal || 0,
        status: 'created'
      }).catch(() => {});
      return res.json({
        razorpayOrderId: rzpOrder.id,
        amount: rzpOrder.amount,
        currency: rzpOrder.currency,
        key: process.env.RAZORPAY_KEY_ID?.trim()
      });
    }
    return res.status(503).json({ message: 'Payment gateway unavailable for retry' });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// @desc    Get payment transactions for logged-in user
// @route   GET /api/orders/transactions/my
// @access  Private (JWT Access)
export const getMyTransactions = async (req, res) => {
  try {
    const txs = await PaymentTransaction.find({ user: req.user._id })
      .populate('order', 'status billDetails.grandTotal createdAt')
      .sort({ createdAt: -1 })
      .limit(50);
    res.json(txs);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// @desc    Delete an order
// @route   DELETE /api/orders/:id
// @access  Private/Admin
export const deleteOrder = async (req, res) => {
  try {
    const order = await Order.findById(req.params.id);
    if (!order) {
      return res.status(404).json({ message: 'Order not found' });
    }

    await order.deleteOne();

    if (global.io) {
      global.io.to('admin_room').emit('adminOrderDelete', { orderId: req.params.id });
    }

    res.json({ message: 'Order deleted successfully' });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};
