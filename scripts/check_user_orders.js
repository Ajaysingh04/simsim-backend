import 'dotenv/config';
import mongoose from 'mongoose';

async function main() {
  await mongoose.connect(process.env.MONGO_URI, { dbName: 'simsim' });
  const User = mongoose.model('User', new mongoose.Schema({}, { strict: false }));
  const Order = mongoose.model('Order', new mongoose.Schema({}, { strict: false }));

  const partnerUser = await User.findOne({ email: 'partner@simsim.com' });
  console.log('Partner User:', partnerUser ? { id: partnerUser._id, name: partnerUser.name, email: partnerUser.email } : 'None');

  const ajayUser = await User.findOne({ email: /ajay/i });
  console.log('Ajay User:', ajayUser ? { id: ajayUser._id, name: ajayUser.name, email: ajayUser.email } : 'None');

  const latestOrders = await Order.find().sort({ createdAt: -1 }).limit(3);
  console.log('Latest Orders:', latestOrders.map(o => ({
    id: o._id,
    orderCode: o.orderCode || o._id.toString().substring(0, 8),
    user: o.user,
    status: o.status,
    total: o.totalAmount
  })));

  // If partnerUser exists, let's create an active order for partnerUser so it shows on phone right now!
  if (partnerUser) {
    const activePartnerOrder = await Order.findOne({ user: partnerUser._id, status: { $in: ['placed', 'confirmed', 'preparing', 'out-for-delivery'] } });
    if (!activePartnerOrder) {
      const newOrder = await Order.create({
        user: partnerUser._id,
        items: [
          {
            product: null,
            name: 'Fresh Nagpur Oranges (1 kg)',
            price: 120,
            quantity: 1,
            image: 'https://images.unsplash.com/photo-1611080626919-7cf5a9dbab5b?auto=format&fit=crop&w=200&q=80'
          },
          {
            product: null,
            name: 'Amul Taaza Homogenised Toned Milk',
            price: 54,
            quantity: 2,
            image: 'https://images.unsplash.com/photo-1550583724-b2692b85b150?auto=format&fit=crop&w=200&q=80'
          }
        ],
        totalAmount: 228,
        billDetails: {
          subtotal: 228,
          deliveryFee: 0,
          grandTotal: 228
        },
        deliveryAddress: {
          name: partnerUser.name || 'SimSim Store Partner',
          phone: partnerUser.phone || '9876543211',
          street: 'Ahinsha Tower F7, Sector 62',
          city: 'Noida',
          state: 'UP',
          pincode: '201309',
          coordinates: { lat: 28.6280, lng: 77.3649 }
        },
        paymentMethod: 'ONLINE',
        paymentStatus: 'PAID',
        status: 'out-for-delivery',
        deliveryPin: '4821',
        deliveryPartner: {
          name: 'Rahul Sharma',
          phone: '+91 98765 43210',
          vehicle: 'EV Scooter DL 04 EX 8899',
          rating: 4.9
        },
        pickedUpAt: new Date(Date.now() - 5 * 60 * 1000)
      });
      console.log('Created Active out-for-delivery Order for partnerUser:', newOrder._id);
    } else {
      console.log('Existing Active Order for partnerUser:', activePartnerOrder._id, activePartnerOrder.status);
    }
  }

  process.exit(0);
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
