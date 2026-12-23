// Cloudflare Pages Function: GET/POST /api/room/sync
// Enables real-time cross-phone synchronization across public Internet using Cloudflare KV (free tier: 100k reads/day).
// Requires KV namespace bound to variable name SHENGHU_ROOMS in Cloudflare Pages Settings -> Bindings.
// Gracefully reports { ok: true, kvEnabled: false } if KV is not yet bound (falls back to local mode cleanly).

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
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
  const env = context.env || {};
  const kv = env.SHENGHU_ROOMS;
  const url = new URL(context.request.url);
  if (!kv || typeof kv.get !== "function") {
    return jresp({ ok: true, kvEnabled: false, reason: "KV binding SHENGHU_ROOMS not configured" });
  }
  if (url.searchParams.get("probe") === "1") {
    return jresp({ ok: true, kvEnabled: true });
  }

  if (url.searchParams.get("grid") === "1") {
    try {
      const idxRaw = await kv.get("__grid_index__");
      const codes = idxRaw ? JSON.parse(idxRaw) : [];
      const rooms = [];
      for (const c of (Array.isArray(codes) ? codes.slice(0, 20) : [])) {
        const rRaw = await kv.get("room:" + c);
        if (rRaw) {
          try { rooms.push(JSON.parse(rRaw)); } catch (e) {}
        }
      }
      rooms.sort((a, b) => {
        const pa = (a.dispatch && a.dispatch.active) ? 0 : ((a.autoCall && a.autoCall.active) ? 1 : 2);
        const pb = (b.dispatch && b.dispatch.active) ? 0 : ((b.autoCall && b.autoCall.active) ? 1 : 2);
        if (pa !== pb) return pa - pb;
        return (b.version || 0) - (a.version || 0);
      });
      return jresp({ ok: true, kvEnabled: true, rooms });
    } catch (e) {
      return jresp({ ok: false, kvEnabled: true, error: e.message || "KV read error" }, 500);
    }
  }

  const code = String(url.searchParams.get("code") || "").replace(/\D/g, "").slice(0, 6);
  if (code.length !== 6) {
    return jresp({ ok: false, kvEnabled: true, error: "需要6位数字绑定码" }, 400);
  }
  try {
    const raw = await kv.get("room:" + code);
    if (!raw) return jresp({ ok: false, kvEnabled: true, notFound: true, error: "云端暂未找到该绑定码房间" }, 404);
    return jresp({ ok: true, kvEnabled: true, room: JSON.parse(raw) });
  } catch (e) {
    return jresp({ ok: false, kvEnabled: true, error: e.message || "读取失败" }, 500);
  }
}

export async function onRequestPost(context) {
  const env = context.env || {};
  const kv = env.SHENGHU_ROOMS;
  if (!kv || typeof kv.put !== "function") {
    return jresp({ ok: true, kvEnabled: false });
  }

  let body;
  try {
    body = await context.request.json();
  } catch (e) {
    return jresp({ ok: false, kvEnabled: true, error: "Invalid JSON" }, 400);
  }

  const code = String(body.code || (body.room && body.room.code) || "").replace(/\D/g, "").slice(0, 6);
  const room = body.room;
  if (code.length !== 6 || !room || typeof room !== "object") {
    return jresp({ ok: false, kvEnabled: true, error: "缺少有效房间数据或6位码" }, 400);
  }

  try {
    // Merge guard: prevent stale client from accidentally overwriting a strictly newer version unless forceReset
    const existingRaw = await kv.get("room:" + code);
    if (existingRaw && !body.forceReset) {
      try {
        const ex = JSON.parse(existingRaw);
        if ((ex.version || 0) > (room.version || 0)) {
          return jresp({ ok: true, kvEnabled: true, merged: true, room: ex });
        }
      } catch (e) {}
    }

    const serialized = JSON.stringify(room);
    if (serialized.length > 200 * 1024) {
      return jresp({ ok: false, kvEnabled: true, error: "房间状态体积超限" }, 413);
    }

    await kv.put("room:" + code, serialized, { expirationTtl: 604800 }); // 7 days

    // Maintain lightweight grid room index
    const idxRaw = await kv.get("__grid_index__");
    let codes = [];
    try { codes = idxRaw ? JSON.parse(idxRaw) : []; } catch (e) { codes = []; }
    if (!Array.isArray(codes)) codes = [];
    codes = [code, ...codes.filter(c => c !== code)].slice(0, 25);
    await kv.put("__grid_index__", JSON.stringify(codes), { expirationTtl: 604800 });

    return jresp({ ok: true, kvEnabled: true, room });
  } catch (e) {
    return jresp({ ok: false, kvEnabled: true, error: e.message || "写入失败" }, 500);
  }
}

export async function onRequest(context) {
  if (context.request.method === "OPTIONS") return onRequestOptions();
  if (context.request.method === "GET") return onRequestGet(context);
  if (context.request.method === "POST") return onRequestPost(context);
  return jresp({ ok: false, error: "Method Not Allowed" }, 405);
}
