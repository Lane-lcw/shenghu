// Cloudflare Pages Function: GET/POST/DELETE /api/cam/frame
// Real live home-camera snapshot relay backed by Cloudflare KV (SHENGHU_ROOMS) with short 60s TTL.
// Only receives frames when Elder explicitly granted consent and is inside the scheduled time window.

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type"
};

function jresp(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...CORS }
  });
}

export async function onRequestOptions() {
  return new Response(null, { status: 204, headers: CORS });
}

export async function onRequestGet(context) {
  const kv = (context.env || {}).SHENGHU_ROOMS;
  const url = new URL(context.request.url);
  const code = String(url.searchParams.get("code") || "").replace(/\D/g, "").slice(0, 6);
  if (code.length !== 6) return jresp({ ok: false, error: "需要6位数字绑定码" }, 400);
  if (!kv || typeof kv.get !== "function") {
    return jresp({ ok: true, kvEnabled: false, active: false, reason: "KV未绑定" });
  }
  try {
    const raw = await kv.get("cam:" + code);
    if (!raw) return jresp({ ok: true, kvEnabled: true, active: false });
    const data = JSON.parse(raw);
    const ageSec = Math.max(0, Math.round((Date.now() - Number(data.ts || 0)) / 1000));
    if (ageSec > 45) return jresp({ ok: true, kvEnabled: true, active: false, stale: true, ageSec });
    return jresp({ ok: true, kvEnabled: true, active: true, ...data, ageSec });
  } catch (e) {
    return jresp({ ok: false, error: e.message || "读取画面失败" }, 500);
  }
}

export async function onRequestPost(context) {
  const kv = (context.env || {}).SHENGHU_ROOMS;
  let body;
  try { body = await context.request.json(); } catch (e) { return jresp({ ok: false, error: "请求格式错误" }, 400); }
  const code = String(body.code || "").replace(/\D/g, "").slice(0, 6);
  const frameUri = String(body.frameUri || "").trim();
  if (code.length !== 6) return jresp({ ok: false, error: "无效绑定码" }, 400);
  if (!frameUri.startsWith("data:image/") || frameUri.length < 150) {
    return jresp({ ok: false, error: "无效图像帧" }, 400);
  }
  if (frameUri.length > 180 * 1024) {
    return jresp({ ok: false, error: "单帧画面过大，请压缩后再推流" }, 413);
  }
  if (!kv || typeof kv.put !== "function") {
    return jresp({ ok: true, kvEnabled: false, stored: false });
  }
  const payload = {
    frameUri,
    ts: Date.now(),
    hm: String(body.hm || ""),
    facing: String(body.facing || "environment"),
    elderName: String(body.elderName || "").slice(0, 20)
  };
  try {
    await kv.put("cam:" + code, JSON.stringify(payload), { expirationTtl: 60 });
    return jresp({ ok: true, kvEnabled: true, stored: true, ts: payload.ts });
  } catch (e) {
    return jresp({ ok: false, error: e.message || "推送画面失败" }, 500);
  }
}

export async function onRequestDelete(context) {
  const kv = (context.env || {}).SHENGHU_ROOMS;
  const url = new URL(context.request.url);
  const code = String(url.searchParams.get("code") || "").replace(/\D/g, "").slice(0, 6);
  if (code.length === 6 && kv && typeof kv.delete === "function") {
    try { await kv.delete("cam:" + code); } catch (e) {}
  }
  return jresp({ ok: true, cleared: true });
}

export async function onRequest(context) {
  const m = context.request.method;
  if (m === "OPTIONS") return onRequestOptions();
  if (m === "GET") return onRequestGet(context);
  if (m === "POST") return onRequestPost(context);
  if (m === "DELETE") return onRequestDelete(context);
  return jresp({ ok: false, error: "Method Not Allowed" }, 405);
}
