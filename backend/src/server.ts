import http from "http";
import express from "express";
import cors from "cors";
import helmet from "helmet";
import rateLimit from "express-rate-limit";

import { connectDB } from "./config/db";
import { migrateBusinesses } from "./config/migrateBusinesses";
import { env } from "./config/env";
import { isAllowedOrigin } from "./config/origins";
import { setupSocket } from "./sockets";

import { auth } from "./middleware/auth";
import { requestLogger } from "./middleware/requestLogger";
import { logger } from "./config/logger";

import authRoutes from "./routes/auth";
import userRoutes from "./routes/users";
import leadRoutes from "./routes/leads";
import followupRoutes from "./routes/followups";
import documentRoutes from "./routes/documents";
import metaRoutes from "./routes/meta";
import leadSyncRoutes from "./routes/leadsync";
import notificationRoutes from "./routes/notifications";
import businessRoutes from "./routes/businesses";
import businessProjectRoutes from "./routes/businessProjects";
import leadDeliveryRoutes from "./routes/leadDelivery";
import whatsappRoutes from "./routes/whatsapp";
import analyticsRoutes from "./routes/analytics";
import adminRoutes, { metaDataCitiesHandler } from "./routes/admin";
import appConfigRoutes from "./routes/appConfig";
import spendRoutes from "./routes/spend";
import reportsRoutes from "./routes/reports";
import { processPushReceipts } from "./services/push.service";
import { releaseHeldLeads, assignUnassignedLeads } from "./services/leadDelivery.service";
import { retryFailedWebhookEvents } from "./services/webhookEvents.service";
import { processAutoReassign, processDailyDigests } from "./services/automation.service";
import { whatsappManager } from "./services/whatsapp/sessionManager";
import { processWhatsAppQueue } from "./services/whatsapp/queue";
import { processFollowupReminders } from "./services/followupReminder.service";
import { startKeepAliveService } from "./services/keepAlive.service";
import cronRoutes from "./routes/cron";
import whatsappAutoRoutes from "./routes/whatsappAuto";
import { flushBackgroundTasks, hasBackgroundTasks } from "./utils/backgroundTasks";

import { Request, Response, NextFunction } from "express";

export const app = express();

declare global {
  namespace Express {
    interface Request {
      rawBody?: Buffer;
    }
  }
}

const API_TIMEOUT_MS = 60_000;

const isServerless = Boolean(
  process.env.VERCEL ||
    process.env.AWS_LAMBDA_FUNCTION_NAME ||
    process.env.LAMBDA_TASK_ROOT ||
    process.env.NETLIFY,
);

const server = http.createServer(app);
// Allow API responses up to 60s on long-running Node hosts without premature socket/proxy drops.
server.requestTimeout = API_TIMEOUT_MS + 5_000;
server.keepAliveTimeout = API_TIMEOUT_MS + 5_000;
server.headersTimeout = API_TIMEOUT_MS + 6_000;

const io = setupSocket(server);

app.set("io", io);
whatsappManager.setIO(io);

// Security
app.disable("x-powered-by");
// The API is consumed cross-origin by the web frontend, so allow its resources
// (documents, images) to be embedded from other origins; CORS still applies.
app.use(helmet({ crossOriginResourcePolicy: { policy: "cross-origin" } }));

app.set("trust proxy", 1);

// Serverless (Vercel) freezes the function once the response is sent, so finish
// fire-and-forget work (phone pushes for new leads, reminders...) before ending it.
if (isServerless) {
  app.use((_req, res, next) => {
    const end = res.end.bind(res) as (...args: any[]) => Response;
    (res as any).end = (...args: any[]) => {
      if (!hasBackgroundTasks()) return end(...args);
      void flushBackgroundTasks(8000).finally(() => end(...args));
      return res;
    };
    next();
  });
}

app.use(
  cors({
    origin: (origin, callback) => {
      const allowed = isAllowedOrigin(origin);
      return callback(null, allowed);
    },
    credentials: true,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization", "X-Requested-With", "Accept"],
  }),
);

// Body parser
app.use(
  express.json({
    limit: "1mb",
    verify: (req, _res, buffer) => {
      (req as Request).rawBody = Buffer.from(buffer);
    },
  }),
);

// Rate limiting
app.use(
  rateLimit({
    windowMs: 60_000,
    max: process.env.NODE_ENV === "production" ? 1000 : 3000,
    // Push registration has its own limit (see pushTokenLimiter).
    skip: (req) => req.path.endsWith("/notifications/push-token"),
    standardHeaders: true,
    legacyHeaders: false,
    message: { message: "Too many requests. Please wait a moment and try again." },
  }),
);

// Request logger
app.use(requestLogger);

// Health check endpoint (both /health and /api/health)
const healthHandler = (_req: Request, res: Response) =>
  res.json({
    ok: true,
    service: "leadflow-crm-api",
    time: new Date().toISOString(),
  });

app.get("/health", healthHandler);
app.get("/api/health", healthHandler);

// Ensure API responses have up to 60s and MongoDB is connected on serverless cold starts.
app.use("/api", async (req, res, next) => {
  if (typeof res.setTimeout === "function") {
    res.setTimeout(API_TIMEOUT_MS, () => {
      if (!res.headersSent) {
        res.status(504).json({ message: "Request timed out after 60s" });
      }
    });
  }
  if (req.path === "/health") return next();
  try {
    await connectDB();
    next();
  } catch (err) {
    next(err);
  }
});

// Routes
app.use("/api/auth", authRoutes);
app.use("/api/users", auth, userRoutes);
app.use("/api/leads", leadRoutes);
app.use("/api/followups", followupRoutes);
app.use("/api/documents", documentRoutes);
app.use("/api/meta", metaRoutes);
app.use("/api/leadsync", leadSyncRoutes);
app.use("/api/notifications", notificationRoutes);
app.use("/api/businesses", businessRoutes);
app.use("/api/business-projects", businessProjectRoutes);
app.use("/api/lead-delivery", leadDeliveryRoutes);
app.use("/api/whatsapp", whatsappRoutes);
app.use("/api/analytics", analyticsRoutes);
app.use("/api/admin", adminRoutes);
app.use("/api/spend", spendRoutes);
app.use("/api/reports", reportsRoutes);
app.use("/api/app", appConfigRoutes);
app.use("/api/cron", cronRoutes);
app.use("/api/whatsapp-auto", whatsappAutoRoutes);
app.get("/api/meta-data/cities", metaDataCitiesHandler);

// 404
app.use((_req, res) =>
  res.status(404).json({
    message: "Route not found",
  }),
);

// Error handler
app.use((err: unknown, req: Request, res: Response, _next: NextFunction) => {
  const error = err instanceof Error ? err : new Error("Unknown error");
  const candidate = err as { statusCode?: number; status?: number; code?: string | number; name?: string } | null;
  let statusCode = candidate?.statusCode ?? candidate?.status ?? 500;
  // Map common Mongoose / body-parser errors to client errors instead of 500s.
  if (error.name === "ValidationError" || error.name === "CastError") statusCode = 400;
  if (candidate?.code === 11000) statusCode = 409;
  if ((err as any)?.type === "entity.parse.failed") statusCode = 400;
  const user = req.user;

  logger.error("Unhandled API Error", {
    method: req.method,
    url: req.originalUrl,
    statusCode,
    errorType: error.name || "UnknownError",
    errorCode: candidate?.code,
    message: error.message || "Internal server error",
    stack: error.stack,
    userId: user?.id,
    userEmail: user?.email,
  });

  res.status(statusCode >= 400 && statusCode <= 599 ? statusCode : 500).json({
    message: candidate?.code === 11000
      ? "This record already exists"
      : statusCode >= 400 && statusCode < 500
        ? error.message
        : "Internal server error",
  });
});

/**
 * Background jobs. Each job is guarded so a slow run never overlaps the next tick.
 * Jobs are idempotent (atomic claims in MongoDB), so running two API instances is
 * safe for everything except WhatsApp sessions (see sessionManager.ts).
 */
function every(name: string, ms: number, fn: () => Promise<unknown>) {
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      await fn();
    } catch (error: any) {
      logger.error(`Background job failed: ${name}`, { error: error?.message, stack: error?.stack });
    } finally {
      busy = false;
    }
  };
  void tick();
  return setInterval(tick, ms);
}

const timers: NodeJS.Timeout[] = [];

function startJobs() {
  // Keep free hosting tiers (e.g. Render) awake by pinging /health every 5 minutes.
  timers.push(startKeepAliveService());

  // Held-lead release + retry for released-but-unassigned leads (30s).
  timers.push(
    every("lead-delivery", 30_000, async () => {
      await releaseHeldLeads(io);
      await assignUnassignedLeads(io);
    }),
  );

  // Follow-up reminders (atomic claim on reminder24hSentAt prevents duplicates).
  timers.push(every("followup-reminders", 60_000, () => processFollowupReminders(io)));

  // Auto-reassignment and daily digests.
  timers.push(
    every("lead-automation", 60_000, async () => {
      await processAutoReassign(io);
      await processDailyDigests();
    }),
  );

  // Expo push delivery receipts: disable tokens of uninstalled apps.
  timers.push(every("push-receipts", 15 * 60_000, () => processPushReceipts()));

  // Retry failed webhook events (transient Graph API / DB errors).
  timers.push(every("webhook-retry", 5 * 60_000, () => retryFailedWebhookEvents(io)));

  // WhatsApp: restore linked devices, then drain the send queue.
  // Runs now and every minute: also picks up sessions no server holds any more
  // (e.g. the previous deploy just stopped).
  timers.push(every("whatsapp-restore", 60_000, () => whatsappManager.restoreAll()));
  timers.push(every("whatsapp-queue", 3_000, () => processWhatsAppQueue(io, "manual")));
  // Separate fast lane for the instant welcome + quick replies.
  timers.push(every("whatsapp-auto-queue", 1_000, () => processWhatsAppQueue(io, "auto")));
}

process.on("unhandledRejection", (reason: any) => {
  logger.error("Unhandled promise rejection", { error: reason?.message || String(reason), stack: reason?.stack });
});

// Start server (skipped on serverless platforms like Vercel which invoke `app` per request)
if (isServerless) {
  void connectDB().catch((err) => {
    logger.error("Failed to warm MongoDB connection", {
      error: err?.message,
      stack: err?.stack,
    });
  });
} else {
  connectDB()
    .then(async () => {
      await migrateBusinesses();
      server.listen(env.PORT, "0.0.0.0", () => {
        logger.info("API server started", {
          port: env.PORT,
          host: "0.0.0.0",
          environment: process.env.NODE_ENV,
        });

        startJobs();
      });
    })
    .catch((err) => {
      logger.error("Failed to start API server", {
        error: err?.message,
        stack: err?.stack,
      });

      process.exitCode = 1;
    });
}

const shutdown = (signal: string) => {
  logger.info("Shutting down API server", { signal });
  timers.forEach(clearInterval);
  void whatsappManager.shutdown();
  server.close(() => {
    void import("mongoose").then(({ default: mongoose }) => mongoose.disconnect())
      .catch((error: unknown) => {
        logger.error("Error during MongoDB shutdown", {
          error: error instanceof Error ? error.message : "Unknown error",
        });
      })
      .finally(() => process.exit(0));
  });
};

process.once("SIGTERM", () => shutdown("SIGTERM"));
process.once("SIGINT", () => shutdown("SIGINT"));

// Vercel serverless function invocation duration (60s).
export const maxDuration = 60;
export const config = { maxDuration: 60 };

// Default export for serverless platforms (e.g. Vercel) that wrap the Express app.
export default app;
