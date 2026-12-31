import { Router } from "express";
import rateLimit from "express-rate-limit";
import mongoose from "mongoose";
import { RedisRateLimitStore } from "../middleware/RedisRateLimitStore.js";

const router = Router();
const redis = process.env.REDIS_URI?.trim();
router.post("/", rateLimit({ windowMs: 15 * 60_000, limit: 8,
  store: redis ? new RedisRateLimitStore(redis, "rate-limit:contact:") : undefined,
  standardHeaders: "draft-7", legacyHeaders: false }), async (req, res) => {
  const field = (key: string) => typeof req.body?.[key] === "string" ? req.body[key].trim() as string : "";
  const name = field("name"), email = field("email"), subject = field("subject"), message = field("message");
  if (!name || name.length > 120 || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
    || subject.length > 160 || !message || message.length > 10000) {
    return res.status(400).json({ error: "Enter a name, valid email address and message." });
  }
  await mongoose.connection.collection("contactmessages").insertOne({ name, email, subject, message, createdAt: new Date() });
  return res.status(201).json({ received: true });
});
export default router;
