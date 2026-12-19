import mongoose from 'mongoose';

const connectDB = async () => {
  const uri = process.env.MONGO_URI || 'mongodb://localhost:27017/appsica';
  try {
    const conn = await mongoose.connect(uri, {
      serverSelectionTimeoutMS: 15000,
    });
    console.log(`MongoDB Connected: ${conn.connection.host}`);
    return conn;
  } catch (error) {
    console.warn(`MongoDB Connection Error: ${error.message}`);
    console.warn('Retrying MongoDB connection in 5 seconds...');
    setTimeout(() => {
      mongoose.connect(uri, { serverSelectionTimeoutMS: 15000 }).catch((err) => {
        console.warn(`MongoDB Retry Failed: ${err.message}`);
      });
    }, 5000);
    return null;
  }
};

export default connectDB;
