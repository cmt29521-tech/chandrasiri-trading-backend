const express = require("express");
const Product = require("../models/Product");
const { protect, admin } = require("../middleware/authMiddleware");

const router = express.Router();

const normalizeImages = (images, fallbackAlt = "") => {
  if (!Array.isArray(images)) return [];
  return images
    .map((item) => {
      if (typeof item === "string") {
        const url = item.trim();
        return url ? { url, altText: fallbackAlt } : null;
      }
      if (item && typeof item === "object") {
        const url = typeof item.url === "string" ? item.url.trim() : "";
        if (!url) return null;
        const altText =
          typeof item.altText === "string" && item.altText.trim()
            ? item.altText.trim()
            : fallbackAlt;
        return { url, altText };
      }
      return null;
    })
    .filter(Boolean);
};

// @route GET /api/admin/products
// @desc Get all products (Admin only)
// @access Private/Admin
router.get("/", protect, admin, async (req, res) => {
  try {
    const products = await Product.find({});
    res.json(products);
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: "Server Error" });
  }
});

// @route POST /api/admin/products
// @desc Create a new product (Admin only)
// @access Private/Admin
router.post("/", protect, admin, async (req, res) => {
  try {
    const {
      name,
      description,
      price,
      countInStock,
      sku,
      category,
      brand,
      sizes,
      colors,
      collections,
      material,
      gender,
      images,
      isFeatured,
      isPublished,
      tags,
      dimensions,
      weight,
    } = req.body;

    if (!name || price === undefined || price === "") {
      return res
        .status(400)
        .json({ message: "Product name and price are required" });
    }

    const trimmedName = String(name).trim();
    const trimmedSku = sku !== undefined ? String(sku).trim() : "";

    const product = new Product({
      user: req.user._id,
      name: trimmedName,
      description: description || "",
      price: Number(price),
      countInStock: countInStock !== undefined ? Number(countInStock) : 0,
      sku: trimmedSku || undefined,
      category: category || "General",
      brand: brand || "",
      sizes: Array.isArray(sizes) ? sizes : [],
      colors: Array.isArray(colors) ? colors : [],
      collections: collections || "",
      material: material || "",
      gender: gender || "",
      images: normalizeImages(images, trimmedName),
      isFeatured: Boolean(isFeatured),
      isPublished: isPublished !== undefined ? Boolean(isPublished) : true,
      tags: Array.isArray(tags) ? tags : [],
      dimensions: dimensions || undefined,
      weight: weight !== undefined ? Number(weight) : undefined,
    });

    const createdProduct = await product.save();
    return res.status(201).json(createdProduct);
  } catch (error) {
    console.error(error);
    if (error.code === 11000) {
      return res
        .status(400)
        .json({ message: "A product with that SKU already exists" });
    }
    if (error.name === "ValidationError") {
      return res.status(400).json({ message: error.message });
    }
    return res.status(500).json({ message: "Server Error" });
  }
});

module.exports = router;
