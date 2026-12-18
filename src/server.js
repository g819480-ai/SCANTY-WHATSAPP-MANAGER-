
import "dotenv/config";
import express from "express";
import helmet from "helmet";
import cors from "cors";
import sessionsRoutes from "./routes/sessions.js";
import jwt from "jsonwebtoken";
import { createServer } from "http";
import { Server } from "socket.io";
import path from "path";
import { fileURLToPath } from "url";

import authRoutes from "./routes/auth.js";
import whatsappRoutes from "./routes/whatsapp.js";
import messagesRoutes from "./routes/messages.js";
import contactsRoutes from "./routes/contacts.js";
import archiveRoutes from "./routes/archive.js";

import "./db.js";

if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) {
  throw new Error("JWT_SECRET must contain at least 32 characters");
}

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

app.use(helmet());
app.use(cors({ origin: allowedOrigin }));
app.use(express.json({ limit: "1mb" }));

// Serve the website frontend.
app.use(express.static(publicPath));

app.get("/", (req, res) => {
  res.sendFile(path.join(publicPath, "index.html"));
});

// Health check.
app.get("/api/health", (req, res) => {
  res.json({
    success: true,
    application: "SCANTY WHATSAPP MANAGER",
    status: "running"
  });
});

// API routes.
app.use("/api/auth", authRoutes);
app.use("/api/whatsapp", whatsappRoutes);
app.use("/api/messages", messagesRoutes);
app.use("/api/contacts", contactsRoutes);
app.use("/api/archive", archiveRoutes);
app.use("/api/sessions", sessionsRoutes);
// Authenticate dashboard socket connections.
io.use((socket, next) => {
  try {
    const token = socket.handshake.auth?.token;

    if (!token) {
      return next(new Error("Authentication required"));
    }

    const payload = jwt.verify(token, process.env.JWT_SECRET);

    socket.userId = payload.sub;
    next();
  } catch {
    next(new Error("Invalid authentication token"));
  }
});

// Each user joins their own private socket room.
io.on("connection", socket => {
  socket.join(`user:${socket.userId}`);
  console.log("Authenticated dashboard connected");
});

const PORT = Number(process.env.PORT) || 3000;

server.listen(PORT, "0.0.0.0", () => {
  console.log(`SCANTY WHATSAPP MANAGER running on port ${PORT}`);
});
