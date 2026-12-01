import mongoose from 'mongoose';
import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
dotenv.config({ path: path.join(__dirname, '../.env') });

const updateStores = async () => {
  try {
    const mongoUri = process.env.MONGO_URI || 'mongodb+srv://ajay:Simsim%4012345@cluster0.ylzsyef.mongodb.net/simsim?retryWrites=true&w=majority';
    await mongoose.connect(mongoUri);
    console.log('Connected to MongoDB Atlas');

    const Store = mongoose.connection.collection('stores');
    await Store.updateOne(
      { name: /Noida Central/i },
      {
        $set: {
          coordinates: { lat: 28.6280, lng: 77.3649 },
          deliveryRadius: 3.5,
          isDarkStore: true,
          deliveryTime: 8,
          address: {
            street: 'Ahinsha Tower F7, Sector 62',
            city: 'Noida',
            state: 'Uttar Pradesh',
            zipCode: '201301'
          }
        }
      }
    );

    await Store.updateOne(
      { name: /Green Grocers/i },
      {
        $set: {
          coordinates: { lat: 28.5355, lng: 77.3910 },
          deliveryRadius: 3.5,
          isDarkStore: true,
          deliveryTime: 10,
          address: {
            street: 'Plot 14, Sector 18',
            city: 'Noida',
            state: 'Uttar Pradesh',
            zipCode: '201301'
          }
        }
      }
    );

    const stores = await Store.find({}).toArray();
    console.log('Successfully configured Dark Stores:');
    stores.forEach(s => console.log(`🏪 ${s.name} | Coords: [${s.coordinates?.lat}, ${s.coordinates?.lng}] | Radius: ${s.deliveryRadius} km | ETA: ${s.deliveryTime} mins`));

    process.exit(0);
  } catch (err) {
    console.error('Error updating stores:', err);
    process.exit(1);
  }
};

updateStores();
