import express from 'express';
import upload, { uploadToCloudinary } from '../middleware/uploadMiddleware.js';

const router = express.Router();

router.post('/', upload.single('image'), uploadToCloudinary, (req, res) => {
  const url = req.file?.cloudinaryUrl || req.file?.path;
  if (!url) {
    return res.status(400).json({ message: 'No file uploaded' });
  }
  res.json({ url, imageUrl: url });
});

export default router;
