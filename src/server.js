
import "dotenv/config";
import express from "express";
import helmet from "helmet";
import { getSessionQr } from "./whatsapp/manager.js";
import cors from "cors";
import { createServer } from "node:http";
import { Server } from "socket.io";
import path from "node:path";
import { fileURLToPath } from "node:url";

import sessionsRoutes from "./routes/sessions.js";
import { verifyPendingSessionKey } from "./whatsapp/session-store.js";

import "./db.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const publicPath = path.resolve(__dirname, "../public");

const app = express();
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

app.get("/api/health", (req, res) => {
  res.json({
    success: true,
    application: "SCANTY WHATSAPP MANAGER",
    status: "running"
  });
});

// Only the new session-based API is enabled.
app.use("/api/sessions", sessionsRoutes);

// Authenticate every live socket with its private session key.
io.use((socket, next) => {
  try {
    const internalId = socket.handshake.auth?.internalId;
    const accessKey = socket.handshake.auth?.accessKey;

    if (!internalId || !accessKey) {
      return next(new Error("Session credentials required."));
    }

    if (!verifyPendingSessionKey(internalId, accessKey)) {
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

  socket.on("disconnect", () => {
    console.log("Private WhatsApp session socket disconnected.");
  });
});

const PORT = Number(process.env.PORT) || 3000;

server.listen(PORT, "0.0.0.0", () => {
  console.log(
    `SCANTY WHATSAPP MANAGER running on port ${PORT}`
  );
});
