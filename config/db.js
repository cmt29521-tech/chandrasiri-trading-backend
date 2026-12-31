const mongoose = require("mongoose");

const connectDB = async () => {
  if (!process.env.MONGO_URI) {
    console.error("MongoDb connection failed: MONGO_URI is missing in .env");
    process.exit(1);
  }

  mongoose.connection.on("error", (err) => {
    console.error("Mongoose connection event error:", err.message);
  });

  try {
    await mongoose.connect(process.env.MONGO_URI, {
      serverSelectionTimeoutMS: 10000,
    });
    console.log("MongoDB connected successfully");
  } catch (err) {
    console.error("MongoDb connection failed:", err.message);
    if (err.cause) {
      console.error("Root cause:", err.cause.message || err.cause);
    }
    process.exit(1);
  }
};

module.exports = connectDB;