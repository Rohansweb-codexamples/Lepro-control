const crypto = require("node:crypto");

const SECRET = "23x17ahWarFH6w29";
const REGIONS = ["https://iotx-eu.meross.com","https://iotx-us.meross.com","https://iotx-ap.meross.com"];

function signedPayload(params) {
  const timestamp = Date.now();
  const nonce = crypto.randomBytes(8).toString("hex");
  const encoded = Buffer.from(JSON.stringify(params)).toString("base64");
  const sign = crypto.createHash("md5").update(SECRET + timestamp + nonce + encoded).digest("hex");
  return { params: encoded, sign, timestamp, nonce };
}

async function merossPost(base, path, params, token) {
  const response = await fetch(base + path, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Authorization": token ? "Basic " + token : "Basic",
      "AppVersion": "0.0.0",
      "AppType": "MerossIOT",
      "AppLanguage": "EN",
      "vender": "meross",
      "User-Agent": "LeproHome/1.0",
    },
    body: JSON.stringify(signedPayload(params)),
    signal: AbortSignal.timeout(15000)
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error("Meross server returned HTTP " + response.status);
  return body;
}

function apiData(body) {
  if (body.apiStatus !== 0) {
    const error = new Error(body.info || "Meross rejected the request (code " + body.apiStatus + ").");
    error.apiStatus = body.apiStatus;
    error.data = body.data;
    throw error;
  }
  return body.data || {};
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
  const mfaCode = typeof req.body?.mfaCode === "string" ? req.body.mfaCode.trim() : "";
  if (!email || !password) return res.status(400).json({ error: "Enter your Meross email and password." });
  if (email.length > 254 || password.length > 512) return res.status(400).json({ error: "The supplied details are too long." });

  const loginParams = {
    email,
    password: crypto.createHash("md5").update(password).digest("hex"),
    accountCountryCode: "gb",
    encryption: 1,
    agree: 0,
    mobileInfo: { deviceModel: "Web", mobileOsVersion: "1", mobileOs: "Web", uuid: crypto.randomUUID(), carrier: "" }
  };
  if (mfaCode) loginParams.mfaCode = mfaCode;

  let lastError;
  for (const base of REGIONS) {
    try {
      const loginBody = await merossPost(base, "/v1/Auth/signIn", loginParams);
      const creds = apiData(loginBody);
      if (!creds.token) throw new Error("Meross sign-in response did not include an account token.");
      const domain = creds.domain ? (String(creds.domain).startsWith("http") ? String(creds.domain) : "https://" + creds.domain) : base;
      const listBody = await merossPost(domain, "/v1/Device/devList", {}, creds.token);
      const rawDevices = apiData(listBody);
      const list = Array.isArray(rawDevices) ? rawDevices : (rawDevices.devices || rawDevices.list || []);
      const devices = list.map(d => ({
        id: String(d.uuid || d.devId || d.deviceId || ""),
        name: d.devName || d.dev_name || d.name || d.deviceName || "Meross device",
        model: d.deviceType || d.type || d.subType || d.model || "Model not reported",
        online: String(d.online_status || d.onlineStatus || "").toUpperCase() === "ONLINE" ? true :
          String(d.online_status || d.onlineStatus || "").toUpperCase() === "OFFLINE" ? false : null,
        hardware: d.hardwareVersion || d.hwVersion || "",
        firmware: d.firmwareVersion || d.fwVersion || ""
      }));
      return res.status(200).json({
        ok: true,
        email: creds.email || email,
        devices,
        message: devices.length ? "Meross account connected. Found " + devices.length + " device(s)." : "Meross account connected, but no devices were returned."
      });
    } catch (error) {
      lastError = error;
      if (error.data?.domain && error.apiStatus) {
        const redirected = String(error.data.domain).startsWith("http") ? String(error.data.domain) : "https://" + error.data.domain;
        try {
          const loginBody = await merossPost(redirected, "/v1/Auth/signIn", loginParams);
          const creds = apiData(loginBody);
          const domain = creds.domain ? (String(creds.domain).startsWith("http") ? creds.domain : "https://" + creds.domain) : redirected;
          const listBody = await merossPost(domain, "/v1/Device/devList", {}, creds.token);
          const rawDevices = apiData(listBody);
          const list = Array.isArray(rawDevices) ? rawDevices : (rawDevices.devices || rawDevices.list || []);
          return res.status(200).json({ ok:true, email:creds.email||email, devices:list.map(d=>({id:String(d.uuid||d.devId||""),name:d.devName||d.dev_name||d.name||"Meross device",model:d.deviceType||d.type||d.model||"Model not reported",online:String(d.online_status||"").toUpperCase()==="ONLINE"})), message:"Meross account connected." });
        } catch (retryError) { lastError = retryError; }
      }
      if (error.apiStatus === 5001 || /mfa|multi.factor|verification/i.test(error.message)) {
        return res.status(401).json({ error: "Meross requires an MFA verification code. Enter the current code from your authenticator and try again.", mfaRequired: true });
      }
    }
  }
  return res.status(502).json({ error: lastError?.message || "Could not connect to the Meross account. Check your details and try again." });
};
