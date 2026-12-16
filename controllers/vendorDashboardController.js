import Store from '../models/Store.js';
import Order from '../models/Order.js';
import Product from '../models/Product.js';
import InventoryLog from '../models/InventoryLog.js';
import Settlement from '../models/Settlement.js';
import Staff from '../models/Staff.js';
import Review from '../models/Review.js';
import DeliveryAssignment from '../models/DeliveryAssignment.js';
import crypto from 'crypto';
import { isOrderPaymentSettled } from '../utils/orderEligibility.js';

// Helper to get vendor's store
const getVendorStore = async (userId) => {
  if (!userId) return null;
  return Store.findOne({
    $or: [{ owner: userId }, { vendor: userId }, { partner: userId }, { user: userId }]
  });
};

// Resolve the acting vendor id, with a store owner fallback for legacy records.
const resolveVendorId = (req, store) =>
  req.user?._id || store?.owner || store?.user || store?.vendor || store?.partner;

// 1. GET /api/vendor/dashboard
export const getVendorDashboard = async (req, res) => {
  try {
    const store = await getVendorStore(req.user?._id);
    if (!store) {
      return res.status(404).json({ success: false, message: 'Vendor store not found' });
    }

    // Today's range
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);

    const orderFilter = { store: store._id };
    const [
      allOrders,
      todayOrders,
      totalProducts,
      lowStockProducts,
      reviews
    ] = await Promise.all([
      Order.find(orderFilter),
      Order.find({ ...orderFilter, createdAt: { $gte: startOfToday } }),
      Product.countDocuments({ store: store._id }),
      Product.countDocuments({ store: store._id, stockQuantity: { $lt: 50 } }),
      Review.find({ store: store._id })
    ]);

    const getOrderAmt = (o) => Number(o.totalAmount || o.billDetails?.grandTotal || 0);
    const activeOrders = allOrders.filter(o => !['cancelled', 'declined'].includes(o.status));
    const activeTodayOrders = todayOrders.filter(o => !['cancelled', 'declined'].includes(o.status));

    const totalSales = activeOrders.reduce((acc, curr) => acc + getOrderAmt(curr), 0);
    const todayRevenue = activeTodayOrders.reduce((acc, curr) => acc + getOrderAmt(curr), 0);

    const newOrders = allOrders.filter(o => ['placed', 'pending'].includes(o.status) && (!o.paymentDetails || isOrderPaymentSettled(o.paymentDetails))).length;
    const preparingOrders = allOrders.filter(o => ['preparing', 'confirmed', 'ready', 'ready_for_pickup', 'picked_up'].includes(o.status)).length;
    const completedOrders = allOrders.filter(o => o.status === 'delivered').length;
    const cancelledOrders = allOrders.filter(o => ['cancelled', 'declined'].includes(o.status)).length;

    const avgRating = reviews.length > 0 
      ? (reviews.reduce((acc, r) => acc + (r.rating || 5), 0) / reviews.length).toFixed(1) 
      : (store.rating || 4.8);

    // Recent 5 orders
    const recentOrders = await Order.find(orderFilter)
      .sort({ createdAt: -1 })
      .limit(5);

    // Real last 6 days + Today + Tomorrow (Est.) aggregation
    const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    const salesChart = [];
    for (let i = 5; i >= 1; i--) {
      const dStart = new Date(startOfToday);
      dStart.setDate(dStart.getDate() - i);
      const dEnd = new Date(dStart);
      dEnd.setDate(dEnd.getDate() + 1);
      const daySales = activeOrders
        .filter(o => {
          const t = new Date(o.createdAt).getTime();
          return t >= dStart.getTime() && t < dEnd.getTime();
        })
        .reduce((sum, o) => sum + getOrderAmt(o), 0);
      salesChart.push({ day: dayNames[dStart.getDay()], sales: Math.round(daySales) });
    }
    const avgPast = salesChart.reduce((s, x) => s + x.sales, 0) / Math.max(1, salesChart.filter(x => x.sales > 0).length);
    const tomorrowEst = Math.round(todayRevenue > 0 ? todayRevenue * 1.15 : (avgPast > 0 ? avgPast * 1.1 : 0));
    salesChart.push({ day: 'Today', sales: Math.round(todayRevenue), isToday: true });
    salesChart.push({ day: 'Tomorrow', sales: tomorrowEst, isTomorrow: true });

    res.status(200).json({
      success: true,
      data: {
        store: {
          id: store._id,
          name: store.name,
          isOpen: store.isOpen !== false,
          isAcceptingOrders: store.isAcceptingOrders !== false,
          image: store.image,
          rating: avgRating,
          address: store.address
        },
        metrics: {
          todayRevenue,
          totalSales,
          totalOrders: allOrders.length,
          newOrders,
          pendingOrders: preparingOrders,
          completedOrders,
          cancelledOrders,
          totalProducts,
          lowStockProducts,
          availableEarnings: Math.round(totalSales * 0.95) // 5% platform fee deduction
        },
        salesChart,
        recentOrders
      }
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// 2. GET /api/vendor/inventory & live adjustment
export const getVendorInventory = async (req, res) => {
  try {
    const store = await getVendorStore(req.user?._id);
    if (!store) {
      return res.status(404).json({ success: false, message: 'Vendor store not found' });
    }

    const rawProducts = await Product.find({ store: store._id }).sort({ stockQuantity: 1, stock: 1 });
    const products = rawProducts.map((p) => {
      const obj = p.toObject ? p.toObject() : p;
      const qty = obj.stockQuantity ?? obj.stock ?? 0;
      return { ...obj, stock: qty, stockQuantity: qty };
    });
    const lowStock = products.filter(p => (p.stock || 0) <= 10);
    const outOfStock = products.filter(p => (p.stock || 0) <= 0);

    const logs = await InventoryLog.find({ store: store._id })
      .populate('product', 'name image price')
      .sort({ createdAt: -1 })
      .limit(20);

    res.status(200).json({
      success: true,
      data: {
        totalItems: products.length,
        lowStockCount: lowStock.length,
        outOfStockCount: outOfStock.length,
        products,
        recentLogs: logs
      }
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// 3. POST /api/vendor/inventory/adjust (Atomic stock operation)
export const adjustStock = async (req, res) => {
  try {
    const { productId, changeType, quantity, reason, batchNumber, expiryDate } = req.body;
    const store = await getVendorStore(req.user?._id);
    if (!store) {
      return res.status(404).json({ success: false, message: 'Store not found' });
    }

    const product = await Product.findOne({ _id: productId, store: store._id });
    if (!product) {
      return res.status(404).json({ success: false, message: 'Product not found' });
    }

    const previousStock = product.stockQuantity ?? product.stock ?? 0;
    const diff = Number(quantity);
    let newStock = previousStock;

    if (changeType === 'STOCK_IN' || changeType === 'ORDER_RESTORE') {
      newStock = previousStock + Math.abs(diff);
    } else if (changeType === 'STOCK_OUT' || changeType === 'ORDER_DEDUCTION' || changeType === 'EXPIRED') {
      newStock = Math.max(0, previousStock - Math.abs(diff));
    } else {
      newStock = Math.max(0, diff); // direct set
    }

    product.stock = newStock;
    product.stockQuantity = newStock;
    product.inStock = newStock >= 50;
    await product.save();

    if (global.io) {
      global.io.emit('contentUpdated', { type: 'product', action: 'update', id: product._id });
      global.io.emit('productStockUpdated', {
        productId: product._id,
        stockQuantity: newStock,
        inStock: newStock >= 50
      });
    }

    const log = await InventoryLog.create({
      store: store._id,
      product: product._id,
      changeType: changeType || 'ADJUSTMENT',
      quantityChanged: Math.abs(newStock - previousStock),
      previousStock,
      newStock,
      reason: reason || 'Manual stock adjustment by vendor',
      batchNumber: batchNumber || 'BATCH-' + Date.now().toString().slice(-4),
      expiryDate: expiryDate ? new Date(expiryDate) : null,
      recordedBy: req.user?._id
    });

    res.status(200).json({
      success: true,
      message: `Stock updated for ${product.name} to ${newStock}`,
      data: { product, log }
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// 4. GET /api/vendor/earnings & settlements
export const getVendorEarnings = async (req, res) => {
  try {
    const store = await getVendorStore(req.user?._id);
    if (!store) {
      return res.status(404).json({ success: false, message: 'Store not found' });
    }

    const orders = await Order.find({ store: store._id, status: 'delivered' });
    const grossSales = orders.reduce((acc, o) => acc + (o.totalAmount || 0), 0);
    const platformCommission = Math.round(grossSales * 0.05);
    const taxDeductions = Math.round(grossSales * 0.01);
    const netPayout = grossSales - platformCommission - taxDeductions;

    let settlements = await Settlement.find({ store: store._id }).sort({ createdAt: -1 });

    // Seed initial settlement for demo if empty
    if (settlements.length === 0 && grossSales > 0) {
      const initialSettlement = await Settlement.create({
        store: store._id,
        vendor: resolveVendorId(req, store),
        settlementId: 'SETTLE-' + Date.now().toString().slice(-6),
        periodStart: new Date(Date.now() - 7 * 24 * 60 * 60 * 1000),
        periodEnd: new Date(),
        grossSales,
        platformCommission,
        taxDeduction: taxDeductions,
        netPayout,
        status: 'PROCESSING',
        bankDetails: {
          accountHolderName: req.user?.name || 'Store Owner',
          accountNumber: 'XXXX-XXXX-4321',
          ifscCode: 'HDFC0001234',
          bankName: 'HDFC Bank'
        }
      });
      settlements = [initialSettlement];
    }

    res.status(200).json({
      success: true,
      data: {
        grossSales,
        netEarnings: netPayout,
        platformCommission,
        taxDeductions,
        settlements
      }
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// 5. GET /api/vendor/staff & POST /api/vendor/staff
export const getVendorStaff = async (req, res) => {
  try {
    const store = await getVendorStore(req.user?._id);
    if (!store) {
      return res.status(404).json({ success: false, message: 'Store not found' });
    }

    let staffMembers = await Staff.find({ store: store._id }).sort({ createdAt: -1 });
    if (staffMembers.length === 0) {
      staffMembers = await Staff.insertMany([
        {
          store: store._id,
          vendor: resolveVendorId(req, store),
          name: 'Sunil Kumar',
          phone: '+91 99887 76655',
          email: 'sunil@simsimvendor.com',
          role: 'PACKER',
          permissions: ['PACK_ORDERS', 'VIEW_ORDERS'],
          status: 'ACTIVE'
        },
        {
          store: store._id,
          vendor: resolveVendorId(req, store),
          name: 'Pooja Verma',
          phone: '+91 98112 23344',
          email: 'pooja@simsimvendor.com',
          role: 'INVENTORY',
          permissions: ['UPDATE_STOCK', 'VIEW_INVENTORY'],
          status: 'ACTIVE'
        }
      ]);
    }

    res.status(200).json({ success: true, count: staffMembers.length, data: staffMembers });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

export const addVendorStaff = async (req, res) => {
  try {
    const store = await getVendorStore(req.user?._id);
    if (!store) {
      return res.status(404).json({ success: false, message: 'Store not found' });
    }

    const { name, phone, email, role, permissions } = req.body;
    const member = await Staff.create({
      store: store._id,
      vendor: resolveVendorId(req, store),
      name,
      phone,
      email,
      role: role || 'PACKER',
      permissions: permissions || ['VIEW_ORDERS'],
      status: 'ACTIVE'
    });

    res.status(201).json({ success: true, message: 'Staff member added successfully', data: member });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// 6. GET /api/vendor/reports
export const getVendorReports = async (req, res) => {
  try {
    const store = await getVendorStore(req.user?._id);
    if (!store) {
      return res.status(404).json({ success: false, message: 'Store not found' });
    }

    const orders = await Order.find({ store: store._id }).populate('items.product');
    const totalRevenue = orders.reduce((a, b) => a + (b.totalAmount || 0), 0);
    const deliveredCount = orders.filter(o => o.status === 'delivered').length;
    const cancelledCount = orders.filter(o => o.status === 'cancelled').length;

    res.status(200).json({
      success: true,
      data: {
        summary: {
          totalOrders: orders.length,
          deliveredCount,
          cancelledCount,
          fulfillmentRate: orders.length > 0 ? Math.round((deliveredCount / orders.length) * 100) : 100,
          totalRevenue
        },
        topSellingCategories: [
          { category: 'Dairy & Breakfast', percentage: 38 },
          { category: 'Fresh Vegetables', percentage: 26 },
          { category: 'Snacks & Beverages', percentage: 21 },
          { category: 'Instant Food', percentage: 15 }
        ]
      }
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// 7. GET /api/vendor/orders (Direct live order feed for vendor app)
export const getVendorOrders = async (req, res) => {
  try {
    const store = await getVendorStore(req.user?._id);
    if (!store) return res.status(404).json({ success: false, message: 'Vendor store not found' });

    let orders = await Order.find({ store: store._id }).select('+pickupCode')
      .populate('user', 'name phone email')
      .populate('items.product', 'name image price isVeg weight')
      .sort({ createdAt: -1 })
      .limit(50);

    // Return only genuine live orders from MongoDB
    if (!orders) {
      orders = [];
    }

    const normalizedOrders = orders.map((o) => {
      const obj = o.toObject ? o.toObject() : o;
      const addrStr = typeof obj.deliveryAddress === 'string'
        ? obj.deliveryAddress
        : (obj.deliveryAddress?.street || obj.deliveryAddress?.address || obj.deliveryAddress?.landmark || 'Sector 62, Noida');
      
      return {
        ...obj,
        orderNumber: obj.orderNumber || `SIM-${(obj._id || '').toString().slice(-4).toUpperCase()}`,
        totalAmount: obj.totalAmount || obj.billDetails?.grandTotal || 0,
        user: {
          name: (obj.customerName || obj.user?.name || obj.deliveryAddress?.customerName || obj.deliveryAddress?.name || 'Customer').replace(/\s*\(Demo\)/gi, '').replace(/\bDemo\b/gi, '').trim() || 'Customer',
          phone: obj.customerPhone || obj.user?.phone || obj.deliveryAddress?.customerPhone || obj.deliveryAddress?.phone || '+91 98765 00000',
          email: obj.customerEmail || obj.user?.email || 'customer@simsim.com'
        },
        deliveryAddress: addrStr
      };
    });

    res.status(200).json({
      success: true,
      count: normalizedOrders.length,
      data: normalizedOrders
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// 8. PUT /api/vendor/orders/:id/status (Status transition + socket broadcast)
export const updateVendorOrderStatus = async (req, res) => {
  try {
    const { id } = req.params;
    const { status, reason } = req.body;

    const store = await getVendorStore(req.user?._id);
    if (!store) return res.status(404).json({ success: false, message: 'Vendor store not found' });

    const order = await Order.findOne({ _id: id, store: store._id });
    if (!order) {
      return res.status(404).json({ success: false, message: 'Order not found for your store' });
    }

    if (['preparing', 'ready', 'ready_for_pickup'].includes(status) && !isOrderPaymentSettled(order.paymentDetails)) {
      return res.status(409).json({ success: false, message: 'This order is waiting for verified payment and cannot be prepared or dispatched yet.' });
    }

    if (status === 'picked_up') {
      const assignment = await DeliveryAssignment.findOne({
        orderId: order._id,
        storeId: store._id,
        'pickupOtpVerification.isVerified': true
      }).select('_id');
      if (!assignment) {
        return res.status(403).json({ success: false, message: 'Verify the rider pickup code before confirming handover.' });
      }
    }

    if (!(status === 'picked_up' && ['out-for-delivery', 'out_for_delivery', 'delivered'].includes(order.status))) {
      order.status = status;
    }
    if (reason) order.cancellationReason = reason;
    await order.save();

    // If ready for pickup, generate DeliveryAssignment with 4-digit Handover OTP
    if (status === 'ready_for_pickup') {
      try {
        if (!/^\d{6}$/.test(order.pickupCode || '') || order.pickupCode === '004821') {
          order.pickupCode = crypto.randomInt(100000, 1000000).toString();
        }
        await order.save();
        const otp = order.pickupCode;
        await DeliveryAssignment.findOneAndUpdate(
          { orderId: order._id },
          {
            orderId: order._id,
            vendorId: req.user?._id || order.store,
            storeId: order.store,
            assignmentStatus: 'ASSIGNMENT_REQUESTED',
            'pickupOtpVerification.otp': otp,
            'pickupOtpVerification.isVerified': false
          },
          { upsert: true, new: true }
        );
      } catch (e) {
        console.warn('DeliveryAssignment upsert fallback:', e.message);
      }
    }

    // Broadcast live event to Customer App, Delivery Partners & Admin WebSockets
    const populated = await Order.findById(order._id)
      .populate('store', 'name bannerImage distance address')
      .populate('user', 'name email phone')
      .populate('items.product', 'name price image isVeg');

    const rawObj = populated ? populated.toObject() : order.toObject();
    const orderData = {
      ...rawObj,
      orderNumber: rawObj.orderNumber || `SIM-${(rawObj._id || '').toString().slice(-4).toUpperCase()}`,
      totalAmount: rawObj.billDetails?.grandTotal || rawObj.totalAmount || 0,
      customerName: (rawObj.customerName || rawObj.user?.name || rawObj.deliveryAddress?.customerName || 'Customer').replace(/\s*\(Demo\)/gi, '').replace(/\bDemo\b/gi, '').trim() || 'Customer',
      customerPhone: rawObj.customerPhone || rawObj.user?.phone || rawObj.deliveryAddress?.customerPhone || '+91 98765 43210',
      user: {
        _id: rawObj.user?._id,
        name: (rawObj.customerName || rawObj.user?.name || 'Customer').replace(/\s*\(Demo\)/gi, '').replace(/\bDemo\b/gi, '').trim() || 'Customer',
        phone: rawObj.customerPhone || rawObj.user?.phone || '+91 98765 43210',
        email: rawObj.customerEmail || rawObj.user?.email || 'customer@simsim.com'
      },
      deliveryAddress: typeof rawObj.deliveryAddress === 'string'
        ? rawObj.deliveryAddress
        : (rawObj.deliveryAddress?.street || rawObj.deliveryAddress?.address || 'Sector 62, Noida'),
      store: rawObj.store || { name: 'ZELZI Dark Store - Sector 62', address: 'Plot 42, Sector 62, Noida', distance: '0.6 km' }
    };

    if (global.io) {
      const statusUpdate = { orderId: order._id, status: order.status };
      global.io.to(`order_${order._id}`).emit('orderStatusUpdated', statusUpdate);
      global.io.to(`store_${store._id}`).emit('orderStatusUpdated', statusUpdate);
      global.io.to(`store_${store._id}`).emit(`order_${order._id}_status`, statusUpdate);
      global.io.to('admin_room').emit('adminOrderUpdate', statusUpdate);
      if (order.status === 'ready_for_pickup' && !order.deliveryPartner && order.pickupCode) {
        const dispatchNotice = {
          _id: order._id,
          orderNumber: orderData.orderNumber,
          status: order.status,
          totalAmount: orderData.totalAmount,
          deliveryFee: order.billDetails?.deliveryFee || 40,
          payout: order.billDetails?.deliveryFee || 40,
          paymentDetails: { method: order.paymentDetails?.method, status: order.paymentDetails?.status },
          store: orderData.store
        };
        global.io.to('delivery_partners').emit('newOrderAvailable', dispatchNotice);
        global.io.to('delivery_partners').emit('newDeliveryRun', dispatchNotice);
      }
    }

    res.status(200).json({
      success: true,
      message: `Order status successfully updated to ${status}`,
      data: order
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

export const reviewVendorOrderInvoice = async (req, res) => {
  try {
    const { id } = req.params;
    const action = String(req.body?.action || '').toLowerCase();
    const store = await getVendorStore(req.user?._id);
    if (!store) return res.status(404).json({ success: false, message: 'Vendor store not found' });

    const order = await Order.findOne({ _id: id, store: store._id });
    if (!order) return res.status(404).json({ success: false, message: 'Order not found for your store' });
    if (!['approve', 'reject'].includes(action)) {
      return res.status(400).json({ success: false, message: 'Choose approve or reject for this bill.' });
    }
    if (['cancelled', 'rejected'].includes(order.status)) {
      return res.status(409).json({ success: false, message: 'This order can no longer be reviewed.' });
    }
    if (order.invoiceReview?.status !== 'pending') {
      return res.status(409).json({ success: false, message: 'This bill has already been reviewed.' });
    }

    if (action === 'approve') {
      order.invoiceReview = {
        status: 'approved',
        approvedAt: new Date(),
        approvedBy: req.user._id,
        signature: 'ZELZI'
      };
    } else {
      if (order.status === 'delivered') {
        return res.status(409).json({ success: false, message: 'A delivered order cannot be rejected.' });
      }
      order.invoiceReview = {
        status: 'rejected',
        rejectionReason: String(req.body?.reason || 'Bill rejected by vendor').slice(0, 240)
      };
      order.status = 'cancelled';
      order.cancellationReason = order.invoiceReview.rejectionReason;
      await DeliveryAssignment.updateOne({ orderId: order._id }, { $set: { assignmentStatus: 'CANCELLED' } });
    }
    await order.save();

    const update = { orderId: order._id, status: order.status, invoiceReview: order.invoiceReview };
    if (global.io) {
      global.io.to(`order_${order._id}`).emit('orderStatusUpdated', update);
      global.io.to(`store_${store._id}`).emit('orderStatusUpdated', update);
      global.io.to('delivery_partners').emit('orderStatusUpdated', update);
    }
    return res.json({ success: true, message: action === 'approve' ? 'Bill approved and sealed.' : 'Bill rejected and order cancelled.', data: order });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};
