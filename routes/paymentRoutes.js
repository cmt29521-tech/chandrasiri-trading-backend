import crypto from "crypto";
import express from "express";
import Order from "../models/Order.js";
import Product from "../models/Product.js";

const router = express.Router();

const md5Upper = (value) =>
  crypto.createHash("md5").update(String(value)).digest("hex").toUpperCase();

const getPayHereConfig = () => {
  const isLive = process.env.PAYHERE_ENV === "live";
  return {
    isLive,
    merchantId: process.env.PAYHERE_MERCHANT_ID,
    merchantSecret: process.env.PAYHERE_MERCHANT_SECRET,
    notifyUrl: process.env.PAYHERE_NOTIFY_URL,
    returnUrl: process.env.PAYHERE_RETURN_URL,
    cancelUrl: process.env.PAYHERE_CANCEL_URL,
    checkoutUrl: isLive
      ? "https://www.payhere.lk/pay/checkout"
      : "https://sandbox.payhere.lk/pay/checkout",
  };
};

// Deduct spare-parts stock once per paid order
const deductOrderStockOnce = async (order) => {
  if (!order || order.inventoryDeducted) return;

  const items = Array.isArray(order.orderItems) ? order.orderItems : [];
  for (const item of items) {
    const productId = item.productId || item.product;
    const qty = Number(item.quantity || item.qty || 0);
    if (!productId || qty <= 0) continue;

    await Product.updateOne(
      { _id: productId },
      { $inc: { countInStock: -qty } }
    );
  }

  await Order.updateOne(
    { _id: order._id },
    { $set: { inventoryDeducted: true } }
  );
};

// 1. Server-signed PayHere checkout payload (call from CheckoutPage before submitting)
router.post("/payhere/checkout", async (req, res) => {
  try {
    const { orderId } = req.body;
    if (!orderId) {
      return res.status(400).json({ message: "orderId is required" });
    }

    const order = await Order.findById(orderId);
    if (!order) {
      return res.status(404).json({ message: "Order not found" });
    }

    if (order.paymentStatus === "paid" || order.isPaid) {
      return res.status(400).json({ message: "Order is already paid" });
    }

    const cfg = getPayHereConfig();
    if (!cfg.merchantId || !cfg.merchantSecret) {
      return res.status(500).json({ message: "PayHere credentials missing" });
    }

    const currency = "LKR";
    const amount = Number(order.totalPrice ?? order.totalAmount ?? 0).toFixed(2);
    const secretHash = md5Upper(cfg.merchantSecret);
    const hash = md5Upper(
      `${cfg.merchantId}${order._id}${amount}${currency}${secretHash}`
    );

    const shipping = order.shippingAddress || {};

    return res.json({
      checkoutUrl: cfg.checkoutUrl,
      payload: {
        merchant_id: cfg.merchantId,
        return_url: cfg.returnUrl,
        cancel_url: cfg.cancelUrl,
        notify_url: cfg.notifyUrl,
        order_id: String(order._id),
        items: `Chandrasiri Trading Order #${order._id}`,
        currency,
        amount,
        hash,
        first_name: shipping.firstName || order.user?.name || "Customer",
        last_name: shipping.lastName || "",
        email: shipping.email || order.user?.email || "customer@example.com",
        phone: shipping.phone || "0770000000",
        address: shipping.address || "Sri Lanka",
        city: shipping.city || "Colombo",
        country: "Sri Lanka",
      },
    });
  } catch (err) {
    console.error("PayHere checkout init error:", err);
    return res.status(500).json({ message: "Failed to initialize payment" });
  }
});

// 2. PayHere notify_url webhook (server-to-server verification)
router.post(
  "/payhere/notify",
  express.urlencoded({ extended: false }),
  async (req, res) => {
    try {
      const {
        merchant_id,
        order_id,
        payhere_amount,
        payhere_currency,
        status_code,
        md5sig,
        payment_id,
      } = req.body;

      const cfg = getPayHereConfig();
      if (!cfg.merchantId || !cfg.merchantSecret) {
        return res.status(500).send("Missing server config");
      }

      if (merchant_id !== cfg.merchantId) {
        return res.status(400).send("Invalid merchant_id");
      }

      // PayHere md5sig check
      const secretHash = md5Upper(cfg.merchantSecret);
      const localSig = md5Upper(
        `${merchant_id}${order_id}${payhere_amount}${payhere_currency}${status_code}${secretHash}`
      );

      if (localSig !== String(md5sig || "").toUpperCase()) {
        return res.status(400).send("Invalid signature");
      }

      const order = await Order.findById(order_id);
      if (!order) {
        return res.status(404).send("Order not found");
      }

      const expectedAmount = Number(
        order.totalPrice ?? order.totalAmount ?? 0
      ).toFixed(2);
      const receivedAmount = Number(payhere_amount).toFixed(2);

      if (payhere_currency !== "LKR" || receivedAmount !== expectedAmount) {
        return res.status(400).send("Amount or currency mismatch");
      }

      if (status_code === "2") {
        const updatedOrder = await Order.findOneAndUpdate(
          { _id: order_id, paymentStatus: { $ne: "paid" } },
          {
            $set: {
              paymentStatus: "paid",
              isPaid: true,
              paidAt: new Date(),
              status: "Processing",
              payherePaymentId: payment_id,
            },
          },
          { new: true }
        );

        if (updatedOrder) {
          await deductOrderStockOnce(updatedOrder);
        }
      } else if (status_code === "-1" || status_code === "-2" || status_code === "-3") {
        await Order.updateOne(
          { _id: order_id, paymentStatus: { $ne: "paid" } },
          { $set: { paymentStatus: "failed" } }
        );
      }

      return res.status(200).send("OK");
    } catch (err) {
      console.error("PayHere notify error:", err);
      return res.status(500).send("Server error");
    }
  }
);

export default router;