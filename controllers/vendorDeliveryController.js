import DeliveryAssignment from '../models/DeliveryAssignment.js';
import Order from '../models/Order.js';
import Store from '../models/Store.js';
import crypto from 'crypto';
import { isOrderPaymentSettled } from '../utils/orderEligibility.js';

// Helper to get vendor's store
const getVendorStore = async (userId) => {
  if (!userId) return null;
  return Store.findOne({
    $or: [{ owner: userId }, { vendor: userId }, { partner: userId }, { user: userId }]
  });
};

// 1. GET /api/vendor/delivery/overview
export const getDeliveryOverview = async (req, res) => {
  try {
    const store = await getVendorStore(req.user?._id);
    if (!store) {
      return res.status(404).json({ success: false, message: 'Vendor store not found' });
    }

    const totalOrders = await Order.countDocuments({ store: store._id });
    const waitingForPickup = await DeliveryAssignment.countDocuments({
      storeId: store._id,
      assignmentStatus: { $in: ['PENDING', 'ASSIGNMENT_REQUESTED'] }
    });
    const assignedDeliveries = await DeliveryAssignment.countDocuments({
      storeId: store._id,
      assignmentStatus: { $in: ['ASSIGNED', 'ACCEPTED', 'ARRIVING', 'ARRIVED'] }
    });
    const pickedUpOrders = await DeliveryAssignment.countDocuments({
      storeId: store._id,
      assignmentStatus: { $in: ['PICKED_UP', 'IN_TRANSIT'] }
    });
    const completedDeliveries = await DeliveryAssignment.countDocuments({
      storeId: store._id,
      assignmentStatus: 'DELIVERED'
    });
    const failedPickups = await DeliveryAssignment.countDocuments({
      storeId: store._id,
      assignmentStatus: 'FAILED'
    });

    res.status(200).json({
      success: true,
      data: {
        totalDeliveryOrders: totalOrders,
        waitingForPickup,
        assignedDeliveries,
        pickedUpOrders,
        completedDeliveries,
        failedPickups
      }
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// 2. GET /api/vendor/delivery/assignments
export const getDeliveryAssignments = async (req, res) => {
  try {
    const store = await getVendorStore(req.user?._id);
    if (!store) {
      return res.status(404).json({ success: false, message: 'Vendor store not found' });
    }

    const { status } = req.query;
    const filter = { storeId: store._id };
    if (status && status !== 'ALL') {
      filter.assignmentStatus = status;
    }

    const assignments = await DeliveryAssignment.find(filter)
      .populate('orderId')
      .populate('deliveryPartnerId')
      .sort({ updatedAt: -1 })
      .limit(50);

    res.status(200).json({
      success: true,
      count: assignments.length,
      data: assignments
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// 3. GET /api/vendor/delivery/assignments/:id
export const getDeliveryAssignmentById = async (req, res) => {
  try {
    const store = await getVendorStore(req.user?._id);
    if (!store) return res.status(404).json({ success: false, message: 'Vendor store not found' });
    const assignment = await DeliveryAssignment.findOne({ _id: req.params.id, storeId: store._id })
      .populate('orderId')
      .populate('deliveryPartnerId');

    if (!assignment) {
      return res.status(404).json({ success: false, message: 'Assignment not found' });
    }

    res.status(200).json({
      success: true,
      data: assignment
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// 4. POST /api/vendor/delivery/assignments/:id/request-pickup
export const requestOrderPickup = async (req, res) => {
  try {
    const store = await getVendorStore(req.user._id);
    if (!store) {
      return res.status(404).json({ success: false, message: 'Vendor store not found' });
    }

    const order = await Order.findOne({ _id: req.params.id, store: store._id }).select('+pickupCode');
    if (!order) {
      return res.status(404).json({ success: false, message: 'Order not found for your store' });
    }

    if (!isOrderPaymentSettled(order.paymentDetails)) {
      return res.status(409).json({ success: false, message: 'This order is waiting for verified payment and cannot be dispatched yet.' });
    }

    // One server-generated pickup code is shared by the assigned rider and vendor.
    if (!/^\d{6}$/.test(order.pickupCode || '') || order.pickupCode === '004821') {
      order.pickupCode = crypto.randomInt(100000, 1000000).toString();
    }
    const pickupOtp = order.pickupCode;

    let assignment = await DeliveryAssignment.findOne({ orderId: order._id });
    if (!assignment) {
      assignment = new DeliveryAssignment({
        orderId: order._id,
        vendorId: req.user._id,
        storeId: store._id,
        deliveryPartnerId: null,
        assignmentStatus: 'ASSIGNMENT_REQUESTED',
        pickupOtpVerification: {
          otp: pickupOtp,
          isVerified: false
        }
      });
    } else {
      assignment.assignmentStatus = 'ASSIGNMENT_REQUESTED';
      assignment.deliveryPartnerId = null;
      assignment.assignedAt = null;
      assignment.pickupOtpVerification = {
        otp: pickupOtp,
        isVerified: false
      };
    }

    await assignment.save();

    // Update order status
    order.status = 'ready_for_pickup';
    await order.save();

    // Notify riders only after the order is committed as ready for pickup.
    if (global.io) {
      const dispatchNotice = {
        _id: order._id,
        orderNumber: order.orderNumber,
        status: order.status,
        totalAmount: order.billDetails?.grandTotal || order.totalAmount || 0,
        deliveryFee: order.billDetails?.deliveryFee || 40,
        payout: order.billDetails?.deliveryFee || 40,
        paymentDetails: { method: order.paymentDetails?.method, status: order.paymentDetails?.status },
        store: { _id: store._id, name: store.name, address: store.address }
      };
      global.io.to('delivery_partners').emit('newOrderAvailable', dispatchNotice);
      global.io.to('delivery_partners').emit('newDeliveryRun', dispatchNotice);
      global.io.to(`store_${store._id}`).emit(`order_${order._id}_delivery`, {
        assignmentId: assignment._id,
        status: 'ASSIGNMENT_REQUESTED',
        otp: pickupOtp
      });
    }

    res.status(200).json({
      success: true,
      message: 'Pickup requested. Nearby riders have been notified.',
      data: {
        assignment,
        pickupOtp
      }
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// 5. POST /api/vendor/delivery/assignments/:id/verify-pickup
export const verifyOrderPickup = async (req, res) => {
  try {
    const { otp, notes } = req.body;
    const store = await getVendorStore(req.user?._id);
    if (!store) return res.status(404).json({ success: false, message: 'Vendor store not found' });
    const assignment = await DeliveryAssignment.findOne({ _id: req.params.id, storeId: store._id })
      .populate('orderId')
      .populate('deliveryPartnerId');

    if (!assignment) {
      return res.status(404).json({ success: false, message: 'Delivery assignment not found' });
    }

    const orderWasDelivered = assignment.orderId?.status === 'delivered';
    if (!assignment.orderId?.pickedUpAt || (!orderWasDelivered && !['out-for-delivery', 'out_for_delivery'].includes(assignment.orderId.status))) {
      return res.status(409).json({
        success: false,
        message: 'The assigned rider must verify the pickup code in the delivery app first.'
      });
    }

    if (assignment.pickupOtpVerification.otp !== otp?.toString().trim()) {
      return res.status(400).json({
        success: false,
        message: 'Invalid pickup code. Enter the 6-digit code confirmed by the assigned rider.'
      });
    }

    assignment.pickupOtpVerification.isVerified = true;
    assignment.pickupOtpVerification.verifiedAt = new Date();
    assignment.pickupOtpVerification.verifiedBy = 'VENDOR';
    if (assignment.assignmentStatus !== 'DELIVERED') assignment.assignmentStatus = 'PICKED_UP';
    assignment.pickedUpAt = assignment.pickedUpAt || assignment.orderId.pickedUpAt || new Date();
    if (notes) assignment.handoverNotes = notes;
    await assignment.save();

    // A late vendor confirmation must not roll a delivered order backwards.
    if (assignment.orderId && !orderWasDelivered) {
      await Order.findByIdAndUpdate(assignment.orderId._id, {
        status: 'out_for_delivery',
        deliveryStatus: 'in_transit'
      });
    }

    if (global.io) {
      global.io.to(`store_${store._id}`).emit(`order_${assignment.orderId?._id}_status`, {
        status: 'out_for_delivery',
        pickedUpAt: assignment.pickedUpAt
      });
    }

    res.status(200).json({
      success: true,
      message: orderWasDelivered
        ? 'Handover verified successfully. The delivered order status was preserved.'
        : 'Handover verified successfully! Order is now Out For Delivery.',
      data: assignment
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// 6. POST /api/vendor/delivery/assignments/:id/report-issue
export const reportDeliveryIssue = async (req, res) => {
  try {
    const { issueType, description } = req.body;
    const store = await getVendorStore(req.user?._id);
    if (!store) return res.status(404).json({ success: false, message: 'Vendor store not found' });
    const assignment = await DeliveryAssignment.findOne({ _id: req.params.id, storeId: store._id });

    if (!assignment) {
      return res.status(404).json({ success: false, message: 'Assignment not found' });
    }

    assignment.issueReported = {
      type: issueType || 'PICKUP_DELAYED',
      description: description || 'Delivery partner has not arrived yet.',
      reportedAt: new Date(),
      resolved: false
    };
    assignment.assignmentStatus = 'FAILED';
    assignment.failureReason = description || issueType;
    await assignment.save();

    res.status(200).json({
      success: true,
      message: 'Issue reported to ZELZI support. Central dispatcher alerted.',
      data: assignment
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// 7. GET /api/vendor/delivery/history
export const getDeliveryHistory = async (req, res) => {
  try {
    const store = await getVendorStore(req.user._id);
    if (!store) {
      return res.status(404).json({ success: false, message: 'Vendor store not found' });
    }

    const history = await DeliveryAssignment.find({
      storeId: store._id,
      assignmentStatus: { $in: ['PICKED_UP', 'IN_TRANSIT', 'DELIVERED', 'FAILED'] }
    })
      .populate('orderId')
      .populate('deliveryPartnerId')
      .sort({ updatedAt: -1 })
      .limit(100);

    res.status(200).json({
      success: true,
      count: history.length,
      data: history
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};
