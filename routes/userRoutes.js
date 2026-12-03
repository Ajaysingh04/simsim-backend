import express from 'express';
import { updateProfilePicture, submitKyc, getProfile, updateProfile, deleteMyAccount, getSearchHistory, addSearchHistory, clearSearchHistory, getAllUsers, updateKycStatus, updatePassword, toggleWishlist, getWishlist, getUserDetails, saveFcmToken, adminCreateUser, updateUserStatus } from '../controllers/userController.js';
import { protect, restrictTo } from '../middleware/authMiddleware.js';
import upload, { uploadToCloudinary, uploadMultipleToCloudinary } from '../middleware/uploadMiddleware.js';

const router = express.Router();

router.get('/', protect, restrictTo('admin'), getAllUsers);
router.post('/admin-create', protect, restrictTo('admin'), adminCreateUser);
router.put('/:id/status', protect, restrictTo('admin'), updateUserStatus);
router.get('/:id/details', protect, restrictTo('admin'), getUserDetails);
router.put('/:id/kyc', protect, restrictTo('admin'), updateKycStatus);

router.put('/profile/avatar', protect, upload.single('image'), uploadToCloudinary, updateProfilePicture);

router.get('/profile', protect, getProfile);
router.put('/profile', protect, updateProfile);
router.delete('/profile', protect, deleteMyAccount);
router.get('/search-history', protect, getSearchHistory);
router.post('/search-history', protect, addSearchHistory);
router.delete('/search-history', protect, clearSearchHistory);
router.put('/profile/password', protect, updatePassword);
router.put('/fcm-token', protect, saveFcmToken);

router.get('/wishlist', protect, getWishlist);
router.post('/wishlist/toggle', protect, toggleWishlist);

router.post('/delivery/kyc', protect, upload.fields([
  { name: 'pan', maxCount: 1 },
  { name: 'aadhar', maxCount: 1 },
  { name: 'license', maxCount: 1 },
  { name: 'video', maxCount: 1 }
]), uploadMultipleToCloudinary, submitKyc);

export default router;
