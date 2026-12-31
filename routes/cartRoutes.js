const express = require("express");
const mongoose = require("mongoose");
const Cart = require("../models/Cart");
const Product = require("../models/Product");
const { protect } = require("../middleware/authMiddleware");

const router = express.Router();

const MAX_QTY_PER_ITEM = 50;

const getUnitPrice = (product) => {
  if (
    typeof product.discountPrice === "number" &&
    product.discountPrice > 0 &&
    product.discountPrice < product.price
  ) {
    return product.discountPrice;
  }
  return product.price;
};

const normalizeQty = (value) => {
  const num = Number(value);
  if (!Number.isFinite(num)) return null;
  return Math.floor(num);
};

const cleanGuestId = (value) => {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 100) return null;
  return trimmed;
};

const cleanUserId = (value) => {
  if (!value || !mongoose.Types.ObjectId.isValid(value)) return null;
  return String(value);
};

const getCart = async (userId, guestId) => {
  const validUserId = cleanUserId(userId);
  const validGuestId = cleanGuestId(guestId);

  if (validUserId) {
    return Cart.findOne({ user: validUserId });
  }
  if (validGuestId) {
    return Cart.findOne({ guestId: validGuestId });
  }
  return null;
};

const recalculateTotal = (cart) => {
  cart.totalPrice = cart.products.reduce(
    (acc, item) => acc + Number(item.price || 0) * Number(item.quantity || 0),
    0
  );
};

// @route POST /api/cart
// @desc Add a product to the cart for a guest or logged-in user
// @access Public
router.post("/", async (req, res) => {
  const { productId, quantity, size, color, guestId, userId } = req.body || {};

  if (!mongoose.Types.ObjectId.isValid(productId)) {
    return res.status(400).json({ message: "Invalid product ID" });
  }

  const qty = normalizeQty(quantity);
  if (qty === null || qty <= 0 || qty > MAX_QTY_PER_ITEM) {
    return res.status(400).json({
      message: `Quantity must be between 1 and ${MAX_QTY_PER_ITEM}`,
    });
  }

  const validUserId = cleanUserId(userId);
  const validGuestId = cleanGuestId(guestId);

  try {
    const product = await Product.findById(productId);
    if (!product) {
      return res.status(404).json({ message: "Product not found" });
    }

    const stock = Number(product.countInStock ?? 0);
    if (stock <= 0) {
      return res.status(409).json({ message: "Product is out of stock" });
    }

    const unitPrice = getUnitPrice(product);
    const imageUrl = product.images?.[0]?.url || "";
    const cleanSize = typeof size === "string" ? size.trim().slice(0, 40) : "";
    const cleanColor =
      typeof color === "string" ? color.trim().slice(0, 40) : "";

    let cart = await getCart(validUserId, validGuestId);

    if (cart) {
      const productIndex = cart.products.findIndex(
        (p) =>
          p.productId.toString() === String(productId) &&
          (p.size || "") === cleanSize &&
          (p.color || "") === cleanColor
      );

      if (productIndex > -1) {
        const nextQty = cart.products[productIndex].quantity + qty;
        if (nextQty > stock) {
          return res.status(409).json({
            message: `Only ${stock} left in stock`,
          });
        }
        cart.products[productIndex].quantity = Math.min(
          MAX_QTY_PER_ITEM,
          nextQty
        );
        cart.products[productIndex].price = unitPrice;
        cart.products[productIndex].name = product.name;
        if (imageUrl) cart.products[productIndex].image = imageUrl;
      } else {
        if (qty > stock) {
          return res.status(409).json({
            message: `Only ${stock} left in stock`,
          });
        }
        cart.products.push({
          productId: product._id,
          name: product.name,
          image: imageUrl,
          price: unitPrice,
          size: cleanSize,
          color: cleanColor,
          quantity: qty,
        });
      }

      recalculateTotal(cart);
      await cart.save();
      return res.status(200).json(cart);
    }

    if (qty > stock) {
      return res.status(409).json({
        message: `Only ${stock} left in stock`,
      });
    }

    const newCart = await Cart.create({
      user: validUserId || undefined,
      guestId: validUserId
        ? undefined
        : validGuestId || `guest_${Date.now()}`,
      products: [
        {
          productId: product._id,
          name: product.name,
          image: imageUrl,
          price: unitPrice,
          size: cleanSize,
          color: cleanColor,
          quantity: qty,
        },
      ],
      totalPrice: unitPrice * qty,
    });

    return res.status(201).json(newCart);
  } catch (error) {
    console.error("Cart add error:", error.message);
    return res.status(500).json({ message: "Server Error" });
  }
});

// @route PUT /api/cart
// @desc Update product quantity in the cart for a guest or logged-in user
// @access Public
router.put("/", async (req, res) => {
  const { productId, quantity, size, color, guestId, userId } = req.body || {};

  if (!mongoose.Types.ObjectId.isValid(productId)) {
    return res.status(400).json({ message: "Invalid product ID" });
  }

  const qty = normalizeQty(quantity);
  if (qty === null || qty < 0 || qty > MAX_QTY_PER_ITEM) {
    return res.status(400).json({
      message: `Quantity must be between 0 and ${MAX_QTY_PER_ITEM}`,
    });
  }

  const cleanSize = typeof size === "string" ? size.trim().slice(0, 40) : "";
  const cleanColor = typeof color === "string" ? color.trim().slice(0, 40) : "";

  try {
    const cart = await getCart(userId, guestId);
    if (!cart) {
      return res.status(404).json({ message: "Cart not found" });
    }

    const productIndex = cart.products.findIndex(
      (p) =>
        p.productId.toString() === String(productId) &&
        (p.size || "") === cleanSize &&
        (p.color || "") === cleanColor
    );

    if (productIndex === -1) {
      return res.status(404).json({ message: "Product not found in cart" });
    }

    if (qty === 0) {
      cart.products.splice(productIndex, 1);
    } else {
      const product = await Product.findById(productId);
      if (!product) {
        return res.status(404).json({ message: "Product not found" });
      }
      const stock = Number(product.countInStock ?? 0);
      if (qty > stock) {
        return res.status(409).json({
          message:
            stock <= 0
              ? "Product is out of stock"
              : `Only ${stock} left in stock`,
        });
      }
      cart.products[productIndex].quantity = qty;
      cart.products[productIndex].price = getUnitPrice(product);
    }

    recalculateTotal(cart);
    await cart.save();
    return res.status(200).json(cart);
  } catch (error) {
    console.error("Cart update error:", error.message);
    return res.status(500).json({ message: "Server Error" });
  }
});

// @route DELETE /api/cart
// @desc Remove a product from the cart
// @access Public
router.delete("/", async (req, res) => {
  const { productId, size, color, guestId, userId } = req.body || {};

  if (!mongoose.Types.ObjectId.isValid(productId)) {
    return res.status(400).json({ message: "Invalid product ID" });
  }

  const cleanSize = typeof size === "string" ? size.trim().slice(0, 40) : "";
  const cleanColor = typeof color === "string" ? color.trim().slice(0, 40) : "";

  try {
    const cart = await getCart(userId, guestId);
    if (!cart) {
      return res.status(404).json({ message: "Cart not found" });
    }

    const productIndex = cart.products.findIndex(
      (p) =>
        p.productId.toString() === String(productId) &&
        (p.size || "") === cleanSize &&
        (p.color || "") === cleanColor
    );

    if (productIndex === -1) {
      return res.status(404).json({ message: "Product not found in cart" });
    }

    cart.products.splice(productIndex, 1);
    recalculateTotal(cart);
    await cart.save();
    return res.status(200).json(cart);
  } catch (error) {
    console.error("Cart delete error:", error.message);
    return res.status(500).json({ message: "Server Error" });
  }
});

// @route GET /api/cart
// @desc Get logged-in user's or guest user's cart
// @access Public
router.get("/", async (req, res) => {
  const { userId, guestId } = req.query || {};

  try {
    const cart = await getCart(userId, guestId);
    if (!cart) {
      return res.status(404).json({ message: "Cart not found" });
    }
    return res.json(cart);
  } catch (error) {
    console.error("Cart fetch error:", error.message);
    return res.status(500).json({ message: "Server error" });
  }
});

// @route POST /api/cart/merge
// @desc Merge guest cart into user cart on login
// @access Private
router.post("/merge", protect, async (req, res) => {
  const validGuestId = cleanGuestId(req.body?.guestId);
  if (!validGuestId) {
    return res.status(400).json({ message: "Valid guestId is required" });
  }

  try {
    const guestCart = await Cart.findOne({ guestId: validGuestId });
    const userCart = await Cart.findOne({ user: req.user._id });

    if (!guestCart) {
      if (userCart) {
        return res.status(200).json(userCart);
      }
      return res.status(404).json({ message: "Guest cart not found" });
    }

    if (!guestCart.products || guestCart.products.length === 0) {
      return res.status(400).json({ message: "Guest cart is empty" });
    }

    // Refresh prices and clamp quantities against live stock during merge
    const productIds = [
      ...new Set(guestCart.products.map((item) => String(item.productId))),
    ];
    const dbProducts = await Product.find({ _id: { $in: productIds } });
    const productMap = new Map(dbProducts.map((p) => [String(p._id), p]));

    if (userCart) {
      for (const guestItem of guestCart.products) {
        const pid = String(guestItem.productId);
        const dbProduct = productMap.get(pid);
        if (!dbProduct) continue;

        const stock = Math.max(0, Number(dbProduct.countInStock ?? 0));
        if (stock <= 0) continue;

        const unitPrice = getUnitPrice(dbProduct);
        const productIndex = userCart.products.findIndex(
          (item) =>
            item.productId.toString() === pid &&
            (item.size || "") === (guestItem.size || "") &&
            (item.color || "") === (guestItem.color || "")
        );

        if (productIndex > -1) {
          userCart.products[productIndex].quantity = Math.min(
            stock,
            MAX_QTY_PER_ITEM,
            userCart.products[productIndex].quantity +
              Number(guestItem.quantity || 1)
          );
          userCart.products[productIndex].price = unitPrice;
        } else {
          userCart.products.push({
            productId: dbProduct._id,
            name: dbProduct.name,
            image: dbProduct.images?.[0]?.url || guestItem.image || "",
            price: unitPrice,
            size: guestItem.size || "",
            color: guestItem.color || "",
            quantity: Math.min(
              stock,
              MAX_QTY_PER_ITEM,
              Math.max(1, Number(guestItem.quantity || 1))
            ),
          });
        }
      }

      recalculateTotal(userCart);
      await userCart.save();

      await Cart.findOneAndDelete({ guestId: validGuestId }).catch((err) =>
        console.error("Error deleting guest cart:", err.message)
      );

      return res.status(200).json(userCart);
    }

    guestCart.user = req.user._id;
    guestCart.guestId = undefined;
    recalculateTotal(guestCart);
    await guestCart.save();

    return res.status(200).json(guestCart);
  } catch (error) {
    console.error("Cart merge error:", error.message);
    return res.status(500).json({ message: "Server Error" });
  }
});

module.exports = router;