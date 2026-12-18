
import { Router } from "express";
import { authenticate } from "../middleware/auth.js";

import {
  connectWhatsApp,
  disconnectWhatsApp,
  logoutWhatsApp,
  getConnectionStatus
} from "../whatsapp/manager.js";

const router = Router();

router.use(authenticate);

router.post("/connect", async (req, res) => {
  try {
    const result = await connectWhatsApp(req.user.id, req.app.get("io"));

    res.json({
      success: true,
      ...result
    });
  } catch (error) {
    console.error("WhatsApp connection error:", error.message);

    res.status(500).json({
      error: "Could not start WhatsApp connection"
    });
  }
});

router.get("/status", (req, res) => {
  res.json(getConnectionStatus(req.user.id));
});

router.post("/disconnect", async (req, res) => {
  const result = await disconnectWhatsApp(req.user.id);

  res.json({
    success: true,
    ...result
  });
});

router.post("/logout", async (req, res) => {
  const result = await logoutWhatsApp(req.user.id);

  res.json({
    success: true,
    ...result
  });
});

export default router;
