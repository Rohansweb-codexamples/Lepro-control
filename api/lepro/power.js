const crypto = require("node:crypto");
const mqtt = require("mqtt");

const REGIONS = {
  eu: "api-eu-iot.lepro.com",
  na: "api-na-iot.lepro.com",
  fe: "api-fe-iot.lepro.com",
  us: "api-us-iot.lepro.com"
};

function headers(host, timestamp) {
  return {
    "Content-Type": "application/json",
    "App-Version": "1.0.9.202",
    "Device-Model": "custom_web_dashboard",
    "Device-System": "web",
    "GMT": "+0",
    "Host": host,
    "Language": "en",
    "Platform": "2",
    "Screen-Size": "1280*800",
    "Slanguage": "en",
    "Timestamp": timestamp,
    "User-Agent": "LE/1.0.9.202 (Lepro Control Web)"
  };
}

async function getJson(url, options = {}) {
  const response = await fetch(url, { ...options, signal: AbortSignal.timeout(15000) });
  const raw = await response.text();
  let data;
  try { data = JSON.parse(raw); } catch { throw new Error("Lepro returned an unexpected response."); }
  return { response, data };
}

async function downloadPem(url, authHeaders) {
  const response = await fetch(url, { headers: authHeaders, signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw new Error("Lepro certificate download failed.");
  return response.text();
}

function publishPower({ host, port, ca, cert, key, deviceId, on, brightness, color }) {
  return new Promise((resolve, reject) => {
    const clientId = "lepro-control-" + crypto.randomBytes(8).toString("hex");
    const client = mqtt.connect("mqtts://" + host + ":" + port, {
      clientId,
      protocolVersion: 4,
      clean: true,
      connectTimeout: 12000,
      reconnectPeriod: 0,
      ca,
      cert,
      key,
      rejectUnauthorized: true
    });

    const timeout = setTimeout(() => {
      client.end(true);
      reject(new Error("Timed out connecting to Lepro's secure light service."));
    }, 18000);

    client.once("error", error => {
      clearTimeout(timeout);
      client.end(true);
      reject(new Error("Could not connect to Lepro's secure light service: " + (error.message || "connection error")));
    });

    client.once("connect", () => {
      const payload = JSON.stringify({
        id: crypto.randomInt(0, 1000000000),
        t: Math.floor(Date.now() / 1000),
        d: on ? { d1: 1, d2: 2, d52: brightness, d50: `N01:P10001${color}F2100010019U3V3000640000E1;` } : { d1: 0 }
      });
      client.publish("le/" + deviceId + "/prp/set", payload, { qos: 0 }, error => {
        clearTimeout(timeout);
        client.end(true);
        if (error) reject(new Error("Lepro did not accept the power command."));
        else resolve();
      });
    });
  });
}

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Use POST." });
  }

  const email = typeof req.body?.email === "string" ? req.body.email.trim() : "";
  const password = typeof req.body?.password === "string" ? req.body.password : "";
  const deviceId = typeof req.body?.deviceId === "string" ? req.body.deviceId : "";
  const on = req.body?.on;
  const brightnessInput = Number(req.body?.brightness ?? 750);
  const brightness = Number.isFinite(brightnessInput) ? Math.max(1, Math.min(1000, Math.round(brightnessInput))) : 750;
  const rawColor = typeof req.body?.color === "string" ? req.body.color : "#FF7417";
  const color = /^#[0-9a-fA-F]{6}$/.test(rawColor) ? rawColor.slice(1).toUpperCase() : "FF7417";
  if (!email || !password || !deviceId || typeof on !== "boolean") {
    return res.status(400).json({ error: "Sign in and select your discovered Lepro strip first." });
  }
  if (!process.env.LEPRO_MQTT_CLIENT_KEY) {
    return res.status(503).json({ error: "The secure Lepro MQTT client key has not been configured in Vercel yet." });
  }

  try {
    const stamp = String(Math.floor(Date.now() / 1000));
    const regionResult = await getJson("https://api-iot.lepro.com/user/region", {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "Platform": "2",
        "Timestamp": stamp,
        "Language": "en",
        "Slanguage": "en",
        "User-Agent": "LE/1.0.9.202 (Lepro Control Web)"
      },
      body: new URLSearchParams({ account: email, timestamp: stamp })
    });
    const apiHost = regionResult.data?.data?.apiHost;
    const region = Object.keys(REGIONS).find(key => REGIONS[key] === apiHost) || "eu";
    const host = REGIONS[region];
    const timestamp = String(Math.floor(Date.now() / 1000));
    const mac = "02:" + crypto.createHash("md5").update(email).digest("hex").slice(0, 10).match(/.{2}/g).join(":");

    const login = await getJson("https://" + host + "/user/login", {
      method: "POST",
      headers: headers(host, timestamp),
      body: JSON.stringify({ platform: "2", account: email, password, mac, timestamp, language: "en", fcmToken: "" })
    });
    const token = login.data?.data?.token;
    if (!login.response.ok || login.data?.code !== 0 || !token) {
      return res.status(401).json({ error: login.data?.msg || "Lepro sign-in failed. Please sign in again." });
    }

    const authHeaders = () => {
      const ts = String(Math.floor(Date.now() / 1000));
      return { ...headers(host, ts), Authorization: "Bearer " + token, Timestamp: ts };
    };
    const profile = await getJson("https://" + host + "/user/profile", { headers: authHeaders() });
    const mqttInfo = profile.data?.data?.mqtt;
    if (!profile.response.ok || profile.data?.code !== 0 || !mqttInfo?.host || !mqttInfo?.port || !mqttInfo?.root || !mqttInfo?.cert) {
      return res.status(502).json({ error: "Lepro did not provide the secure light connection details." });
    }

    const [ca, cert] = await Promise.all([
      downloadPem(mqttInfo.root, authHeaders()),
      downloadPem(mqttInfo.cert, authHeaders())
    ]);
    await publishPower({
      host: mqttInfo.host,
      port: Number(mqttInfo.port),
      ca,
      cert,
      key: process.env.LEPRO_MQTT_CLIENT_KEY,
      deviceId,
      on, brightness, color
    });

    return res.status(200).json({ ok: true, on, message: on ? "Light command sent to Lepro." : "Power-off command sent to Lepro." });
  } catch (error) {
    return res.status(502).json({ error: error.message || "Could not send the Lepro power command." });
  }
};
