import express from "express";
import {
  createSupportTicket,
  getSupportTicket,
  listSupportTickets,
  updateOwnTicketStatus,
} from "../controllers/supportTicketController.js";
import { supportTicketCreationLimiter } from "../middleware/rateLimiting.js";

const router = express.Router();

// Tickets contain private customer data and must never be cached by browsers or proxies.
router.use((_req, res, next) => {
  res.set("Cache-Control", "private, no-store");
  next();
});

router.get("/", listSupportTickets);
router.post("/", supportTicketCreationLimiter, createSupportTicket);
router.get("/:ticketId", getSupportTicket);
router.patch("/:ticketId/status", updateOwnTicketStatus);

export default router;
