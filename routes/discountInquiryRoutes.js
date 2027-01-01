const express = require("express");
const mongoose = require("mongoose");
const DiscountInquiry = require("../models/DiscountInquiry");
const { protect, admin } = require("../middleware/authMiddleware");

const router = express.Router();

function normalizePhoneForWa(phone = "") {
  const digits = String(phone).replace(/\D/g, "");
  if (digits.startsWith("0") && digits.length === 10) {
    return `94${digits.slice(1)}`;
  }
  return digits;
}

function buildWaLink(doc) {
  const waPhone = normalizePhoneForWa(doc.phone);
  if (!waPhone) return null;

  const text =
    `Hi ${doc.customerName}, your discount request (${doc.reference}) has been approved! ` +
    `Discount: LKR ${Number(doc.discountAmount || 0).toLocaleString()} | ` +
    `New Total: LKR ${Number(doc.finalTotal || 0).toLocaleString()}.`;

  return `https://wa.me/${waPhone}?text=${encodeURIComponent(text)}`;
}

// POST /api/discount-inquiries — Buyer submits discount request from checkout
router.post("/", async (req, res) => {
  try {
    const { checkoutSessionId, customerName, phone, email, items = [] } = req.body || {};

    if (!checkoutSessionId || !customerName || !phone) {
      return res.status(400).json({
        message: "checkoutSessionId, customerName, and phone are required.",
      });
    }

    const safeItems = Array.isArray(items)
      ? items.map((item) => ({
          productId: item.productId ? String(item.productId).trim() : "",
          name: String(item.name || "Item").trim(),
          sku: String(item.sku || "").trim(),
          qty: Math.max(1, Number(item.qty) || 1),
          unitPrice: Math.max(0, Number(item.unitPrice) || 0),
        }))
      : [];

    const subtotalAmount = safeItems.reduce((sum, i) => sum + i.qty * i.unitPrice, 0);
    const reference = `DSC-${Date.now().toString().slice(-6)}`;

    const inquiry = await DiscountInquiry.create({
      reference,
      checkoutSessionId: String(checkoutSessionId).trim(),
      customerName: String(customerName).trim(),
      phone: String(phone).trim(),
      email: String(email || "").trim().toLowerCase(),
      items: safeItems,
      subtotalAmount,
      discountAmount: 0,
      finalTotal: subtotalAmount,
      status: "pending",
    });

    return res.status(201).json(inquiry);
  } catch (err) {
    console.error("Create discount inquiry error:", err);
    return res.status(500).json({ message: "Server Error" });
  }
});

// GET /api/discount-inquiries/session/:sessionId — Account / checkout lookup by session
router.get("/session/:sessionId", async (req, res) => {
  try {
    const sessionId = String(req.params.sessionId || "").trim();
    if (!sessionId) {
      return res.status(400).json({ message: "Session ID required" });
    }

    const latest = await DiscountInquiry.findOne({ checkoutSessionId: sessionId })
      .sort({ createdAt: -1 })
      .lean();

    if (!latest) {
      return res.status(404).json({ message: "No discount inquiry found for this session" });
    }

    return res.json(latest);
  } catch (err) {
    console.error("Lookup discount inquiry by session error:", err);
    return res.status(500).json({ message: "Server Error" });
  }
});

// GET /api/discount-inquiries/:id?session=... — Checkout 5s polling endpoint
router.get("/:id", async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(404).json({ message: "Discount inquiry not found" });
    }

    const inquiry = await DiscountInquiry.findById(req.params.id).lean();
    if (!inquiry) {
      return res.status(404).json({ message: "Discount inquiry not found" });
    }

    if (req.query.session && inquiry.checkoutSessionId !== String(req.query.session).trim()) {
      return res.status(403).json({ message: "Forbidden" });
    }

    return res.json({
      ...inquiry,
      waLink: inquiry.status === "approved" ? buildWaLink(inquiry) : null,
    });
  } catch (err) {
    console.error("Poll discount inquiry error:", err);
    return res.status(500).json({ message: "Server Error" });
  }
});

// GET /api/discount-inquiries — Admin "Discount Inquiries" list
router.get("/", protect, admin, async (req, res) => {
  try {
    const statusFilter = req.query.status;
    const query =
      statusFilter && ["pending", "approved", "declined"].includes(statusFilter)
        ? { status: statusFilter }
        : {};

    const list = await DiscountInquiry.find(query).sort({ createdAt: -1 }).lean();
    return res.json(
      list.map((doc) => ({
        ...doc,
        waLink: buildWaLink(doc),
      }))
    );
  } catch (err) {
    console.error("List discount inquiries error:", err);
    return res.status(500).json({ message: "Server Error" });
  }
});

// PATCH /api/discount-inquiries/:id/approve — Admin enters flat discount OR target total
router.patch("/:id/approve", protect, admin, async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(404).json({ message: "Discount inquiry not found" });
    }

    const inquiry = await DiscountInquiry.findById(req.params.id);
    if (!inquiry) {
      return res.status(404).json({ message: "Discount inquiry not found" });
    }

    const { discountAmount, finalTotalPrice, adminNote } = req.body || {};
    let computedDiscount = inquiry.discountAmount;

    if (finalTotalPrice !== undefined && finalTotalPrice !== null && finalTotalPrice !== "") {
      const targetTotal = Math.max(0, Number(finalTotalPrice) || 0);
      computedDiscount = Math.max(0, inquiry.subtotalAmount - targetTotal);
    } else if (discountAmount !== undefined && discountAmount !== null && discountAmount !== "") {
      computedDiscount = Math.max(0, Number(discountAmount) || 0);
    }

    computedDiscount = Math.min(inquiry.subtotalAmount, computedDiscount);

    inquiry.discountAmount = computedDiscount;
    inquiry.finalTotal = Math.max(0, inquiry.subtotalAmount - computedDiscount);
    if (typeof adminNote === "string") {
      inquiry.adminNote = adminNote.trim();
    }
    inquiry.status = "approved";
    inquiry.approvedAt = new Date();

    await inquiry.save();

    const waLink = buildWaLink(inquiry);
    return res.json({ inquiry, waLink });
  } catch (err) {
    console.error("Approve discount inquiry error:", err);
    return res.status(500).json({ message: "Server Error" });
  }
});

// PATCH /api/discount-inquiries/:id/decline — Admin declines inquiry
router.patch("/:id/decline", protect, admin, async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(404).json({ message: "Discount inquiry not found" });
    }

    const inquiry = await DiscountInquiry.findById(req.params.id);
    if (!inquiry) {
      return res.status(404).json({ message: "Discount inquiry not found" });
    }

    if (typeof req.body?.adminNote === "string") {
      inquiry.adminNote = req.body.adminNote.trim();
    }
    inquiry.status = "declined";
    await inquiry.save();

    return res.json({ inquiry });
  } catch (err) {
    console.error("Decline discount inquiry error:", err);
    return res.status(500).json({ message: "Server Error" });
  }
});

// PATCH /api/discount-inquiries/:id/whatsapp-sent — Mark WhatsApp handoff timestamp
router.patch("/:id/whatsapp-sent", protect, admin, async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(404).json({ message: "Discount inquiry not found" });
    }

    const inquiry = await DiscountInquiry.findByIdAndUpdate(
      req.params.id,
      { whatsappSentAt: new Date() },
      { new: true }
    );
    if (!inquiry) {
      return res.status(404).json({ message: "Discount inquiry not found" });
    }
    return res.json({ inquiry });
  } catch (err) {
    console.error("WhatsApp timestamp error:", err);
    return res.status(500).json({ message: "Server Error" });
  }
});

module.exports = router;
