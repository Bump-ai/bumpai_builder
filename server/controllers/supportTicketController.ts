import type { Request, Response } from "express";
import mongoose from "mongoose";
import { Profile } from "../models/Profile.mongoose.js";
import WorkspaceMember from "../models/WorkspaceMember.mongoose.js";
import WorkspaceSubscription from "../models/WorkspaceSubscription.mongoose.js";
import SupportTicket, { type ISupportTicket } from "../models/SupportTicket.mongoose.js";
import { notifySupportTicketCreated } from "../services/SupportTicketNotificationService.js";
import {
  escapeRegex,
  parseCreateSupportTicket,
  parseSupportTicketListQuery,
  parseUserTicketStatus,
} from "../support/ticketValidation.js";

function serializeTicket(ticket: Partial<ISupportTicket> & Record<string, any>) {
  return {
    id: String(ticket._id),
    ticketNumber: ticket.ticketNumber,
    title: ticket.subject,
    subject: ticket.subject,
    description: ticket.description,
    category: ticket.category,
    appLink: ticket.appLink ?? null,
    status: ticket.status,
    priority: ticket.priority,
    lastActivityAt: ticket.lastActivityAt,
    createdAt: ticket.createdAt,
    updatedAt: ticket.updatedAt,
  };
}

function ticketIdentity(ticketId: string): Record<string, unknown> | null {
  const normalized = ticketId.trim();
  if (!normalized || normalized.length > 160) return null;
  const candidates: Record<string, unknown>[] = [
    { ticketNumber: normalized.toUpperCase() },
  ];
  if (mongoose.Types.ObjectId.isValid(normalized)) {
    candidates.push({ _id: new mongoose.Types.ObjectId(normalized) });
  }
  return { $or: candidates };
}

function routeParam(value: string | string[]): string {
  return Array.isArray(value) ? value[0] ?? "" : value;
}

function validationError(res: Response, errors: Record<string, string>) {
  return res.status(400).json({
    success: false,
    error: "Invalid support ticket request",
    code: "VALIDATION_ERROR",
    fields: errors,
  });
}

function userIdOrUnauthorized(req: Request, res: Response): string | null {
  if (!req.userId) {
    res.status(401).json({ success: false, error: "Authentication required" });
    return null;
  }
  return req.userId;
}

async function ticketUserEmail(
  userId: string,
  tokenEmail?: string,
): Promise<string | undefined> {
  if (tokenEmail) return tokenEmail;
  try {
    const profile = await Profile.findOne({ auth0Id: userId }).select("email").lean();
    return typeof profile?.email === "string" ? profile.email : undefined;
  } catch (error) {
    console.warn("[SupportTickets] Could not load the submitter email:", error);
    return undefined;
  }
}

export async function createSupportTicket(req: Request, res: Response) {
  const userId = userIdOrUnauthorized(req, res);
  if (!userId) return;

  const parsed = parseCreateSupportTicket(req.body);
  if (!parsed.ok) return validationError(res, parsed.errors);

  try {
    if (parsed.value.clientRequestId) {
      const existing = await SupportTicket.findOne({
        userId,
        clientRequestId: parsed.value.clientRequestId,
      }).lean();
      if (existing) {
        return res.status(200).json({
          success: true,
          data: serializeTicket(existing as any),
          duplicate: true,
        });
      }
    }

    const userEmail = await ticketUserEmail(userId, req.userEmail);
    const workspaceIds = await WorkspaceMember.distinct("workspaceId", { userId });
    const teamMember = workspaceIds.length > 0 && await WorkspaceSubscription.exists({
      workspaceId: { $in: workspaceIds }, planId: "team", status: { $in: ["active", "trialing"] },
    });
    const ticket = await SupportTicket.create({
      userId,
      userEmail,
      ...parsed.value,
      priority: teamMember ? "high" : "medium",
    });
    void notifySupportTicketCreated(ticket).catch((error) => {
      console.error("[SupportTickets] Failed to send creation notification:", error);
    });

    return res.status(201).json({
      success: true,
      data: serializeTicket(ticket.toObject() as any),
    });
  } catch (error) {
    const duplicate = error as { code?: number };
    if (duplicate.code === 11000 && parsed.value.clientRequestId) {
      const existing = await SupportTicket.findOne({
        userId,
        clientRequestId: parsed.value.clientRequestId,
      }).lean();
      if (existing) {
        return res.status(200).json({
          success: true,
          data: serializeTicket(existing as any),
          duplicate: true,
        });
      }
    }
    console.error("[SupportTickets] Failed to create ticket:", error);
    return res.status(500).json({
      success: false,
      error: "Failed to create support ticket",
    });
  }
}

export async function listSupportTickets(req: Request, res: Response) {
  const userId = userIdOrUnauthorized(req, res);
  if (!userId) return;

  const parsed = parseSupportTicketListQuery(
    req.query as Record<string, unknown>,
  );
  if (!parsed.ok) return validationError(res, parsed.errors);
  const { page, limit, status, search } = parsed.value;

  try {
    const filter: Record<string, any> = { userId };
    if (status) filter.status = status;
    if (search) {
      const pattern = new RegExp(escapeRegex(search), "i");
      filter.$or = [
        { ticketNumber: pattern },
        { subject: pattern },
        { description: pattern },
      ];
    }

    const [tickets, total] = await Promise.all([
      SupportTicket.find(filter)
        .sort({ createdAt: -1, _id: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      SupportTicket.countDocuments(filter),
    ]);

    return res.json({
      success: true,
      data: tickets.map((ticket) => serializeTicket(ticket as any)),
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
        hasMore: page * limit < total,
      },
    });
  } catch (error) {
    console.error("[SupportTickets] Failed to list tickets:", error);
    return res.status(500).json({
      success: false,
      error: "Failed to load support tickets",
    });
  }
}

export async function getSupportTicket(req: Request, res: Response) {
  const userId = userIdOrUnauthorized(req, res);
  if (!userId) return;
  const identity = ticketIdentity(routeParam(req.params.ticketId));
  if (!identity) {
    return validationError(res, { ticketId: "Ticket identifier is invalid." });
  }

  try {
    const ticket = await SupportTicket.findOne({ userId, ...identity }).lean();
    if (!ticket) {
      return res.status(404).json({
        success: false,
        error: "Support ticket not found",
      });
    }
    return res.json({ success: true, data: serializeTicket(ticket as any) });
  } catch (error) {
    console.error("[SupportTickets] Failed to load ticket:", error);
    return res.status(500).json({
      success: false,
      error: "Failed to load support ticket",
    });
  }
}

export async function updateOwnTicketStatus(req: Request, res: Response) {
  const userId = userIdOrUnauthorized(req, res);
  if (!userId) return;
  const identity = ticketIdentity(routeParam(req.params.ticketId));
  if (!identity) {
    return validationError(res, { ticketId: "Ticket identifier is invalid." });
  }
  const parsed = parseUserTicketStatus(req.body);
  if (!parsed.ok) return validationError(res, parsed.errors);

  try {
    const ticket = await SupportTicket.findOneAndUpdate(
      { userId, ...identity },
      { status: parsed.value, lastActivityAt: new Date() },
      { returnDocument: "after", runValidators: true },
    ).lean();
    if (!ticket) {
      return res.status(404).json({
        success: false,
        error: "Support ticket not found",
      });
    }
    return res.json({ success: true, data: serializeTicket(ticket as any) });
  } catch (error) {
    console.error("[SupportTickets] Failed to update ticket status:", error);
    return res.status(500).json({
      success: false,
      error: "Failed to update support ticket",
    });
  }
}
