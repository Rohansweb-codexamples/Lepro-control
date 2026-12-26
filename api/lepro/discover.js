const crypto = require("node:crypto");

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
  const response = await fetch(url, {
    ...options,
    signal: AbortSignal.timeout(15000)
  });
  const raw = await response.text();
  let data;
  try { data = JSON.parse(raw); }
  catch { throw new Error("Lepro returned an unexpected response."); }
  return { response, data };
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
  if (!email || !password) return res.status(400).json({ error: "Enter your Lepro email and password." });
  if (email.length > 254 || password.length > 512) return res.status(400).json({ error: "The supplied details are too long." });

  try {
    const regionStamp = String(Math.floor(Date.now() / 1000));
    const regionResult = await getJson("https://api-iot.lepro.com/user/region", {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "Platform": "2",
        "Timestamp": regionStamp,
        "Language": "en",
        "Slanguage": "en",
        "User-Agent": "LE/1.0.9.202 (Lepro Control Web)"
      },
      body: new URLSearchParams({ account: email, timestamp: regionStamp })
    });

    const apiHost = regionResult.data?.data?.apiHost;
    const region = Object.keys(REGIONS).find(key => REGIONS[key] === apiHost) || "eu";
    const host = REGIONS[region];
    const timestamp = String(Math.floor(Date.now() / 1000));
    const mac = "02:" + crypto.createHash("md5").update(email).digest("hex").slice(0, 10).match(/.{2}/g).join(":");

    const loginResult = await getJson("https://" + host + "/user/login", {
      method: "POST",
      headers: headers(host, timestamp),
      body: JSON.stringify({
        platform: "2",
        account: email,
        password,
        mac,
        timestamp,
        language: "en",
        fcmToken: ""
      })
    });

    if (!loginResult.response.ok || loginResult.data?.code !== 0 || !loginResult.data?.data?.token) {
      return res.status(401).json({ error: loginResult.data?.msg || "Lepro sign-in failed. Check your details and try again." });
    }

    const token = loginResult.data.data.token;
    const authHeaders = () => {
      const ts = String(Math.floor(Date.now() / 1000));
      return { ...headers(host, ts), Authorization: "Bearer " + token, Timestamp: ts };
    };

    const profileResult = await getJson("https://" + host + "/user/profile", {
      headers: authHeaders()
    });
    if (!profileResult.response.ok || profileResult.data?.code !== 0) {
      return res.status(502).json({ error: "Signed in, but Lepro did not return your account profile." });
    }

    const familyResult = await getJson("https://" + host + "/family/list/timestamp/" + Math.floor(Date.now() / 1000), {
      headers: authHeaders()
    });
    const familyId = familyResult.data?.data?.list?.[0]?.fid;
    if (!familyResult.response.ok || !familyId) {
      return res.status(502).json({ error: "Signed in, but no Lepro home/family was found." });
    }

    const deviceResult = await getJson(
      "https://" + host + "/v3/device/list/fid/" + encodeURIComponent(familyId) + "/timestamp/" + Math.floor(Date.now() / 1000),
      { headers: authHeaders() }
    );
    if (!deviceResult.response.ok || deviceResult.data?.code !== 0) {
      return res.status(502).json({ error: deviceResult.data?.msg || "Lepro could not return the device list." });
    }

    const devices = (deviceResult.data?.data?.list || []).map(device => ({
      id: String(device.did || ""),
      name: device.name || device.deviceName || device.alias || "Lepro light",
      model: device.model || device.productName || device.series || "Model not identified",
      series: device.series || "",
      online: device.online ?? null,
      firmware: device.firmware || device.version || ""
    }));

    return res.status(200).json({
      ok: true,
      region,
      devices,
      mqttAvailable: Boolean(profileResult.data?.data?.mqtt),
      message: devices.length
        ? "Lepro sign-in and device discovery succeeded. No light commands have been sent."
        : "Lepro sign-in succeeded, but the account returned no devices."
    });
  } catch (error) {
    return res.status(502).json({
      error: error.name === "TimeoutError"
        ? "Lepro took too long to respond. Please try again."
        : "Could not complete Lepro account discovery. Please try again."
    });
  }
};
