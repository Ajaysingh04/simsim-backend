import express from 'express';
import { createTicket, getTickets, updateTicketStatus } from '../controllers/supportController.js';
import { protect, optionalProtect, restrictTo } from '../middleware/authMiddleware.js';

const router = express.Router();

router.post('/', optionalProtect, createTicket);
router.get('/', protect, getTickets);
router.put('/:id/status', protect, restrictTo('admin'), updateTicketStatus);

export default router;
