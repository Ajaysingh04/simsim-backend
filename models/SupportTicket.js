import mongoose from 'mongoose';

const supportTicketSchema = new mongoose.Schema({
  user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', index: true },
  name: { type: String, required: true },
  email: { type: String, required: true },
  role: { type: String, default: 'user' },
  subject: { type: String, required: true },
  message: { type: String, required: true },
  ticketRef: { type: String },
  status: { type: String, enum: ['open', 'resolved'], default: 'open' }
}, { timestamps: true });

const SupportTicket = mongoose.model('SupportTicket', supportTicketSchema);
export default SupportTicket;

