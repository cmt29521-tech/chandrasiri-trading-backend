const express = require("express");
const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");
const DiscountInquiry = require("../models/DiscountInquiry");
const User = require("../models/User"); // check your model filename/casing on Linux

const router = express.Router();

// Real admin guard: accepts Bearer JWT (admin role) OR x-admin-key
const requireAdmin = async (req, res, next) => {
  try {
    // 1. Optional API key check
    const adminKey = process.env.ADMIN_API_KEY;
    if (adminKey && req.headers["x-admin-key"] === adminKey) {
      return next();
    }

    // 2. Bearer JWT check
    const authHeader = req.headers.authorization || "";
    if (!authHeader.startsWith("Bearer ")) {
      return res.status(401).json({ message: "Unauthorized: missing token" });
    }

    const token = authHeader.slice(7).trim();
    const secret = process.env.JWT_SECRET;
    if (!secret) {
      return res.status(500).json({ message: "JWT_SECRET not configured" });
    }

    const decoded = jwt.verify(token, secret);
    const userId = decoded.id || decoded._id || decoded.user?.id || decoded.user?._id;

    let user = req.user;
    if (!user && userId) {
      user = await User.findById(userId).select("-password").lean();
    }

    // Support both role === "admin" and boolean isAdmin (adjust to your User schema)
    const isAdmin =
      user?.role === "admin" ||
      user?.isAdmin === true ||
      decoded?.role === "admin" ||
      decoded?.isAdmin === true;

    if (!user || !isAdmin) {
      return res.status(403).json({ message: "Forbidden: admin access required" });
    }

    req.user = user;
    return next();
  } catch (err) {
    return res.status(401).json({ message: "Unauthorized: invalid or expired token" });
  }
};
