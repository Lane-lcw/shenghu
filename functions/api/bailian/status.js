// EdgeOne Pages Edge Function: GET /api/bailian/status
// Checks whether the site owner configured DASHSCOPE_API_KEY in EdgeOne Console Environment Variables.
// Never exposes the API key to the browser!

function jsonResp(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type"
    }
  });
}

export async function onRequestOptions() {
  return new Response(null, {
    status: 204,
    headers: {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type"
    }
  });
}

export async function onRequestGet(context) {
  const env = context.env || {};
  const hasKey = Boolean((env.DASHSCOPE_API_KEY || "").trim());
  const model = (env.DASHSCOPE_MODEL || "qwen-audio-3.1-tts-flash").trim();
  return jsonResp({ ok: true, enabled: hasKey, provider: "bailian", model });
}

export async function onRequest(context) {
  if (context.request.method === "OPTIONS") return onRequestOptions();
  return onRequestGet(context);
}
