const mongoose = require("mongoose");

const discountInquiryItemSchema = new mongoose.Schema(
  {
    productId: { type: String, trim: true, default: "" },
    name: { type: String, required: true, trim: true },
    sku: { type: String, trim: true, default: "" },
    qty: { type: Number, required: true, min: 1, default: 1 },
    unitPrice: { type: Number, required: true, min: 0, default: 0 },
  },
  { _id: false }
);

const discountInquirySchema = new mongoose.Schema(
  {
    reference: {
      type: String,
      required: true,
      unique: true,
      index: true,
    },
    checkoutSessionId: {
      type: String,
      required: true,
      index: true,
    },
    customerName: {
      type: String,
      required: true,
      trim: true,
    },
    phone: {
      type: String,
      required: true,
      trim: true,
    },
    email: {
      type: String,
      trim: true,
      lowercase: true,
      default: "",
    },
    items: {
      type: [discountInquiryItemSchema],
      default: [],
    },
    subtotalAmount: {
      type: Number,
      required: true,
      min: 0,
      default: 0,
    },
    discountAmount: {
      type: Number,
      min: 0,
      default: 0,
    },
    finalTotal: {
      type: Number,
      required: true,
      min: 0,
      default: 0,
    },
    adminNote: {
      type: String,
      trim: true,
      default: "",
    },
    status: {
      type: String,
      enum: ["pending", "approved", "declined"],
      default: "pending",
      index: true,
    },
    approvedAt: {
      type: Date,
      default: null,
    },
    whatsappSentAt: {
      type: Date,
      default: null,
    },
  },
  { timestamps: true }
);

discountInquirySchema.index({ createdAt: -1 });

module.exports = mongoose.model("DiscountInquiry", discountInquirySchema);
