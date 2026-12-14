import Order from '../models/Order.js';
import Store from '../models/Store.js';
import GroupCart from '../models/GroupCart.js';

const socketHandler = (io) => {
  io.on('connection', async (socket) => {
    const user = socket.data.user;
    if (user) {
      socket.join(`user_${user._id}`);
      if (user.role === 'admin') socket.join('admin_room');
      if (user.role === 'delivery') socket.join('delivery_partners');
      if (user.role === 'partner') {
        const store = await Store.findOne({
          $or: [
            { owner: user._id }, { vendor: user._id }, { partner: user._id }, { user: user._id }
          ]
        }).select('_id');
        if (store) socket.join(`store_${store._id}`);
      }
    }

    const isOrderParticipant = async (orderId) => {
      if (!user || !orderId) return false;
      if (user.role === 'admin') return true;
      const order = await Order.findById(orderId).select('user store deliveryPartner');
      if (!order) return false;
      if (user.role === 'user') return String(order.user) === String(user._id);
      if (user.role === 'delivery') return String(order.deliveryPartner || '') === String(user._id);
      if (user.role === 'partner') {
        const store = await Store.findOne({
          _id: order.store,
          $or: [
            { owner: user._id }, { vendor: user._id }, { partner: user._id }, { user: user._id }
          ]
        }).select('_id');
        return Boolean(store);
      }
      return false;
    };

    socket.on('joinAdminRoom', () => {
      if (user?.role === 'admin') socket.join('admin_room');
    });
    socket.on('leaveAdminRoom', () => socket.leave('admin_room'));

    socket.on('joinOrderRoom', async ({ orderId } = {}) => {
      if (await isOrderParticipant(orderId)) socket.join(`order_${orderId}`);
    });
    socket.on('leaveOrderRoom', ({ orderId } = {}) => {
      if (orderId) socket.leave(`order_${orderId}`);
    });

    socket.on('joinGroupRoom', async ({ code } = {}) => {
      if (!user || typeof code !== 'string') return;
      const group = await GroupCart.findOne({
        code: code.toUpperCase(),
        status: 'active',
        'members.user': user._id
      }).select('_id');
      if (group) socket.join(`group_${code.toUpperCase()}`);
    });
    socket.on('leaveGroupRoom', ({ code } = {}) => {
      if (typeof code === 'string') socket.leave(`group_${code.toUpperCase()}`);
    });

    socket.on('joinDeliveryRoom', () => {
      if (user?.role === 'delivery') socket.join('delivery_partners');
    });
    socket.on('leaveDeliveryRoom', () => socket.leave('delivery_partners'));

    socket.on('riderDutyChanged', ({ isOnline } = {}) => {
      if (user?.role !== 'delivery') return;
      io.to('admin_room').emit('adminNotification', {
        title: isOnline ? 'Rider On Duty' : 'Rider Off Duty',
        message: `${user.name || 'Rider'} is now ${isOnline ? 'ONLINE and ready for orders' : 'OFFLINE'}.`,
        riderId: String(user._id),
        isOnline: Boolean(isOnline),
        type: 'info',
        date: new Date()
      });
    });

    socket.on('riderEmergencySos', ({ location } = {}) => {
      if (user?.role !== 'delivery') return;
      io.to('admin_room').emit('adminNotification', {
        title: 'Rider Emergency SOS',
        message: `Rider ${user.name || 'Unknown'} triggered an emergency alert.`,
        riderId: String(user._id),
        location,
        type: 'danger',
        date: new Date()
      });
    });

    socket.on('sendCoordinates', async ({ orderId, lat, lng } = {}) => {
      if (user?.role !== 'delivery' || !Number.isFinite(lat) || !Number.isFinite(lng) ||
          lat < -90 || lat > 90 || lng < -180 || lng > 180 ||
          !(await isOrderParticipant(orderId))) return;
      const coordinates = { lat, lng };
      io.to(`order_${orderId}`).emit('coordinatesUpdated', { orderId, coordinates });
      io.to('admin_room').emit('adminRiderCoordinates', { orderId, coordinates });
    });
  });
};

export default socketHandler;
