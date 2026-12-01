import mongoose from 'mongoose';
import User from '../models/User.js';
import Order from '../models/Order.js';

async function updateDB() {
  try {
    await mongoose.connect('mongodb+srv://ajay:Simsim%4012345@cluster0.ylzsyef.mongodb.net/simsim?retryWrites=true&w=majority');
    
    // 1. Update user names without touching email if email causes conflict
    const u1 = await User.updateMany({ name: /Customer\s*\(Demo\)/i }, { $set: { name: 'Ajay Singh' } });
    const u2 = await User.updateMany({ name: /Store Partner\s*\(Demo\)/i }, { $set: { name: 'SimSim Store Partner' } });
    const u3 = await User.updateMany({ name: /Super Admin\s*\(Demo\)/i }, { $set: { name: 'SimSim Super Admin' } });
    const u4 = await User.updateMany({ name: /Rider\s*\(Demo\)/i }, { $set: { name: 'Rahul Sharma' } });
    
    console.log('Users updated:', { u1: u1.modifiedCount, u2: u2.modifiedCount, u3: u3.modifiedCount, u4: u4.modifiedCount });

    // 2. Update orders customerName
    const o1 = await Order.updateMany(
      { $or: [{ customerName: /Demo/i }, { customerName: /Priya/i }, { customerName: null }] },
      { $set: { customerName: 'Ajay Singh', customerPhone: '+91 98765 43210' } }
    );
    console.log('Orders updated:', o1.modifiedCount);

    const users = await User.find({}).select('name email role');
    console.log('CURRENT USERS IN DB:', JSON.stringify(users, null, 2));

    process.exit(0);
  } catch (err) {
    console.error('Migration error:', err);
    process.exit(1);
  }
}

updateDB();
