const express = require('express');
const router = express.Router();
const Order = require('../models/Order');
const Table = require('../models/Table');
const { requireCafeAdmin } = require('../middleware/auth');

const ALLOWED_STATUSES = ['pending', 'confirmed', 'preparing', 'ready', 'completed', 'cancelled'];
const ALLOWED_PAYMENT_STATUSES = ['pending', 'paid', 'failed'];

// Per-cafe SSE clients for strict multi-tenant real-time isolation
const sseClients = new Map();

function addSseClient(cafeId, res) {
    if (!sseClients.has(cafeId)) {
        sseClients.set(cafeId, new Set());
    }
    sseClients.get(cafeId).add(res);
}

function removeSseClient(cafeId, res) {
    const clients = sseClients.get(cafeId);
    if (!clients) return;
    clients.delete(res);
    if (clients.size === 0) {
        sseClients.delete(cafeId);
    }
}

function broadcastOrderEvent(req, cafeId, eventName, orderPayload) {
    const clients = sseClients.get(cafeId);
    if (clients && clients.size > 0) {
        const data = `event: ${eventName}\ndata: ${JSON.stringify(orderPayload)}\n\n`;
        for (const clientRes of clients) {
            try {
                clientRes.write(data);
            } catch {
                removeSseClient(cafeId, clientRes);
            }
        }
    }

    const io = req.app.get('io');
    if (io) {
        io.to(cafeId).emit(eventName, orderPayload);
    }
}

// POST /api/orders - Place a new order (Public QR Table Ordering)
router.post('/', async (req, res) => {
    try {
        const { cafeId, tableId, items, totalAmount, customerName, notes, paymentStatus } = req.body;

        if (!cafeId || !tableId || !Array.isArray(items) || items.length === 0) {
            return res.status(400).json({ message: 'Missing required order details' });
        }

        // Validate Table belongs to this exact Cafe
        const table = await Table.findOne({ id: tableId, cafeId });
        if (!table) {
            return res.status(404).json({ message: 'Invalid table for this cafe' });
        }

        const sanitizedItems = [];
        let computedTotal = 0;

        for (const item of items) {
            const quantity = Number(item.quantity);
            const price = Number(item.price);
            if (!item.itemId || !item.name || !Number.isFinite(quantity) || quantity < 1 || !Number.isFinite(price) || price < 0) {
                return res.status(400).json({ message: 'Invalid item details in order' });
            }
            computedTotal += price * quantity;
            sanitizedItems.push({
                itemId: String(item.itemId),
                name: String(item.name),
                price,
                quantity,
                variant: item.variant ? String(item.variant) : undefined,
                notes: item.notes ? String(item.notes).trim() : ''
            });
        }

        const safePaymentStatus = ALLOWED_PAYMENT_STATUSES.includes(paymentStatus) ? paymentStatus : 'pending';

        const newOrder = new Order({
            cafeId,
            tableId,
            tableNumber: table.tableNumber,
            items: sanitizedItems,
            totalAmount: computedTotal,
            paymentStatus: safePaymentStatus,
            notes: notes ? String(notes).trim() : '',
            customerName: customerName ? String(customerName).trim() : 'Guest',
            status: 'pending'
        });

        await newOrder.save();

        const orderPayload = newOrder.toObject();
        broadcastOrderEvent(req, cafeId, 'new-order', orderPayload);

        res.status(201).json(orderPayload);
    } catch (err) {
        console.error('Order Error:', err);
        res.status(500).json({ message: 'Failed to place order', error: err.message });
    }
});

// GET /api/orders/:cafeId/stream - Real-time SSE stream scoped strictly to authenticated cafe admin
router.get('/:cafeId/stream', requireCafeAdmin, (req, res) => {
    const { cafeId } = req.params;

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    if (res.flushHeaders) res.flushHeaders();

    res.write(`event: connected\ndata: ${JSON.stringify({ cafeId })}\n\n`);
    addSseClient(cafeId, res);

    const heartbeat = setInterval(() => {
        try {
            res.write(': ping\n\n');
        } catch {
            clearInterval(heartbeat);
            removeSseClient(cafeId, res);
        }
    }, 25000);

    req.on('close', () => {
        clearInterval(heartbeat);
        removeSseClient(cafeId, res);
    });
});

// GET /api/orders/:cafeId - List orders strictly for authenticated cafe admin
router.get('/:cafeId', requireCafeAdmin, async (req, res) => {
    try {
        const { cafeId } = req.params;
        const [orders, tables] = await Promise.all([
            Order.find({ cafeId }).sort({ createdAt: -1 }).lean(),
            Table.find({ cafeId }).select('id tableNumber').lean()
        ]);

        const tableMap = new Map(tables.map((t) => [t.id, t.tableNumber]));
        const enriched = orders.map((order) => ({
            ...order,
            tableNumber: order.tableNumber || tableMap.get(order.tableId) || order.tableId?.slice(0, 6) || 'Unknown'
        }));

        res.json(enriched);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// PATCH /api/orders/:cafeId/:orderId/status - Update order status / paymentStatus for authenticated cafe admin
router.patch('/:cafeId/:orderId/status', requireCafeAdmin, async (req, res) => {
    try {
        const { cafeId, orderId } = req.params;
        const { status, paymentStatus } = req.body;

        const updates = {};
        if (status !== undefined) {
            const normalized = status === 'new' ? 'pending' : status;
            if (!ALLOWED_STATUSES.includes(normalized)) {
                return res.status(400).json({ message: 'Invalid order status' });
            }
            updates.status = normalized;
        }

        if (paymentStatus !== undefined) {
            if (!ALLOWED_PAYMENT_STATUSES.includes(paymentStatus)) {
                return res.status(400).json({ message: 'Invalid payment status' });
            }
            updates.paymentStatus = paymentStatus;
        }

        if (Object.keys(updates).length === 0) {
            return res.status(400).json({ message: 'No valid status updates provided' });
        }

        const updatedOrder = await Order.findOneAndUpdate(
            { id: orderId, cafeId },
            { $set: updates },
            { new: true }
        ).lean();

        if (!updatedOrder) {
            return res.status(404).json({ message: 'Order not found for this cafe' });
        }

        if (!updatedOrder.tableNumber) {
            const table = await Table.findOne({ id: updatedOrder.tableId, cafeId }).select('tableNumber').lean();
            if (table) updatedOrder.tableNumber = table.tableNumber;
        }

        broadcastOrderEvent(req, cafeId, 'order-updated', updatedOrder);
        res.json(updatedOrder);
    } catch (err) {
        console.error('Order Status Update Error:', err);
        res.status(500).json({ message: 'Failed to update order status', error: err.message });
    }
});

module.exports = router;
