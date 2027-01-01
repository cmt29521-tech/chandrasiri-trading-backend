const express = require("express");
const mongoose = require("mongoose");
const jwt = require("jsonwebtoken");
const DiscountInquiry = require("../models/DiscountInquiry");
const { protect, admin } = require("../middleware/authMiddleware");

const router = express.Router();

function normalizePhoneDigits(phone = "") {
  const digits = String(phone).replace(/\D/g, "");
  if (digits.startsWith("0") && digits.length === 10) {
    return `94${digits.slice(1)}`;
  }
  return digits;
}

function buildContextKey(items = [], explicitKey = "") {
  if (explicitKey && String(explicitKey).trim()) {
    return String(explicitKey).trim();
  }
  if (!Array.isArray(items) || items.length === 0) return "";
  return items
    .map(
      (i) =>
        `${String(i.productId || i.sku || i.name || "").trim()}:${Math.max(
          1,
          Number(i.qty) || 1
        )}`
    )
    .sort()
    .join("|");
}

function buildWaLink(doc) {
  const waPhone = normalizePhoneDigits(doc.phone);
  if (!waPhone) return null;

  const text =
    `Hi ${doc.customerName}, your discount request (${doc.reference}) has been approved! ` +
    `Discount: LKR ${Number(doc.discountAmount || 0).toLocaleString()} | ` +
    `New Total: LKR ${Number(doc.finalTotal || 0).toLocaleString()}.`;

  return `https://wa.me/${waPhone}?text=${encodeURIComponent(text)}`;
}

function resolveOptionalUserIdFromHeader(req) {
  const authHeader = req.headers.authorization || "";
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  if (!match || !process.env.JWT_SECRET) return null;

  try {
    const decoded = jwt.verify(match[1].trim(), process.env.JWT_SECRET);
    const id = decoded?.user?.id || decoded?.id || decoded?._id;
    return id && mongoose.Types.ObjectId.isValid(id) ? String(id) : null;
  } catch {
    return null;
  }
}

// POST /api/discount-inquiries — Buyer submits discount request from checkout
router.post("/", async (req, res) => {
  try {
    const {
      checkoutSessionId,
      customerName,
      phone,
      email,
      items = [],
      contextKey: rawContextKey,
    } = req.body || {};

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

    const contextKey = buildContextKey(safeItems, rawContextKey);
    const normalizedEmail = String(email || "").trim().toLowerCase();
    const phoneNormalized = normalizePhoneDigits(phone);

    const tokenUserId = resolveOptionalUserIdFromHeader(req);
    const bodyUserId =
      !req.headers.authorization &&
      req.body?.userId &&
      mongoose.Types.ObjectId.isValid(req.body.userId)
        ? String(req.body.userId)
        : null;
    const validUserId = tokenUserId || bodyUserId;
    const cleanSessionId = String(checkoutSessionId).trim();

    if (contextKey) {
      const ownerConditions = [{ checkoutSessionId: cleanSessionId }];
      if (validUserId) {
        ownerConditions.push({ userId: validUserId });
      }

      const existingForOrder = await DiscountInquiry.findOne({
        contextKey,
        $or: ownerConditions,
      })
        .sort({ createdAt: -1 })
        .lean();

      if (existingForOrder) {
        const isDeclined = existingForOrder.status === "declined";
        return res.status(409).json({
          code: isDeclined ? "DISCOUNT_BLOCKED" : "DISCOUNT_LIMIT_REACHED",
          message: isDeclined
            ? "Your discount appeal for this order was declined and is blocked. You cannot submit another appeal for this order."
            : "Only one discount appeal is allowed per order. An appeal already exists for this order.",
          inquiry: existingForOrder,
        });
      }
    }

    const subtotalAmount = safeItems.reduce(
      (sum, i) => sum + i.qty * i.unitPrice,
      0
    );
    const reference = `DSC-${Date.now().toString().slice(-6)}`;

    const inquiry = await DiscountInquiry.create({
      reference,
      checkoutSessionId: cleanSessionId,
      userId: validUserId,
      contextKey,
      customerName: String(customerName).trim(),
      phone: String(phone).trim(),
      phoneNormalized,
      email: normalizedEmail,
      items: safeItems,
      subtotalAmount,
      discountAmount: 0,
      finalTotal: subtotalAmount,
      status: "pending",
      isClosed: false,
    });

    return res.status(201).json(inquiry);
  } catch (err) {
    console.error("Create discount inquiry error:", err);
    return res.status(500).json({ message: "Server Error" });
  }
});

// GET /api/discount-inquiries/my — Strict per-user active lookup + guest merge
router.get("/my", protect, async (req, res) => {
  try {
    const contextKey = String(req.query.contextKey || "").trim();
    const sessionId = String(req.query.sessionId || "").trim();
    const userId = req.user._id;
    const userEmail = String(req.user.email || "").trim().toLowerCase();
    const userPhoneNorm = normalizePhoneDigits(req.user.phone || "");

    const mergeOr = [];
    if (sessionId) mergeOr.push({ checkoutSessionId: sessionId });
    if (userEmail) mergeOr.push({ email: userEmail });
    if (userPhoneNorm) mergeOr.push({ phoneNormalized: userPhoneNorm });

    if (mergeOr.length > 0) {
      await DiscountInquiry.updateMany(
        {
          $and: [
            { $or: [{ userId: null }, { userId: { $exists: false } }] },
            { $or: mergeOr },
          ],
        },
        { $set: { userId } }
      ).catch(() => {});
    }

    const baseQuery = {
      userId,
      status: { $in: ["pending", "approved", "redeemed", "declined"] },
    };

    let list = await DiscountInquiry.find({
      ...baseQuery,
      ...(contextKey ? { contextKey } : {}),
    })
      .sort({ createdAt: -1 })
      .lean();

    if (list.length === 0 && contextKey) {
      list = await DiscountInquiry.find(baseQuery)
        .sort({ createdAt: -1 })
        .limit(5)
        .lean();
    }

    return res.json(
      list.map((doc) => ({
        ...doc,
        waLink: doc.status === "approved" ? buildWaLink(doc) : null,
      }))
    );
  } catch (err) {
    console.error("Lookup my discount inquiries error:", err);
    return res.status(500).json({ message: "Server Error" });
  }
});

// GET /api/discount-inquiries/session/:sessionId — Guest session lookup
router.get("/session/:sessionId", async (req, res) => {
  try {
    const sessionId = String(req.params.sessionId || "").trim();
    const contextKey = String(req.query.contextKey || "").trim();

    if (!sessionId) {
      return res.status(400).json({ message: "Session ID is required" });
    }

    const query = {
      checkoutSessionId: sessionId,
      status: { $in: ["pending", "approved", "redeemed", "declined"] },
      ...(contextKey ? { contextKey } : {}),
    };

    const latest = await DiscountInquiry.findOne(query)
      .sort({ createdAt: -1 })
      .lean();
    if (!latest) {
      return res
        .status(404)
        .json({ message: "No discount inquiry found for this session" });
    }

    return res.json({
      ...latest,
      waLink: latest.status === "approved" ? buildWaLink(latest) : null,
    });
  } catch (err) {
    console.error("Lookup discount inquiry by session error:", err);
    return res.status(500).json({ message: "Server Error" });
  }
});

// GET /api/discount-inquiries/:id?session=... — Checkout polling endpoint
router.get("/:id", async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(404).json({ message: "Discount inquiry not found" });
    }

    const inquiry = await DiscountInquiry.findById(req.params.id).lean();
    if (!inquiry) {
      return res.status(404).json({ message: "Discount inquiry not found" });
    }

    const tokenUserId = resolveOptionalUserIdFromHeader(req);
    const sessionMatch =
      req.query.session &&
      inquiry.checkoutSessionId === String(req.query.session).trim();

    if (inquiry.userId) {
      const ownerMatch = tokenUserId && String(inquiry.userId) === tokenUserId;
      if (!ownerMatch && !sessionMatch) {
        return res.status(403).json({ message: "Forbidden" });
      }
    } else if (req.query.session && !sessionMatch) {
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

// GET /api/discount-inquiries — Admin list
router.get("/", protect, admin, async (req, res) => {
  try {
    const statusFilter = req.query.status;
    const query =
      statusFilter &&
      ["pending", "approved", "declined", "redeemed"].includes(statusFilter)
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

// PATCH /api/discount-inquiries/:id/approve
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

    if (
      finalTotalPrice !== undefined &&
      finalTotalPrice !== null &&
      finalTotalPrice !== ""
    ) {
      const targetTotal = Math.max(0, Number(finalTotalPrice) || 0);
      computedDiscount = Math.max(0, inquiry.subtotalAmount - targetTotal);
    } else if (
      discountAmount !== undefined &&
      discountAmount !== null &&
      discountAmount !== ""
    ) {
      computedDiscount = Math.max(0, Number(discountAmount) || 0);
    }

    computedDiscount = Math.min(inquiry.subtotalAmount, computedDiscount);

    inquiry.discountAmount = computedDiscount;
    inquiry.finalTotal = Math.max(0, inquiry.subtotalAmount - computedDiscount);
    if (typeof adminNote === "string") inquiry.adminNote = adminNote.trim();
    inquiry.status = "approved";
    inquiry.isClosed = true;
    inquiry.closedAt = new Date();
    inquiry.approvedAt = new Date();

    await inquiry.save();
    return res.json({ inquiry, waLink: buildWaLink(inquiry) });
  } catch (err) {
    console.error("Approve discount inquiry error:", err);
    return res.status(500).json({ message: "Server Error" });
  }
});

// PATCH /api/discount-inquiries/:id/decline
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
    inquiry.isClosed = true;
    inquiry.closedAt = new Date();
    await inquiry.save();

    return res.json({ inquiry });
  } catch (err) {
    console.error("Decline discount inquiry error:", err);
    return res.status(500).json({ message: "Server Error" });
  }
});

// PATCH /api/discount-inquiries/:id/redeem
router.patch("/:id/redeem", protect, async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(404).json({ message: "Discount inquiry not found" });
    }

    const inquiry = await DiscountInquiry.findById(req.params.id);
    if (!inquiry) {
      return res.status(404).json({ message: "Discount inquiry not found" });
    }

    const isOwner =
      inquiry.userId && String(inquiry.userId) === String(req.user._id);
    const isAdmin = req.user?.role === "admin";
    if (!isOwner && !isAdmin) {
      return res.status(403).json({ message: "Forbidden" });
    }

    inquiry.status = "redeemed";
    inquiry.isClosed = true;
    inquiry.closedAt = inquiry.closedAt || new Date();
    await inquiry.save();

    return res.json({ inquiry });
  } catch (err) {
    console.error("Redeem discount inquiry error:", err);
    return res.status(500).json({ message: "Server Error" });
  }
});

// PATCH /api/discount-inquiries/:id/whatsapp-sent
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

// DELETE /api/discount-inquiries/:id
router.delete("/:id", protect, admin, async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(404).json({ message: "Discount inquiry not found" });
    }

    const deleted = await DiscountInquiry.findByIdAndDelete(req.params.id);
    if (!deleted) {
      return res.status(404).json({ message: "Discount inquiry not found" });
    }

    return res.json({ deleted: true, id: req.params.id });
  } catch (err) {
    console.error("Delete discount inquiry error:", err);
    return res.status(500).json({ message: "Server Error" });
  }
});

module.exports = router;
