module.exports = function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ error: "Use GET." });
  }
  const value = process.env.LEPRO_MQTT_CLIENT_KEY;
  return res.status(200).json({
    ok: true,
    mqttClientKeyConfigured: typeof value === "string" && value.trim().length > 0,
    hint: typeof value === "string" && value.trim().length > 0
      ? "Vercel runtime can see the key."
      : "Vercel runtime cannot see the key. Check project, Production environment, and redeploy."
  });
};
