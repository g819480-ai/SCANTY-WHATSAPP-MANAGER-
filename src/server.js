
import "dotenv/config";

import express from "express";
import helmet from "helmet";
import cors from "cors";
import { createServer } from "node:http";
import { Server } from "socket.io";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  validateAuthEncryptionKey
} from "./whatsapp/auth-state-postgres.js";
import sessionsRoutes from "./routes/sessions-postgres.js";
import messagesRoutes from "./routes/messages-postgres.js";
import contactsRoutes from "./routes/contacts-postgres.js";
import archiveRoutes from "./routes/archive-postgres.js";

import {
  getSessionQr,
  connectWhatsApp,
  stopAllWhatsApp
} from "./whatsapp/manager-postgres.js";

import {
  verifyPendingSessionKey,
  listReconnectableSessions
} from "./whatsapp/session-store-postgres.js";

import {
  initializeDatabase,
  closeDatabase,
  query
} from "./db-postgres.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const publicPath = path.resolve(__dirname, "../public");

const app = express();
// Trust Render's reverse proxy for correct client IP detection.
app.set("trust proxy", 1);
const server = createServer(app);

const allowedOrigin = process.env.APP_ORIGIN || true;

const io = new Server(server, {
  cors: {
    origin: allowedOrigin,
    methods: ["GET", "POST"]
  }
});

app.set("io", io);

app.use(helmet({
  contentSecurityPolicy: false
}));

app.use(cors({ origin: allowedOrigin }));
app.use(express.json({ limit: "1mb" }));
app.use(express.static(publicPath));

app.get("/", (req, res) => {
  res.sendFile(path.join(publicPath, "index.html"));
});

app.get("/api/health", async (req, res) => {
  try {
    await query("SELECT 1");

    res.json({
      success: true,
      application: "SCANTY WHATSAPP MANAGER",
      status: "running",
      database: "connected"
    });
  } catch (error) {
    console.error("Health database check failed:", error.message);

    res.status(503).json({
      success: false,
      application: "SCANTY WHATSAPP MANAGER",
      status: "degraded",
      database: "unavailable"
    });
  }
});

app.use("/api/sessions", sessionsRoutes);
app.use("/api/messages", messagesRoutes);
app.use("/api/contacts", contactsRoutes);
app.use("/api/archive", archiveRoutes);

io.use(async (socket, next) => {
  try {
    const internalId = socket.handshake.auth?.internalId;
    const accessKey = socket.handshake.auth?.accessKey;

    if (!internalId || !accessKey) {
      return next(new Error("Session credentials required."));
    }

    const valid = await verifyPendingSessionKey(
      internalId,
      accessKey
    );

    if (!valid) {
      return next(new Error("Invalid session credentials."));
    }

    socket.sessionInternalId = internalId;
    next();
  } catch (error) {
    console.error("Socket authentication failed:", error.message);
    next(new Error("Session authentication failed."));
  }
});

io.on("connection", socket => {
  socket.join(`session:${socket.sessionInternalId}`);

  const savedQr = getSessionQr(socket.sessionInternalId);

  if (savedQr) {
    socket.emit("whatsapp:qr", { qr: savedQr });
  }

  console.log("Private WhatsApp session socket connected.");
});

const PORT = Number(process.env.PORT) || 3000;

async function startServer() {
  try {
    validateAuthEncryptionKey();

    console.log("WhatsApp auth encryption key validated.");

    await initializeDatabase();

    const savedSessions = await listReconnectableSessions();

    console.log(
      `Found ${savedSessions.length} saved WhatsApp session(s).`
    );

    for (const session of savedSessions) {
      try {
        await connectWhatsApp(session.id, io);
        console.log(`Recovery started for ${session.session_id}.`);
      } catch (error) {
        console.error(
          `Could not restore ${session.session_id}:`,
          error.message
        );
      }
    }

    server.listen(PORT, "0.0.0.0", () => {
      console.log(
        `SCANTY WHATSAPP MANAGER running on port ${PORT}`
      );
    });
  } catch (error) {
    console.error(
      "Application startup failed:",
      error.message
    );

    process.exitCode = 1;
  }
}

let isShuttingDown = false;

async function shutdown(signal) {
  if (isShuttingDown) return;
  isShuttingDown = true;

  console.log(`${signal} received. Shutting down...`);

  try {
    await stopAllWhatsApp();

    await new Promise(resolve => {
      io.close(() => resolve());
    });

    await closeDatabase();

    console.log("Shutdown completed successfully.");
    process.exit(0);
  } catch (error) {
    console.error("Shutdown failed:", error.message);
    process.exit(1);
  }
}

process.once("SIGTERM", () => shutdown("SIGTERM"));
process.once("SIGINT", () => shutdown("SIGINT"));

startServer();
