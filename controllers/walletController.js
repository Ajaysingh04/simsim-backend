import crypto from 'crypto';
import User from '../models/User.js';
import WalletTransaction from '../models/WalletTransaction.js';

// @desc    Get user wallet balance and recent transactions
// @route   GET /api/wallet
// @access  Private
export const getWallet = async (req, res) => {
  try {
    const user = await User.findById(req.user._id).select('walletBalance').lean();
    const transactions = await WalletTransaction.find({ user: req.user._id })
      .sort({ createdAt: -1 })
      .limit(50)
      .lean();
    res.json({
      walletBalance: user?.walletBalance || 0,
      transactions
    });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// @desc    Add money to user wallet
// @route   POST /api/wallet/add-money
// @access  Private
export const addMoney = async (req, res) => {
  try {
    const amount = Number(req.body?.amount || 0);
    if (!Number.isFinite(amount) || amount < 10 || amount > 50000) {
      return res.status(400).json({ message: 'Please enter an amount between ₹10 and ₹50,000.' });
    }

    const { razorpay_order_id, razorpay_payment_id, razorpay_signature } = req.body || {};
    const rzpSecret = process.env.RAZORPAY_KEY_SECRET?.trim();
    if (rzpSecret && !rzpSecret.includes('mock') && razorpay_signature) {
      const sign = `${razorpay_order_id}|${razorpay_payment_id}`;
      const expected = crypto.createHmac('sha256', rzpSecret).update(sign).digest('hex');
      if (razorpay_signature !== expected) {
        return res.status(400).json({ message: 'Invalid payment signature for wallet top-up.' });
      }
    } else if (process.env.NODE_ENV === 'production' && rzpSecret && !rzpSecret.includes('mock') && !razorpay_signature) {
      return res.status(400).json({ message: 'Payment verification signature required.' });
    }

    const user = await User.findByIdAndUpdate(
      req.user._id,
      { $inc: { walletBalance: amount } },
      { new: true }
    );
    if (!user) return res.status(404).json({ message: 'User not found' });

    const tx = await WalletTransaction.create({
      user: user._id,
      type: 'credit',
      amount,
      balanceAfter: user.walletBalance,
      reason: req.body?.reason || 'Added money to ZELZI Wallet',
      paymentId: req.body?.paymentId || `WLT_${Date.now()}`
    });

    res.status(201).json({
      walletBalance: user.walletBalance,
      transaction: tx
    });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// @desc    Get wallet transaction history
// @route   GET /api/wallet/transactions
// @access  Private
export const getWalletTransactions = async (req, res) => {
  try {
    const transactions = await WalletTransaction.find({ user: req.user._id })
      .sort({ createdAt: -1 })
      .limit(100)
      .lean();
    res.json(transactions);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

