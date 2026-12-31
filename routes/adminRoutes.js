const express = require("express");
const mongoose = require("mongoose");
const User = require("../models/User");
const { protect, admin } = require("../middleware/authMiddleware");

const router = express.Router();

const ALLOWED_ROLES = new Set(["customer", "admin"]);
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const toSafeUser = (user) => ({
  _id: user._id,
  name: user.name,
  email: user.email,
  phone: user.phone || "",
  city: user.city || "",
  address: user.address || "",
  postalCode: user.postalCode || "",
  role: user.role,
  createdAt: user.createdAt,
  updatedAt: user.updatedAt,
});

// @route GET /api/admin/users
// @desc Get all users (Admin only)
// @access Private/Admin
router.get("/", protect, admin, async (_req, res) => {
  try {
    const users = await User.find({})
      .select("-password")
      .sort({ createdAt: -1 });
    return res.json(users.map(toSafeUser));
  } catch (error) {
    console.error("Admin fetch users error:", error.message);
    return res.status(500).json({ message: "Server Error" });
  }
});

// @route POST /api/admin/users
// @desc Add a new user (admin only)
// @access Private/Admin
router.post("/", protect, admin, async (req, res) => {
  const name = String(req.body?.name || "").trim().slice(0, 80);
  const email = String(req.body?.email || "").trim().toLowerCase();
  const password =
    typeof req.body?.password === "string" ? req.body.password : "";
  const hasConfirmPassword = req.body?.confirmPassword !== undefined;
  const confirmPassword =
    typeof req.body?.confirmPassword === "string"
      ? req.body.confirmPassword
      : "";
  const phone = String(req.body?.phone || "").trim().slice(0, 30);
  const city = String(req.body?.city || "").trim().slice(0, 60);
  const address = String(req.body?.address || "").trim().slice(0, 200);
  const postalCode = String(req.body?.postalCode || "").trim().slice(0, 20);
  const requestedRole =
    typeof req.body?.role === "string" ? req.body.role.trim() : "customer";

  if (!name) {
    return res.status(400).json({ message: "Name is required" });
  }
  if (!email || !password) {
    return res.status(400).json({ message: "Email and password are required" });
  }
  if (!EMAIL_REGEX.test(email)) {
    return res
      .status(400)
      .json({ message: "Please provide a valid email address" });
  }
  if (password.length < 8) {
    return res
      .status(400)
      .json({ message: "Password must be at least 8 characters" });
  }
  if (hasConfirmPassword && password !== confirmPassword) {
    return res.status(400).json({ message: "Passwords do not match" });
  }
  if (!ALLOWED_ROLES.has(requestedRole)) {
    return res.status(400).json({ message: "Invalid user role" });
  }

  try {
    const existingUser = await User.findOne({ email });
    if (existingUser) {
      return res.status(400).json({ message: "User already exists" });
    }

    const user = new User({
      name,
      email,
      password,
      phone,
      city,
      address,
      postalCode,
      role: requestedRole,
    });

    await user.save();
    return res.status(201).json({
      message: "User created successfully",
      user: toSafeUser(user),
    });
  } catch (error) {
    console.error("Admin create user error:", error.message);
    if (error?.code === 11000) {
      return res.status(400).json({ message: "User already exists" });
    }
    if (error?.name === "ValidationError") {
      return res.status(400).json({ message: error.message });
    }
    return res.status(500).json({ message: "Server Error" });
  }
});

// @route PUT /api/admin/users/:id
// @desc Update user info (admin only) - Name, email, profile fields, and role
// @access Private/Admin
router.put("/:id", protect, admin, async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ message: "Invalid user ID" });
    }

    const user = await User.findById(req.params.id);
    if (!user) {
      return res.status(404).json({ message: "User not found" });
    }

    if (typeof req.body?.name === "string") {
      const cleanName = req.body.name.trim().slice(0, 80);
      if (!cleanName) {
        return res.status(400).json({ message: "Name cannot be empty" });
      }
      user.name = cleanName;
    }

    if (typeof req.body?.email === "string") {
      const cleanEmail = req.body.email.trim().toLowerCase();
      if (!EMAIL_REGEX.test(cleanEmail)) {
        return res
          .status(400)
          .json({ message: "Please provide a valid email address" });
      }
      const duplicate = await User.findOne({
        email: cleanEmail,
        _id: { $ne: user._id },
      });
      if (duplicate) {
        return res.status(400).json({ message: "Email is already in use" });
      }
      user.email = cleanEmail;
    }

    if (typeof req.body?.phone === "string") {
      user.phone = req.body.phone.trim().slice(0, 30);
    }
    if (typeof req.body?.city === "string") {
      user.city = req.body.city.trim().slice(0, 60);
    }
    if (typeof req.body?.address === "string") {
      user.address = req.body.address.trim().slice(0, 200);
    }
    if (typeof req.body?.postalCode === "string") {
      user.postalCode = req.body.postalCode.trim().slice(0, 20);
    }

    if (req.body?.role !== undefined) {
      const nextRole =
        typeof req.body.role === "string" ? req.body.role.trim() : "";
      if (!ALLOWED_ROLES.has(nextRole)) {
        return res.status(400).json({ message: "Invalid user role" });
      }

      const isSelf = String(user._id) === String(req.user._id);
      if (isSelf && nextRole !== "admin") {
        return res
          .status(400)
          .json({ message: "You cannot remove your own admin role" });
      }

      user.role = nextRole;
    }

    const updatedUser = await user.save();
    return res.json({
      message: "User updated successfully",
      user: toSafeUser(updatedUser),
    });
  } catch (error) {
    console.error("Admin update user error:", error.message);
    if (error?.code === 11000) {
      return res.status(400).json({ message: "Email is already in use" });
    }
    if (error?.name === "ValidationError") {
      return res.status(400).json({ message: error.message });
    }
    return res.status(500).json({ message: "Server Error" });
  }
});

// @route DELETE /api/admin/users/:id
// @desc Delete a user
// @access Private/Admin
router.delete("/:id", protect, admin, async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ message: "Invalid user ID" });
    }

    if (String(req.params.id) === String(req.user._id)) {
      return res
        .status(400)
        .json({ message: "You cannot delete your own admin account" });
    }

    const user = await User.findById(req.params.id);
    if (!user) {
      return res.status(404).json({ message: "User not found" });
    }

    await user.deleteOne();
    return res.json({ message: "User deleted successfully" });
  } catch (error) {
    console.error("Admin delete user error:", error.message);
    return res.status(500).json({ message: "Server Error" });
  }
});

module.exports = router;
