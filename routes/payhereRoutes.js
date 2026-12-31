const crypto = require("crypto");
const express = require("express");
const mongoose = require("mongoose");
const Checkout = require("../models/Checkout");
const Order = require("../models/Order");
const User = require("../models/User");
const { protect } = require("../middleware/authMiddleware");
const { finalizePaidCheckout } = require("./checkoutRoutes");

const router = express.Router();

function md5Upper(value) {
  return crypto
    .createHash("md5")
    .update(String(value))
    .digest("hex")
    .toUpperCase();
}

function toValidUrl(rawValue) {
  const trimmed = String(rawValue || "").trim();
  if (!trimmed) return "";
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.toString();
    }
    return "";
  } catch {
    return "";
  }
}

function getPayhereConfig() {
  const env =
    String(process.env.PAYHERE_ENV || "sandbox").toLowerCase() === "live"
      ? "live"
      : "sandbox";

  const merchantId = String(process.env.PAYHERE_MERCHANT_ID || "").trim();
  const merchantSecret = String(
    process.env.PAYHERE_MERCHANT_SECRET || ""
  ).trim();

  const checkoutUrl =
    env === "live"
      ? "https://www.payhere.lk/pay/checkout"
      : "https://sandbox.payhere.lk/pay/checkout";

  return { env, merchantId, merchantSecret, checkoutUrl };
}

function buildCheckoutHash({
  merchantId,
  orderId,
  amountFormatted,
  currency,
  merchantSecret,
}) {
  const secretHash = md5Upper(merchantSecret);
  return md5Upper(
    `${merchantId}${orderId}${amountFormatted}${currency}${secretHash}`
  );
}

function verifyNotifySignature({
  merchantId,
  orderId,
  payhereAmount,
  payhereCurrency,
  statusCode,
  merchantSecret,
  receivedMd5Sig,
}) {
  if (!receivedMd5Sig) return false;
  const secretHash = md5Upper(merchantSecret);
  const expected = md5Upper(
    `${merchantId}${orderId}${payhereAmount}${payhereCurrency}${statusCode}${secretHash}`
  );

  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(String(receivedMd5Sig).trim().toUpperCase(), "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

// @route POST /api/payments/payhere/checkout
// @desc Build signed PayHere payment form payload for an existing Checkout
// @access Private
router.post("/checkout", protect, async (req, res) => {
  const { checkoutId } = req.body || {};

  if (!mongoose.Types.ObjectId.isValid(checkoutId)) {
    return res.status(400).json({ message: "Valid checkoutId is required" });
  }

  const { merchantId, merchantSecret, checkoutUrl } = getPayhereConfig();
  if (!merchantId || !merchantSecret) {
    return res
      .status(500)
      .json({ message: "PayHere merchant credentials are not configured" });
  }

  try {
    const checkout = await Checkout.findById(checkoutId);
    if (!checkout) {
      return res.status(404).json({ message: "Checkout not found" });
    }

    const isOwner =
      checkout.user && checkout.user.toString() === req.user._id.toString();
    if (!isOwner && req.user.role !== "admin") {
      return res.status(403).json({ message: "Not authorized" });
    }

    if (checkout.isPaid || checkout.isFinalized) {
      return res
        .status(400)
        .json({ message: "Checkout is already paid or finalized" });
    }

    const numericTotal = Number(checkout.totalPrice);
    if (!Number.isFinite(numericTotal) || numericTotal <= 0) {
      return res.status(400).json({ message: "Invalid checkout total" });
    }

    const user = await User.findById(checkout.user).select("name email phone");
    const currency = String(process.env.PAYHERE_CURRENCY || "LKR").trim();
    const amountFormatted = numericTotal.toFixed(2);
    const orderId = String(checkout._id);

    const hash = buildCheckoutHash({
      merchantId,
      orderId,
      amountFormatted,
      currency,
      merchantSecret,
    });

    const itemsSummary = (checkout.checkoutItems || [])
      .map(
        (item) =>
          `${String(item.name || "Item").replace(/[^\w\s-]/g, "")} x${item.quantity}`
      )
      .join(" - ")
      .slice(0, 200);

    const fullName = String(
      checkout.shippingAddress?.fullName ||
        [
          checkout.shippingAddress?.firstName,
          checkout.shippingAddress?.lastName,
        ]
          .filter(Boolean)
          .join(" ") ||
        user?.name ||
        "Customer"
    ).trim();
    const [firstName, ...restName] = fullName.split(/\s+/);
    const lastName = restName.join(" ") || "Customer";

    const cleanPhone = String(
      checkout.whatsappNumber ||
        checkout.shippingAddress?.phone ||
        user?.phone ||
        "0700000000"
    )
      .replace(/[^\d+]/g, "")
      .slice(0, 20);

    const returnUrl = toValidUrl(process.env.PAYHERE_RETURN_URL);
    const cancelUrl = toValidUrl(process.env.PAYHERE_CANCEL_URL);
    const notifyUrl = toValidUrl(process.env.PAYHERE_NOTIFY_URL);

    const payload = {
      merchant_id: merchantId,
      ...(returnUrl ? { return_url: returnUrl } : {}),
      ...(cancelUrl ? { cancel_url: cancelUrl } : {}),
      ...(notifyUrl ? { notify_url: notifyUrl } : {}),
      order_id: orderId,
      items: itemsSummary || "Order",
      currency,
      amount: amountFormatted,
      first_name: (firstName || "Customer").slice(0, 50),
      last_name: (lastName || "Customer").slice(0, 50),
      email: String(user?.email || "customer@example.com").trim(),
      phone: cleanPhone || "0700000000",
      address: String(checkout.shippingAddress?.address || "Colombo").slice(
        0,
        120
      ),
      city: String(checkout.shippingAddress?.city || "Colombo").slice(0, 60),
      country: "Sri Lanka",
      hash,
    };

    return res.status(200).json({ checkoutUrl, payload });
  } catch (error) {
    console.error("PayHere checkout init error:", error.message);
    return res.status(500).json({ message: "Failed to initialize PayHere" });
  }
});

// @route POST /api/payments/payhere/notify
// @desc Server-to-server PayHere webhook: verify, mark Checkout paid, create Order
// @access Public (signature verified)
router.post("/notify", async (req, res) => {
  const {
    merchant_id,
    order_id,
    payhere_amount,
    payhere_currency,
    status_code,
    md5sig,
    payment_id,
    method,
  } = req.body || {};

  const { merchantId, merchantSecret } = getPayhereConfig();
  if (!merchantId || !merchantSecret) {
    console.error("PayHere notify missing merchant credentials");
    return res.status(500).send("Server configuration error");
  }

  if (!order_id || !mongoose.Types.ObjectId.isValid(order_id)) {
    return res.status(400).send("Invalid order_id");
  }

  if (String(merchant_id || "").trim() !== merchantId) {
    return res.status(400).send("Invalid merchant_id");
  }

  const validSig = verifyNotifySignature({
    merchantId,
    orderId: String(order_id).trim(),
    payhereAmount: String(payhere_amount || "").trim(),
    payhereCurrency: String(payhere_currency || "").trim(),
    statusCode: String(status_code || "").trim(),
    merchantSecret,
    receivedMd5Sig: md5sig,
  });

  if (!validSig) {
    console.warn("PayHere notify invalid md5sig for order:", order_id);
    return res.status(400).send("Invalid signature");
  }

  try {
    const checkout = await Checkout.findById(order_id);
    if (!checkout) {
      return res.status(404).send("Checkout not found");
    }

    const expectedCurrency = String(
      process.env.PAYHERE_CURRENCY || "LKR"
    ).trim();
    const expectedAmount = Number(checkout.totalPrice).toFixed(2);
    const receivedAmount = Number(payhere_amount).toFixed(2);

    if (
      String(payhere_currency || "").trim() !== expectedCurrency ||
      !Number.isFinite(Number(payhere_amount)) ||
      receivedAmount !== expectedAmount
    ) {
      console.warn("PayHere notify amount/currency mismatch:", {
        order_id,
        expectedCurrency,
        payhere_currency,
        expectedAmount,
        receivedAmount,
      });
      return res.status(400).send("Amount or currency mismatch");
    }

    const code = String(status_code || "").trim();

    if (code === "2") {
      await Checkout.findOneAndUpdate(
        { _id: checkout._id },
        {
          $set: {
            isPaid: true,
            paymentStatus: "paid",
            paidAt: checkout.paidAt || new Date(),
            paymentDetails: {
              payherePaymentId: payment_id || "",
              method: method || "PayHere",
              statusCode: code,
            },
          },
        }
      );

      const { order } = await finalizePaidCheckout(checkout._id);
      if (order && payment_id && !order.payherePaymentId) {
        await Order.updateOne(
          { _id: order._id },
          { $set: { payherePaymentId: String(payment_id) } }
        );
      }

      return res.status(200).send("OK");
    }

    if (code === "-1" || code === "-2" || code === "-3") {
      if (!checkout.isPaid) {
        await Checkout.updateOne(
          { _id: checkout._id },
          {
            $set: {
              paymentStatus: code === "-2" ? "failed" : "cancelled",
              paymentDetails: {
                payherePaymentId: payment_id || "",
                statusCode: code,
              },
            },
          }
        );
      }
      return res.status(200).send("OK");
    }

    return res.status(200).send("OK");
  } catch (error) {
    console.error("PayHere notify processing error:", error.message);
    if (error?.message === "OUT_OF_STOCK") {
      return res.status(409).send("Out of stock");
    }
    return res.status(500).send("Webhook error");
  }
});

module.exports = router;