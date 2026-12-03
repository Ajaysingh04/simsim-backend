import express from 'express';
import {
  createOrder,
  createRazorpayIntent,
  getOrderById,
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
  rateOrder
} from '../controllers/orderController.js';
import { protect, restrictTo, optionalProtect } from '../middleware/authMiddleware.js';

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
router.get('/partner', optionalProtect, getPartnerOrders);

// Delivery partner assignments and locations
router.get('/delivery/assigned', optionalProtect, getAssignedOrders);
router.put('/delivery/coordinates', optionalProtect, updateDeliveryCoordinates);

// Single order routes
router.get('/:id', protect, getOrderById);
router.delete('/:id', protect, restrictTo('admin'), deleteOrder);

// Pickup and Rating Actions
router.post('/:id/pickup-scan', optionalProtect, pickupScanOrder);
router.post('/:id/rate', protect, rateOrder);

// User Order actions
router.post('/:id/retry-payment', protect, retryPayment);
router.put('/:id/cancel', protect, cancelOrder);
router.put('/:id/refund', protect, requestRefund);

// Status modifier (used by Admins, Partners & Delivery Partners)
router.put('/:id/status', optionalProtect, updateOrderStatus);

export default router;
