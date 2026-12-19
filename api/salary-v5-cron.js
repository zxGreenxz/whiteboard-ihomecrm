// Cloudflare Cron Triggers và API chạy lại dùng chung danh sách job.
import { timingSafeEqual } from "node:crypto";

const EDGE_URL = "https://tryymsxyyckgbrmmvozx.supabase.co/functions/v1/salary-v5-jobs";
const JOBS = ["nightly", "digest", "tier", "score", "close_period", "push_drain"];

function safeEqual(a, b) {
  const ba = Buffer.from(String(a), "utf8");
  const bb = Buffer.from(String(b), "utf8");
  if (ba.length !== bb.length) return false;
  return timingSafeEqual(ba, bb);
}

export async function forward(job, secret) {
  if (!secret || !JOBS.includes(job)) throw new Error("Invalid cron configuration");
  const init = { method: "POST", redirect: "error", headers: { "x-cron-secret": secret } };
  const r = await fetch(`${EDGE_URL}?job=${encodeURIComponent(job)}`, init);
  return { status: r.status, text: await r.text() };
}

export default async function handler(req, res, env = process.env) {
  const job = (req.query && req.query.job) || "";
  const secret = env.CRON_SECRET;
  if (!secret) {
    res.status(500).json({ error: "CRON_SECRET chưa cấu hình trên Worker — hãy cấu hình env rồi chạy lại job từ UI admin" });
    return;
  }

  const authHeader = req.headers["authorization"] || req.headers["Authorization"] || "";
  const bearer = typeof authHeader === "string" && authHeader.startsWith("Bearer ")
    ? authHeader.slice(7)
    : "";
  if (!bearer || !safeEqual(bearer, secret)) {
    res.status(401).json({ error: "unauthorized" });
    return;
  }

  if (!JOBS.includes(job)) {
    res.status(400).json({ error: "job không hợp lệ" });
    return;
  }

  const first = await forward(job, secret);
  const body = first.text;

  res.status(first.status).setHeader("Content-Type", "application/json").send(body);
}
