const express = require("express");
const mongoose = require("mongoose");
const Checkout = require("../models/Checkout");
const Cart = require("../models/Cart");
const Order = require("../models/Order");
const Product = require("../models/Product");
const DiscountInquiry = require("../models/DiscountInquiry");
const { protect, admin } = require("../middleware/authMiddleware");
const { calculateShippingFee } = require("../utils/calculateShipping");

const router = express.Router();

const normalizeDeliveryMethod = (value) =>
  value === "bus" ? "bus" : "courier";

const normalizePaymentMethod = (value) => {
  const cleaned = String(value || "").trim();
  if (!cleaned) return "PayHere";
  return cleaned.slice(0, 40);
};

// Shared idempotent helper: deduct stock once & create Order from a paid Checkout
async function finalizePaidCheckout(checkoutId) {
  const existingOrder = await Order.findOne({ checkoutId });
  if (existingOrder) {
    return { order: existingOrder, created: false };
  }

  const checkout = await Checkout.findById(checkoutId);
  if (!checkout) {
    const err = new Error("CHECKOUT_NOT_FOUND");
    err.status = 404;
    throw err;
  }

  if (!checkout.isPaid) {
    const err = new Error("CHECKOUT_NOT_PAID");
    err.status = 400;
    throw err;
  }

  const claimedCheckout = await Checkout.findOneAndUpdate(
    { _id: checkout._id, isPaid: true, isFinalized: false },
    { $set: { isFinalized: true, finalizedAt: new Date() } },
    { new: true }
  );

  if (!claimedCheckout) {
    const racedOrder = await Order.findOne({ checkoutId: checkout._id });
    if (racedOrder) {
      return { order: racedOrder, created: false };
    }
    const err = new Error("ALREADY_FINALIZING");
    err.status = 409;
    throw err;
  }

  const cleanDeliveryMethod = normalizeDeliveryMethod(
    claimedCheckout.deliveryMethod
  );
  const decrementedItems = [];

  try {
    for (const item of claimedCheckout.checkoutItems || []) {
      const qty = Math.floor(Number(item?.quantity));
      const pid = item?.productId;

      if (!pid || !Number.isFinite(qty) || qty <= 0) {
        const err = new Error("INVALID_CHECKOUT_ITEM");
        err.status = 400;
        throw err;
      }

      const updatedProduct = await Product.findOneAndUpdate(
        { _id: pid, countInStock: { $gte: qty } },
        { $inc: { countInStock: -qty } },
        { new: true }
      );

      if (!updatedProduct) {
        const err = new Error("OUT_OF_STOCK");
        err.status = 409;
        throw err;
      }

      decrementedItems.push({ productId: pid, quantity: qty });
    }

    const finalOrder = await Order.create({
      user: claimedCheckout.user,
      checkoutId: claimedCheckout._id,
      orderItems: claimedCheckout.checkoutItems,
      shippingAddress: claimedCheckout.shippingAddress,
      deliveryMethod: cleanDeliveryMethod,
      shippingFee: Number(claimedCheckout.shippingFee || 0),
      whatsappNumber:
        cleanDeliveryMethod === "bus"
          ? String(claimedCheckout.whatsappNumber || "").trim()
          : "",
      busDispatch: claimedCheckout.busDispatch || {
        route: "",
        busNumber: "",
        conductorPhone: "",
        notes: "",
      },
      paymentMethod: claimedCheckout.paymentMethod,
      discountInquiryId: claimedCheckout.discountInquiryId || undefined,
      discountAmount: Number(claimedCheckout.discountAmount || 0),
      totalPrice: claimedCheckout.totalPrice,
      isPaid: true,
      paidAt: claimedCheckout.paidAt || claimedCheckout.finalizedAt,
      isDelivered: false,
      paymentStatus: "paid",
      status: "Paid",
      payherePaymentId:
        claimedCheckout.paymentDetails?.payherePaymentId || undefined,
    });

    if (claimedCheckout.discountInquiryId) {
      await DiscountInquiry.findByIdAndUpdate(
        claimedCheckout.discountInquiryId,
        {
          $set: {
            status: "redeemed",
            isClosed: true,
            closedAt: new Date(),
            redeemedOrderId: finalOrder._id,
          },
        }
      ).catch((inqErr) =>
        console.error("DiscountInquiry redeem failed:", inqErr.message)
      );
    }

    await Cart.findOneAndDelete({ user: claimedCheckout.user }).catch(
      (cartErr) =>
        console.error("Cart cleanup failed after order creation:", cartErr.message)
    );

    return { order: finalOrder, created: true };
  } catch (err) {
    for (const done of decrementedItems) {
      await Product.findByIdAndUpdate(done.productId, {
        $inc: { countInStock: done.quantity },
      }).catch((restoreErr) =>
        console.error("Stock restore failed:", restoreErr.message)
      );
    }

    if (err?.code === 11000) {
      const existing = await Order.findOne({ checkoutId: claimedCheckout._id });
      if (existing) {
        return { order: existing, created: false };
      }
    }

    await Checkout.findByIdAndUpdate(claimedCheckout._id, {
      $set: { isFinalized: false },
      $unset: { finalizedAt: "" },
    }).catch((rollbackErr) =>
      console.error("Rollback failed for checkout:", rollbackErr.message)
    );

    throw err;
  }
}

// @route POST /api/checkout
// @desc Create a new checkout session with server-verified prices, shipping & stock
// @access Private
router.post("/", protect, async (req, res) => {
  const {
    checkoutItems,
    shippingAddress,
    paymentMethod,
    deliveryMethod,
    whatsappNumber,
    discountInquiryId,
    contextKey,
  } = req.body || {};

  if (!Array.isArray(checkoutItems) || checkoutItems.length === 0) {
    return res.status(400).json({ message: "no items in checkout" });
  }

  if (!shippingAddress || typeof shippingAddress !== "object") {
    return res.status(400).json({ message: "shippingAddress is required" });
  }

  const cleanDeliveryMethod = normalizeDeliveryMethod(deliveryMethod);
  const cleanWhatsapp =
    cleanDeliveryMethod === "bus"
      ? String(whatsappNumber || "").trim()
      : "";

  if (cleanDeliveryMethod === "bus" && !cleanWhatsapp) {
    return res.status(400).json({
      message: "WhatsApp mobile number is required for By Bus delivery",
    });
  }

  try {
    const productIds = checkoutItems
      .map((item) => item?.productId || item?._id || item?.product)
      .filter((id) => mongoose.Types.ObjectId.isValid(id));

    if (productIds.length !== checkoutItems.length) {
      return res
        .status(400)
        .json({ message: "Invalid product ID in checkoutItems" });
    }

    const uniqueIds = [...new Set(productIds.map((id) => String(id)))];
    const dbProducts = await Product.find({ _id: { $in: uniqueIds } });
    const productMap = new Map(dbProducts.map((p) => [String(p._id), p]));

    let subtotal = 0;
    const verifiedItems = [];

    for (const item of checkoutItems) {
      const pid = String(item?.productId || item?._id || item?.product);
      const product = productMap.get(pid);
      if (!product) {
        return res.status(404).json({ message: `Product not found: ${pid}` });
      }

      const qty = Math.floor(Number(item?.quantity));
      if (!Number.isFinite(qty) || qty <= 0) {
        return res.status(400).json({ message: "Invalid item quantity" });
      }

      if (
        typeof product.countInStock === "number" &&
        product.countInStock < qty
      ) {
        return res.status(400).json({
          message: `Insufficient stock for ${product.name}`,
        });
      }

      const unitPrice =
        typeof product.discountPrice === "number" &&
        product.discountPrice > 0 &&
        product.discountPrice < product.price
          ? product.discountPrice
          : product.price;

      subtotal += unitPrice * qty;
      verifiedItems.push({
        productId: product._id,
        name: product.name,
        image: product.images?.[0]?.url || "",
        size: typeof item?.size === "string" ? item.size : undefined,
        color: typeof item?.color === "string" ? item.color : undefined,
        price: unitPrice,
        quantity: qty,
      });
    }

    const normalizedAddress = {
      ...shippingAddress,
      country: shippingAddress.country || "Sri Lanka",
      district: shippingAddress.district || shippingAddress.city || "",
    };

    const shipping = calculateShippingFee({
      deliveryMethod: cleanDeliveryMethod,
      country: normalizedAddress.country,
      district: normalizedAddress.district,
      address: normalizedAddress.address,
    });

    // Server-verified approved discount lookup (never trust client discountAmount)
    let appliedInquiryId = null;
    let appliedDiscount = 0;

    const inquiryQuery = {
      status: "approved",
      userId: req.user._id,
    };

    if (discountInquiryId && mongoose.Types.ObjectId.isValid(discountInquiryId)) {
      inquiryQuery._id = discountInquiryId;
    } else if (contextKey) {
      inquiryQuery.contextKey = String(contextKey).trim();
    }

    const approvedInquiry = await DiscountInquiry.findOne(inquiryQuery).sort({
      updatedAt: -1,
    });

    if (approvedInquiry) {
      appliedInquiryId = approvedInquiry._id;
      const rawDiscount = Number(approvedInquiry.discountAmount || 0);
      if (Number.isFinite(rawDiscount) && rawDiscount > 0) {
        appliedDiscount = Math.min(rawDiscount, subtotal + shipping.shippingFee);
      }
    }

    const computedTotal = Math.max(
      0,
      subtotal + shipping.shippingFee - appliedDiscount
    );

    if (!Number.isFinite(computedTotal) || computedTotal <= 0) {
      return res.status(400).json({ message: "Invalid computed order total" });
    }

    const newCheckout = await Checkout.create({
      user: req.user._id,
      checkoutItems: verifiedItems,
      shippingAddress: normalizedAddress,
      deliveryMethod: cleanDeliveryMethod,
      shippingFee: shipping.shippingFee,
      deliveryZone: shipping.zone,
      whatsappNumber: cleanWhatsapp,
      discountInquiryId: appliedInquiryId,
      discountAmount: appliedDiscount,
      paymentMethod: normalizePaymentMethod(paymentMethod),
      totalPrice: computedTotal,
      paymentStatus: "pending",
      isPaid: false,
      isFinalized: false,
    });

    return res.status(201).json(newCheckout);
  } catch (error) {
    if (error?.statusCode === 400 || error?.name === "ValidationError") {
      return res.status(400).json({ message: error.message });
    }
    console.error("Error Creating checkout session:", error);
    return res.status(500).json({ message: error.message || "Server Error" });
  }
});

// @route PUT /api/checkout/:id/pay
// @desc Admin/manual mark-as-paid only; PayHere must confirm via /notify webhook
// @access Private/Admin
router.put("/:id/pay", protect, admin, async (req, res) => {
  const { paymentStatus, paymentDetails } = req.body || {};

  if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
    return res.status(400).json({ message: "Invalid checkout ID" });
  }

  try {
    const checkout = await Checkout.findById(req.params.id);

    if (!checkout) {
      return res.status(404).json({ message: "Checkout not found" });
    }

    if (String(checkout.paymentMethod).toLowerCase() === "payhere") {
      return res.status(400).json({
        message: "PayHere checkouts must be marked paid via verified webhook",
      });
    }

    if (paymentStatus === "paid") {
      checkout.isPaid = true;
      checkout.paymentStatus = "paid";
      if (paymentDetails && typeof paymentDetails === "object") {
        checkout.paymentDetails = paymentDetails;
      }
      checkout.paidAt = checkout.paidAt || new Date();
      await checkout.save();

      return res.status(200).json(checkout);
    }

    return res.status(400).json({ message: "Invalid Payment Status" });
  } catch (error) {
    console.error("Error marking checkout as paid:", error.message);
    return res.status(500).json({ message: "Server Error" });
  }
});

// @route POST /api/checkout/:id/finalize
// @desc Finalize checkout, atomically deduct stock, and convert to an order
// @access Private
router.post("/:id/finalize", protect, async (req, res) => {
  if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
    return res.status(400).json({ message: "Invalid checkout ID" });
  }

  try {
    const checkout = await Checkout.findById(req.params.id);
    if (!checkout) {
      return res.status(404).json({ message: "Checkout not found" });
    }

    const isOwner =
      checkout.user && checkout.user.toString() === req.user._id.toString();
    const isAdmin = req.user.role === "admin";
    if (!isOwner && !isAdmin) {
      return res.status(403).json({ message: "Not authorized" });
    }

    const { order, created } = await finalizePaidCheckout(checkout._id);
    return res.status(created ? 201 : 200).json(order);
  } catch (error) {
    if (error?.message === "CHECKOUT_NOT_PAID") {
      return res.status(400).json({ message: "Checkout is not paid" });
    }
    if (error?.message === "OUT_OF_STOCK") {
      return res
        .status(409)
        .json({ message: "One or more items went out of stock" });
    }
    if (error?.message === "ALREADY_FINALIZING") {
      return res
        .status(409)
        .json({ message: "Checkout is already being finalized" });
    }
    if (error?.status) {
      return res.status(error.status).json({ message: error.message });
    }
    console.error("Error finalizing checkout:", error.message);
    return res.status(500).json({ message: "Server Error" });
  }
});

module.exports = router;
module.exports.finalizePaidCheckout = finalizePaidCheckout;
