const mongoose = require("mongoose");

const checkoutItemSchema = new mongoose.Schema(
  {
    productId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Product",
      required: true,
    },
    name: {
      type: String,
      required: true,
      trim: true,
    },
    image: {
      type: String,
      default: "",
    },
    size: {
      type: String,
    },
    color: {
      type: String,
    },
    price: {
      type: Number,
      required: true,
      min: 0,
    },
    quantity: {
      type: Number,
      required: true,
      min: 1,
    },
  },
  { _id: false }
);

const shippingAddressSchema = new mongoose.Schema(
  {
    firstName: { type: String, required: true, trim: true },
    lastName: { type: String, required: true, trim: true },
    address: { type: String, required: true, trim: true },
    district: { type: String, required: true, trim: true, lowercase: true },
    city: { type: String, default: "", trim: true },
    postalCode: { type: String, default: "", trim: true },
    country: { type: String, default: "Sri Lanka", trim: true },
    phone: { type: String, required: true, trim: true },
  },
  { _id: false }
);

const busDispatchSchema = new mongoose.Schema(
  {
    route: { type: String, default: "" },
    busNumber: { type: String, default: "" },
    conductorPhone: { type: String, default: "" },
    notes: { type: String, default: "" },
  },
  { _id: false }
);

const checkoutSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    checkoutItems: {
      type: [checkoutItemSchema],
      required: true,
      validate: [
        (arr) => Array.isArray(arr) && arr.length > 0,
        "At least one checkout item is required",
      ],
    },
    shippingAddress: {
      type: shippingAddressSchema,
      required: true,
    },
    deliveryMethod: {
      type: String,
      enum: ["courier", "bus"],
      default: "courier",
    },
    shippingFee: {
      type: Number,
      required: true,
      default: 0,
      min: 0,
    },
    deliveryZone: {
      type: Number,
      default: 1,
      min: 1,
      max: 4,
    },
    whatsappNumber: {
      type: String,
      default: "",
      trim: true,
    },
    busDispatch: {
      type: busDispatchSchema,
      default: () => ({}),
    },
    discountInquiryId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "DiscountInquiry",
      default: null,
      index: true,
    },
    discountAmount: {
      type: Number,
      default: 0,
      min: 0,
    },
    paymentMethod: {
      type: String,
      required: true,
      default: "PayHere",
      trim: true,
    },
    totalPrice: {
      type: Number,
      required: true,
      min: 0,
    },
    paymentStatus: {
      type: String,
      default: "pending",
    },
    isPaid: {
      type: Boolean,
      default: false,
    },
    paidAt: {
      type: Date,
    },
    paymentDetails: {
      type: mongoose.Schema.Types.Mixed,
      default: {},
    },
    isFinalized: {
      type: Boolean,
      default: false,
    },
    finalizedAt: {
      type: Date,
    },
  },
  { timestamps: true }
);

// Prevent OverwriteModelError across hot reloads while always exporting the Model
const Checkout =
  mongoose.models.Checkout || mongoose.model("Checkout", checkoutSchema);

module.exports = Checkout;
