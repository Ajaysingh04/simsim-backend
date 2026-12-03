import express from 'express';
import upload, { uploadToCloudinary } from '../middleware/uploadMiddleware.js';

const router = express.Router();

router.post('/', upload.single('image'), uploadToCloudinary, (req, res) => {
  let url = req.file?.cloudinaryUrl || req.file?.path;
  if (!url) {
    return res.status(400).json({ message: 'No file uploaded' });
  }
  if (typeof url === 'string' && url.startsWith('http://simsim-backend-cfbu.onrender.com')) {
    url = url.replace('http://', 'https://');
  }
  res.json({ url, imageUrl: url });
});

export default router;
