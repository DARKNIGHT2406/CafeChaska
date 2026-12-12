const mongoose = require('mongoose');
const { v4: uuidv4 } = require('uuid');

const orderItemSchema = new mongoose.Schema({
    itemId: { type: String, required: true },
    name: { type: String, required: true },
    price: { type: Number, required: true },
    quantity: { type: Number, required: true, default: 1 },
    variant: String,
    notes: { type: String, default: '' }
});

const orderSchema = new mongoose.Schema({
    id: { type: String, default: uuidv4, unique: true },
    cafeId: { type: String, required: true, index: true, ref: 'Cafe' },
    tableId: { type: String, required: true, index: true, ref: 'Table' },
    tableNumber: { type: String, default: '' },
    items: [orderItemSchema],
    totalAmount: { type: Number, required: true },
    paymentStatus: {
        type: String,
        enum: ['pending', 'paid', 'failed'],
        default: 'pending'
    },
    status: {
        type: String,
        enum: ['pending', 'confirmed', 'preparing', 'ready', 'completed', 'cancelled'],
        default: 'pending'
    },
    notes: { type: String, default: '' },
    customerName: String,
    createdAt: { type: Date, default: Date.now }
});

orderSchema.index({ cafeId: 1, createdAt: -1 });
orderSchema.index({ cafeId: 1, status: 1 });

module.exports = mongoose.model('Order', orderSchema);
