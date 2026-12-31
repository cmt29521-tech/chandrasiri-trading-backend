const express = require("express");
const mongoose = require("mongoose");
const Order = require("../models/Order");
const { protect, admin } = require("../middleware/authMiddleware");

const router = express.Router();

const ALLOWED_STATUSES = new Set([
  "Processing",
  "Shipped",
  "Delivered",
  "Cancelled",
]);

// @route GET /api/admin/orders
// @desc Get all orders (Admin only)
// @access Private/Admin
router.get("/", protect, admin, async (req, res) => {
  try {
    const orders = await Order.find({})
      .populate("user", "name email")
      .sort({ createdAt: -1 });
    return res.json(orders);
  } catch (error) {
    console.error("Admin fetch orders error:", error.message);
    return res.status(500).json({ message: "Server Error" });
  }
});

// @route PUT /api/admin/orders/:id
// @desc Update order status
// @access Private/Admin
router.put("/:id", protect, admin, async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ message: "Invalid order ID" });
    }

    const nextStatus =
      typeof req.body?.status === "string" ? req.body.status.trim() : "";

    if (!nextStatus || !ALLOWED_STATUSES.has(nextStatus)) {
      return res.status(400).json({ message: "Invalid order status" });
    }

    const order = await Order.findById(req.params.id);
    if (!order) {
      return res.status(404).json({ message: "Order not found" });
    }

    order.status = nextStatus;

    if (nextStatus === "Delivered") {
      order.isDelivered = true;
      order.deliveredAt = order.deliveredAt || new Date();
    }

    await order.save();

    const updatedOrder = await Order.findById(order._id).populate(
      "user",
      "name email"
    );
    return res.json(updatedOrder);
  } catch (error) {
    console.error("Admin update order error:", error.message);
    return res.status(500).json({ message: "Server Error" });
  }
});

// @route DELETE /api/admin/orders/:id
// @desc Delete an order
// @access Private/Admin
router.delete("/:id", protect, admin, async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ message: "Invalid order ID" });
    }

    const order = await Order.findById(req.params.id);
    if (!order) {
      return res.status(404).json({ message: "Order not found" });
    }

    await order.deleteOne();
    return res.json({ message: "Order removed" });
  } catch (error) {
    console.error("Admin delete order error:", error.message);
    return res.status(500).json({ message: "Server Error" });
  }
});

module.exports = router;