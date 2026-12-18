
import "dotenv/config";
import express from "express";
import helmet from "helmet";
import cors from "cors";
import { createServer } from "http";
import { Server } from "socket.io";
import authRoutes from "./routes/auth.js";
import db from "./db.js";

if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) {
  throw new Error("JWT_SECRET must contain at least 32 characters");
}

const app = express();
const server = createServer(app);

const allowedOrigin = process.env.APP_ORIGIN || "http://localhost:3000";

const io = new Server(server, {
  cors: {
    origin: allowedOrigin,
    methods: ["GET", "POST"]
  }
});

app.use(helmet());
app.use(cors({ origin: allowedOrigin }));
app.use(express.json({ limit: "1mb" }));

app.get("/api/health", (req, res) => {
  res.json({
    success: true,
    application: "SCANTY WHATSAPP MANAGER",
    status: "running"
  });
});

app.use("/api/auth", authRoutes);

io.on("connection", (socket) => {
  console.log("Dashboard client connected:", socket.id);

  socket.on("disconnect", () => {
    console.log("Dashboard client disconnected:", socket.id);
  });
});

const PORT = Number(process.env.PORT) || 3000;

server.listen(PORT, "0.0.0.0", () => {
  console.log(`SCANTY WHATSAPP MANAGER running on port ${PORT}`);
});
