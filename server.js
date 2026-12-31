const express = require("express");
const cors = require("cors");
const helmet = require("helmet");
const { rateLimit } = require("express-rate-limit");
const dotenv = require("dotenv");

dotenv.config();

const connectDB = require("./config/db");
const userRoutes = require("./routes/userRoutes");
const productRoutes = require("./routes/productRoutes");
const cartRoutes = require("./routes/cartRoutes");
const checkoutRoutes = require("./routes/checkoutRoutes");
const orderRoutes = require("./routes/orderRoutes");
const payhereRoutes = require("./routes/payhereRoutes"); // match your actual filename
const uploadRoutes = require("./routes/uploadRoutes");
const subscribeRoute = require("./routes/subscribeRoute");
const adminRoutes = require("./routes/adminRoutes");
const productAdminRoutes = require("./routes/productAdminRoutes");
const adminOrderRoutes = require("./routes/adminOrderRoutes");

const app = express();
const PORT = process.env.PORT || 3000;

// Trust reverse proxy when deployed (Render, Railway, Nginx) so rate-limit sees real client IPs
app.set("trust proxy", 1);
app.disable("x-powered-by");

// 1. Security headers (explicit referrerPolicy avoids accidental downgrade to no-referrer)
app.use(
  helmet({
    referrerPolicy: { policy: "strict-origin-when-cross-origin" },
  })
);

// 2. CORS allowlist (supports comma-separated FRONTEND_URLS or FRONTEND_URL)
const allowedOrigins = (
  process.env.FRONTEND_URLS ||
  process.env.FRONTEND_URL ||
  "http://localhost:5173"
)
  .split(",")
  .map((origin) => origin.trim())
  .filter(Boolean);

app.use(
  cors({
    origin(origin, callback) {
      // Allow non-browser requests (curl, server-to-server webhooks) with no Origin header
      if (!origin || allowedOrigins.includes(origin)) {
        return callback(null, true);
      }
      return callback(new Error("Not allowed by CORS"));
    },
    credentials: true,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization"],
  })
);

// 3. Request body size limits (keep upload route's own multer limits separate)
app.use(express.json({ limit: "100kb" }));
app.use(express.urlencoded({ extended: false, limit: "100kb" }));

// 4. Lightweight NoSQL operator sanitizer for req.body and req.params (avoids mutating read-only req.query)
function sanitizeKeys(obj) {
  if (!obj || typeof obj !== "object") return obj;
  if (Array.isArray(obj)) {
    obj.forEach(sanitizeKeys);
    return obj;
  }
  for (const key of Object.keys(obj)) {
    if (key.startsWith("$") || key.includes(".")) {
      delete obj[key];
      continue;
    }
    sanitizeKeys(obj[key]);
  }
  return obj;
}

app.use((req, _res, next) => {
  if (req.body && typeof req.body === "object") sanitizeKeys(req.body);
  if (req.params && typeof req.params === "object") sanitizeKeys(req.params);
  next();
});

// 5. Rate limiters
const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 300,
  standardHeaders: true,
  legacyHeaders: false,
  message: { message: "Too many requests. Please try again later." },
});

const strictLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { message: "Too many attempts. Please wait a few minutes." },
});

app.use("/api", apiLimiter);

// Connect to MongoDB
connectDB();

app.get("/", (_req, res) => {
  res.send("Chandrasiri Trading Pvt Ltd API is running");
});

// API Routes
app.use("/api/users", strictLimiter, userRoutes);
app.use("/api/products", productRoutes);
app.use("/api/cart", cartRoutes);
app.use("/api/checkout", strictLimiter, checkoutRoutes);
app.use("/api/orders", orderRoutes);
// Keep webhook notify free of strict IP throttling; rate-limit only checkout init inside the route if needed
app.use("/api/payments/payhere", payhereRoutes);
app.use("/api/upload", uploadRoutes);
app.use("/api", subscribeRoute);

// Admin
app.use("/api/admin/users", adminRoutes);
app.use("/api/admin/products", productAdminRoutes);
app.use("/api/admin/orders", adminOrderRoutes);

// Centralized CORS & JSON error handler
app.use((err, _req, res, _next) => {
  if (err?.message === "Not allowed by CORS") {
    return res.status(403).json({ message: "Origin not allowed" });
  }
  if (err?.type === "entity.too.large") {
    return res.status(413).json({ message: "Request payload too large" });
  }
  console.error("Unhandled server error:", err?.message || err);
  return res.status(500).json({ message: "Server Error" });
});

app.listen(PORT, () => {
  console.log(`Server is running on http://localhost:${PORT}`);
});