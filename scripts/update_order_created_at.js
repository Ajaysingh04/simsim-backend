import 'dotenv/config';
import mongoose from 'mongoose';

async function main() {
  await mongoose.connect(process.env.MONGO_URI, { dbName: 'simsim' });
  const Order = mongoose.model('Order', new mongoose.Schema({}, { strict: false }));
  const res = await Order.updateOne(
    { _id: '6b0d25a6ebc50bd1e14438af' },
    { $set: { createdAt: new Date(), status: 'out-for-delivery' } }
  );
  console.log('Update result:', res);
  process.exit(0);
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
