import mongoose from 'mongoose';
import jwt from 'jsonwebtoken';
import axios from 'axios';
import User from '../models/User.js';
import Store from '../models/Store.js';
import Product from '../models/Product.js';

const MONGO_URI = 'mongodb+srv://ajay:Simsim%4012345@cluster0.ylzsyef.mongodb.net/simsim?retryWrites=true&w=majority';
const JWT_SECRET = 'simsim_jwt_access_secret_2026_super_key_99';
const API_BASE = 'https://simsim-backend-cfbu.onrender.com/api';

async function main() {
  try {
    await mongoose.connect(MONGO_URI);
    console.log('Connected to MongoDB Atlas');

    let customer = await User.findOne({ role: 'customer' }) || await User.findOne({});
    if (!customer) {
      console.error('No user found');
      process.exit(1);
    }
    console.log('Found Customer:', customer.name, customer._id);

    const token = jwt.sign(
      { id: customer._id.toString(), role: customer.role || 'customer' },
      JWT_SECRET,
      { expiresIn: '7d' }
    );

    let store = await Store.findOne({ isDarkStore: true }) || await Store.findOne({});
    console.log('Using Store:', store?.name, store?._id);

    let product = await Product.findOne({}) || { _id: new mongoose.Types.ObjectId(), name: 'Lindt Dark Chocolate', price: 599 };

    const orderPayload = {
      storeId: store?._id?.toString(),
      items: [
        {
          productId: product._id?.toString(),
          name: product.name || 'Lindt Dark Chocolate',
          quantity: 1,
          price: product.price || 599
        }
      ],
      deliveryAddress: {
        street: 'Ahinsha Tower F7, Sector 62, Noida',
        city: 'Noida',
        lat: 28.6280,
        lng: 77.3649,
        customerName: 'Ajay Singh',
        customerPhone: '+91 98765 43210'
      },
      paymentMethod: 'cod',
      preVerified: true
    };

    console.log('Sending checkout request to Render production backend...');
    const res = await axios.post(`${API_BASE}/orders`, orderPayload, {
      headers: {
        Authorization: `Bearer ${token}`
      }
    });

    console.log('✅ Order created successfully on Render:', res.data?.data?._id || res.data);
    process.exit(0);
  } catch (err) {
    console.error('Order creation error:', err.response?.data || err.message);
    process.exit(1);
  }
}

main();
