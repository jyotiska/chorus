import express from "express";
import { checkHealth } from "./db.mjs";

export const app = express();
app.use(express.json());

app.get("/api/health", (_req, res) => {
  if (!checkHealth()) {
    return res.status(503).json({ status: "error" });
  }
  return res.json({ status: "ok" });
});

const host = process.env.HOST || "127.0.0.1";
const port = Number(process.env.PORT || 3001);

app.listen(port, host, () => {
  console.log(`Backend listening on http://${host}:${port}`);
});
