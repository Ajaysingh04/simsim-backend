import express from 'express';
import http from 'http';
import { Server } from 'socket.io';
import jwt from 'jsonwebtoken';
import { verifyToken } from '@clerk/clerk-sdk-node';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import passport from 'passport';
import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
dotenv.config({ path: path.join(__dirname, '.env') });
dotenv.config(); // fallback root env
import connectDB from './config/db.js';
import User from './models/User.js';
import configurePassport from './config/passport.js';
import socketHandler from './utils/socketHandler.js';

import authRoutes from './routes/authRoutes.js';
import storeRoutes from './routes/storeRoutes.js';
import productRoutes from './routes/productRoutes.js';
import couponRoutes from './routes/couponRoutes.js';
import orderRoutes from './routes/orderRoutes.js';
import advancedRoutes from './routes/advancedRoutes.js';
import reviewRoutes from './routes/reviewRoutes.js';
import settingsRoutes from './routes/settingsRoutes.js';
import userRoutes from './routes/userRoutes.js';
import withdrawalRoutes from './routes/withdrawalRoutes.js';
import partnerRoutes from './routes/partnerRoutes.js';
import bannerRoutes from './routes/bannerRoutes.js';
import pageRoutes from './routes/pageRoutes.js';
import supportRoutes from './routes/supportRoutes.js';
import uploadRoutes from './routes/uploadRoutes.js';
import vendorRoutes from './routes/vendorRoutes.js';
import cartRoutes from './routes/cartRoutes.js';
import notificationRoutes from './routes/notificationRoutes.js';
import walletRoutes from './routes/walletRoutes.js';

import { errorHandler, notFound } from './middleware/errorMiddleware.js';

// Initialize env loads
dotenv.config();

// Initialize passport Oauth settings
configurePassport();

const app = express();
const server = http.createServer(app);

const allowedOrigins = [
  process.env.CLIENT_URL,
  process.env.FRONTEND_URL,
  'https://quickcommerce.appsica.com',
  'https://quick-commerce-nu.vercel.app',
  'http://localhost',
  'https://localhost',
  'https://127.0.0.1',
  'capacitor://localhost',
  'ionic://localhost',
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'http://localhost:3000',
  'http://127.0.0.1:3000'
].filter(Boolean);

const isOriginAllowed = (origin) => {
  if (!origin) return true;
  if (allowedOrigins.includes(origin)) return true;
  if (origin.startsWith('http://localhost:') || origin.startsWith('http://127.0.0.1:')) return true;
  if (origin.startsWith('https://localhost:') || origin.startsWith('https://127.0.0.1:')) return true;
  if (origin.includes('vercel.app')) return true;
  if (origin.includes('appsica.com')) return true;
  return false;
};

// Setup Socket.io
const io = new Server(server, {
  cors: {
    origin: (origin, callback) => callback(null, isOriginAllowed(origin)),
    methods: ['GET', 'POST'],
    credentials: true
  }
});

io.use(async (socket, next) => {
  const authToken = socket.handshake.auth?.token ||
    socket.handshake.headers.authorization?.replace(/^Bearer\s+/i, '');
  if (!authToken) return next();

  try {
    let user = null;
    if (process.env.CLERK_SECRET_KEY) {
      try {
        const clerkUser = await verifyToken(authToken, { secretKey: process.env.CLERK_SECRET_KEY });
        user = await User.findOne({ clerkId: clerkUser.sub }).select('-password');
      } catch {
        // Fall through to the project's local JWT authentication.
      }
    }
    if (!user) {
      const decoded = jwt.verify(authToken, process.env.JWT_ACCESS_SECRET);
      user = await User.findById(decoded.id).select('-password');
    }
    if (!user) return next(new Error('Authentication failed'));
    socket.data.user = user;
    next();
  } catch {
    next(new Error('Authentication failed'));
  }
});

// Bind io to global variable for controller access
global.io = io;
socketHandler(io);

// Middleware
app.use(cors({
  origin: (origin, callback) => callback(null, isOriginAllowed(origin)),
  credentials: true
}));
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));
app.use(cookieParser());
app.use(passport.initialize());

// Serve static uploads
app.use('/uploads', express.static(path.join(__dirname, 'uploads')));

// Active Routes
app.use('/api/auth', authRoutes);
app.use('/api/stores', storeRoutes);
app.use('/api/products', productRoutes);
app.use('/api/coupons', couponRoutes);
app.use('/api/orders', orderRoutes);
app.use('/api/advanced', advancedRoutes);
app.use('/api/reviews', reviewRoutes);
app.use('/api/settings', settingsRoutes);
app.use('/api/users', userRoutes);
app.use('/api/withdrawals', withdrawalRoutes);
app.use('/api/partner', partnerRoutes);
app.use('/api/banners', bannerRoutes);
app.use('/api/pages', pageRoutes);
app.use('/api/support', supportRoutes);
app.use('/api/upload', uploadRoutes);
app.use('/api/vendor', vendorRoutes);
app.use('/api/cart', cartRoutes);
app.use('/api/notifications', notificationRoutes);
app.use('/api/wallet', walletRoutes);

// Base Route
app.get('/', (req, res) => {
  res.send('ZELZI 10-Minute Grocery Delivery Platform Backend API is running...');
});

// Catch NotFound & Exceptions
app.use(notFound);
app.use(errorHandler);

const PORT = process.env.PORT || 5000;

const startServer = async () => {
  await connectDB();
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Server running in ${process.env.NODE_ENV || 'development'} mode on port ${PORT}`);
  });
};

startServer();
