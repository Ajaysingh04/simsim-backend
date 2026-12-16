import express from 'express';
import {
  createOrder,
  createRazorpayIntent,
  getOrderById,
  getCustomerDeliveryPin,
  getMyOrders,
  getAssignedOrders,
  updateOrderStatus,
  updateDeliveryCoordinates,
  verifyPayment,
  retryPayment,
  getMyTransactions,
  cancelOrder,
  requestRefund,
  getAllOrders,
  getPartnerOrders,
  deleteOrder,
  pickupScanOrder,
  markRiderArrivedAtStore,
  rateOrder
} from '../controllers/orderController.js';
import { protect, restrictTo } from '../middleware/authMiddleware.js';

const router = express.Router();

// Customer protected order & payment routes
router.post('/', protect, createOrder);
router.post('/razorpay-intent', protect, createRazorpayIntent);
router.post('/verify-payment', protect, verifyPayment);
router.get('/transactions/my', protect, getMyTransactions);
router.get('/myorders', protect, getMyOrders);
router.get('/my-orders', protect, getMyOrders);

// Admin & Partner views
router.get('/admin/all', protect, restrictTo('admin'), getAllOrders);
router.get('/partner', protect, restrictTo('partner'), getPartnerOrders);

// Delivery partner assignments and locations
router.get('/delivery/assigned', protect, restrictTo('delivery'), getAssignedOrders);
router.put('/delivery/coordinates', protect, restrictTo('delivery'), updateDeliveryCoordinates);
router.post('/:id/arrived-at-store', protect, restrictTo('delivery'), markRiderArrivedAtStore);

// Single order routes
router.get('/:id/delivery-pin', protect, getCustomerDeliveryPin);
router.get('/:id', protect, getOrderById);
router.delete('/:id', protect, restrictTo('admin'), deleteOrder);

// Pickup and Rating Actions
router.post('/:id/pickup-scan', protect, restrictTo('delivery'), pickupScanOrder);
router.post('/:id/rate', protect, rateOrder);

// User Order actions
router.post('/:id/retry-payment', protect, retryPayment);
router.put('/:id/cancel', protect, cancelOrder);
router.put('/:id/refund', protect, requestRefund);

// Status modifier (used by Admins, Partners & Delivery Partners)
router.put('/:id/status', protect, restrictTo('admin', 'partner', 'delivery'), updateOrderStatus);

export default router;
