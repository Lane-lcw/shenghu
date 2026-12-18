// EdgeOne Pages Edge Function: POST /api/bailian/enroll
// Securely calls Alibaba Cloud Bailian (DashScope) voice enrollment using owner's env.DASHSCOPE_API_KEY.
// Automatically tries both DashScope customization pipelines:
//   1. voice-enrollment + create_voice (for qwen-audio-3.1-tts-flash / qwen-audio-3.1-tts-next 1M free quota)
//   2. qwen-voice-enrollment + create (for qwen3-tts-vc-2026-01-22 HTTP base64 zero-shot cloning)

function jsonResp(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type"
    }
  });
}

export async function onRequestOptions() {
  return new Response(null, {
    status: 204,
    headers: {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type"
    }
  });
}

export async function onRequestPost(context) {
  const env = context.env || {};
  const apiKey = (env.DASHSCOPE_API_KEY || "").trim();
  if (!apiKey) {
    return jsonResp({ ok: false, error: "站长尚未在 EdgeOne 环境变量中配置 DASHSCOPE_API_KEY" }, 503);
  }

  let body;
  try {
    body = await context.request.json();
  } catch (e) {
    return jsonResp({ ok: false, error: "请求体格式错误" }, 400);
  }

  const audioDataUri = String(body.audioDataUri || "").trim();
  if (!audioDataUri.startsWith("data:audio/") || audioDataUri.length < 1000) {
    return jsonResp({ ok: false, error: "请提供有效的 5~15 秒录音音频" }, 400);
  }
  if (audioDataUri.length > 8 * 1024 * 1024) {
    return jsonResp({ ok: false, error: "录音文件过大，请控制在 15 秒以内" }, 413);
  }

  const rawAlpha = String(body.preferredName || "xiaobao").toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 6) || "xiaobao";
  const tsTag = Date.now().toString(36).slice(-4);
  const cleanPrefix = `${rawAlpha}${tsTag}`.slice(0, 10); // lowercase alnum only, <=10 chars
  const preferredName = `${rawAlpha}_${tsTag}`.slice(0, 16);
  const endpoint = (env.DASHSCOPE_BASE_URL || "https://dashscope.aliyuncs.com").replace(/\/+$/, "")
    + "/api/v1/services/audio/tts/customization";

  const attempts = [];
  const customModel = (env.DASHSCOPE_MODEL || "").trim();
  if (customModel) {
    if (customModel.startsWith("qwen-audio-3.1") || customModel.startsWith("cosyvoice")) {
      attempts.push({
        targetModel: customModel,
        payload: {
          model: "voice-enrollment",
          input: { action: "create_voice", target_model: customModel, prefix: cleanPrefix, audio: audioDataUri, language_hints: ["zh"] }
        }
      });
    } else {
      attempts.push({
        targetModel: customModel,
        payload: {
          model: "qwen-voice-enrollment",
          input: { action: "create", target_model: customModel, preferred_name: preferredName, audio: { data: audioDataUri } }
        }
      });
    }
  }

  // 1. Try user's 1M free-quota qwen-audio-3.1-tts-flash & qwen-audio-3.1-tts-next via voice-enrollment pipeline
  for (const m31 of ["qwen-audio-3.1-tts-flash", "qwen-audio-3.1-tts-next"]) {
    if (m31 === customModel) continue;
    attempts.push({
      targetModel: m31,
      payload: {
        model: "voice-enrollment",
        input: { action: "create_voice", target_model: m31, prefix: cleanPrefix, audio: audioDataUri, language_hints: ["zh"] }
      }
    });
  }

  // 2. Proven DashScope HTTP Base64 voice-cloning pipeline (qwen-voice-enrollment + qwen3-tts-vc-2026-01-22)
  for (const mvc of ["qwen3-tts-vc-2026-01-22", "qwen3-tts-vc-realtime-2026-01-15", "qwen3-tts-vc-realtime-2025-11-27"]) {
    if (mvc === customModel) continue;
    attempts.push({
      targetModel: mvc,
      payload: {
        model: "qwen-voice-enrollment",
        input: { action: "create", target_model: mvc, preferred_name: preferredName, audio: { data: audioDataUri } }
      }
    });
  }

  const errLog = [];
  for (const item of attempts) {
    try {
      const resp = await fetch(endpoint, {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${apiKey}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify(item.payload)
      });
      const data = await resp.json().catch(() => ({}));
      const voiceId = data?.output?.voice || data?.output?.voice_id || data?.voice || "";
      if (resp.ok && voiceId) {
        return jsonResp({ ok: true, voiceId, model: item.targetModel });
      }
      const msg = String(data?.message || data?.code || `HTTP ${resp.status}`);
      errLog.push(`${item.targetModel}: ${msg}`);
      // Stop immediately only on invalid API key / auth failure
      if (/InvalidApiKey|Unauthorized|Authentication|AccessDenied/i.test(msg)) {
        return jsonResp({ ok: false, error: msg }, 401);
      }
    } catch (e) {
      errLog.push(`${item.targetModel}: ${e.message || "网络异常"}`);
    }
  }

  return jsonResp({ ok: false, error: errLog.slice(-2).join(" | ") || "阿里云百炼音色创建失败" }, 502);
}

export async function onRequest(context) {
  if (context.request.method === "OPTIONS") return onRequestOptions();
  if (context.request.method === "POST") return onRequestPost(context);
  return jsonResp({ ok: false, error: "Method Not Allowed" }, 405);
}
