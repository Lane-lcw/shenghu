// EdgeOne Pages Edge Function: POST /api/bailian/speak
// Securely synthesizes cloned voice speech via Alibaba Cloud Bailian Qwen3-TTS-VC using owner's env.DASHSCOPE_API_KEY.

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

const LANG_MAP = {
  zh: "Chinese",
  en: "English",
  ja: "Japanese",
  ko: "Korean",
  yue: "Chinese",
  sc: "Chinese"
};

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
    return jsonResp({ ok: false, error: "站长尚未配置 DASHSCOPE_API_KEY" }, 503);
  }

  let body;
  try {
    body = await context.request.json();
  } catch (e) {
    return jsonResp({ ok: false, error: "请求体格式错误" }, 400);
  }

  // Quota protection: cap text length at 240 chars per synthesis call
  const text = String(body.text || "").trim().slice(0, 240);
  const mode = String(body.mode || "").trim().toLowerCase();
  const rawVoiceId = String(body.voiceId || "").trim();
  const isPreset = mode === "preset" || rawVoiceId === "default_warm_female" || /^(Serena|Cherry|Chelsie|Ethan)$/i.test(rawVoiceId);
  const voiceId = (rawVoiceId === "default_warm_female" || (!rawVoiceId && isPreset)) ? "Serena" : rawVoiceId;
  const model = isPreset
    ? String(body.model || env.DASHSCOPE_PRESET_TTS_MODEL || "qwen3-tts-flash").trim()
    : String(body.model || env.DASHSCOPE_MODEL || "qwen-audio-3.1-tts-flash").trim();
  const langKey = String(body.lang || "zh").trim();
  const languageType = LANG_MAP[langKey] || "Auto";

  if (!text || !voiceId) {
    return jsonResp({ ok: false, error: "缺少文本或 voiceId" }, 400);
  }

  const baseUrl = (env.DASHSCOPE_BASE_URL || "https://dashscope.aliyuncs.com").replace(/\/+$/, "");

  async function handleDashscopeResponse(resp) {
    const ct = (resp.headers.get("Content-Type") || "").toLowerCase();
    if (resp.ok && (ct.startsWith("audio/") || ct.includes("octet-stream"))) {
      return new Response(resp.body, {
        status: 200,
        headers: {
          "Content-Type": ct.startsWith("audio/") ? ct : "audio/mpeg",
          "Cache-Control": "private, max-age=3600",
          "Access-Control-Allow-Origin": "*"
        }
      });
    }
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      return { ok: false, status: resp.status, error: data?.message || data?.code || `HTTP ${resp.status}` };
    }
    const audioUrl = data?.output?.audio?.url;
    const audioB64 = data?.output?.audio?.data;
    if (audioUrl) {
      const audioRes = await fetch(audioUrl);
      if (!audioRes.ok) {
        return { ok: false, status: 502, error: "获取百炼音频流失败" };
      }
      const act = audioRes.headers.get("Content-Type") || "audio/wav";
      return new Response(audioRes.body, {
        status: 200,
        headers: {
          "Content-Type": act,
          "Cache-Control": "private, max-age=3600",
          "Access-Control-Allow-Origin": "*"
        }
      });
    }
    if (audioB64) {
      const bin = atob(audioB64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return new Response(bytes, {
        status: 200,
        headers: {
          "Content-Type": "audio/wav",
          "Cache-Control": "private, max-age=3600",
          "Access-Control-Allow-Origin": "*"
        }
      });
    }
    return { ok: false, status: 502, error: "百炼未返回音频数据" };
  }

  try {
    // 1. Primary multimodal-generation endpoint (supports qwen3-tts-flash preset Serena, qwen-audio-3.1-tts-*, qwen3-tts-vc-*)
    const primaryResp = await fetch(baseUrl + "/api/v1/services/aigc/multimodal-generation/generation", {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${apiKey}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        model,
        input: {
          text,
          voice: voiceId,
          language_type: languageType
        }
      })
    });
    const r1 = await handleDashscopeResponse(primaryResp);
    if (r1 instanceof Response) return r1;

    // 1b. Preset warm female voice fallbacks (qwen3-tts-flash REST endpoint / qwen-tts)
    if (isPreset && !/InvalidApiKey|Unauthorized|Authentication/i.test(String(r1.error || ""))) {
      const presetFallbacks = [
        {
          ep: baseUrl + "/api/v1/services/audio/tts/generation",
          payload: { model, input: { text }, parameters: { voice: voiceId, format: "wav", sample_rate: 24000 } }
        },
        {
          ep: baseUrl + "/api/v1/services/aigc/multimodal-generation/generation",
          payload: { model: "qwen-tts", input: { text, voice: voiceId, language_type: languageType } }
        }
      ];
      for (const fb of presetFallbacks) {
        const fbR = await fetch(fb.ep, {
          method: "POST",
          headers: { "Authorization": `Bearer ${apiKey}`, "Content-Type": "application/json" },
          body: JSON.stringify(fb.payload)
        });
        const parsed = await handleDashscopeResponse(fbR);
        if (parsed instanceof Response) return parsed;
      }
    }

    // 2. Fallback to SpeechSynthesizer endpoint for qwen-audio-3.1-* if primary endpoint reports mismatch
    if (model.startsWith("qwen-audio-3.1") && !/InvalidApiKey|Unauthorized|Authentication/i.test(String(r1.error || ""))) {
      const fbResp = await fetch(baseUrl + "/api/v1/services/audio/tts/SpeechSynthesizer", {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${apiKey}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          model,
          input: { text, voice: voiceId },
          parameters: { voice: voiceId, format: "mp3", sample_rate: 24000 }
        })
      });
      const r2 = await handleDashscopeResponse(fbResp);
      if (r2 instanceof Response) return r2;
      return jsonResp({ ok: false, error: r2.error || r1.error || "百炼合成失败" }, 502);
    }

    return jsonResp({ ok: false, error: r1.error || "百炼合成失败" }, 502);
  } catch (e) {
    return jsonResp({ ok: false, error: e.message || "合成请求异常" }, 502);
  }
}

export async function onRequest(context) {
  if (context.request.method === "OPTIONS") return onRequestOptions();
  if (context.request.method === "POST") return onRequestPost(context);
  return jsonResp({ ok: false, error: "Method Not Allowed" }, 405);
}
