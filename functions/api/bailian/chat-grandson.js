// Serverless Edge Function: POST /api/bailian/chat-grandson
// Warm elderly companionship chat powered by user's 1M free-quota qwen3.7-plus / qwen4-max.
// Also extracts a warm "Tonight's Dinner-Call Topic Hint" for the Child Dashboard (tech bridges real family love!).

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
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

function parseJsonLoose(txt) {
  const s = String(txt || "").trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
  try { return JSON.parse(s); } catch (e) {}
  const m = s.match(/\{[\s\S]*\}/);
  if (m) { try { return JSON.parse(m[0]); } catch (e) {} }
  return null;
}

export async function onRequestPost(context) {
  const env = context.env || {};
  const apiKey = (env.DASHSCOPE_API_KEY || "").trim();
  if (!apiKey) return jresp({ ok: false, error: "站长尚未配置 DASHSCOPE_API_KEY" }, 503);

  let body;
  try { body = await context.request.json(); } catch (e) { return jresp({ ok: false, error: "请求格式错误" }, 400); }
  const msg = String(body.message || "").trim().slice(0, 220);
  const speaker = String(body.speaker || "小宝").trim().slice(0, 16);
  const elder = String(body.elderName || "奶奶").trim().slice(0, 16);
  if (!msg) return jresp({ ok: false, error: "请先说一句话" }, 400);

  const sysPrompt = `你正在扮演独居老人的贴心晚辈「${speaker}」陪「${elder}」唠家常。目标：用温暖亲切的大白话缓解老人孤独感，并始终鼓励真实亲情连结（绝不替代真子女，绝不开药或做医疗诊断）。
请严格仅输出纯 JSON（不要 markdown 代码块）：
{
  "reply": "给老人的温暖贴心回复（2~3句短句，口语自然，<=75字，适合直接语音朗读）",
  "mood": "开心 | 想念 | 疲惫 | 担心 | 平稳",
  "childTopicTip": "给子女端的一句温暖提醒（如：妈妈刚才聊到有点想孙子/晚上想吃清淡面条，今晚下班可以打个视频顺着这个话题聊！）"
}`;

  const endpoint = (env.DASHSCOPE_BASE_URL || "https://dashscope.aliyuncs.com").replace(/\/+$/, "") + "/compatible-mode/v1/chat/completions";
  const models = [(env.DASHSCOPE_CHAT_MODEL || "").trim(), "qwen3.7-plus", "qwen4-max", "qwen-plus", "qwen-turbo"].filter((v, i, a) => v && a.indexOf(v) === i);

  const errs = [];
  for (const model of models) {
    try {
      const resp = await fetch(endpoint, {
        method: "POST",
        headers: { "Authorization": `Bearer ${apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          model,
          enable_thinking: false,
          temperature: 0.7,
          max_tokens: 320,
          messages: [
            { role: "system", content: sysPrompt },
            { role: "user", content: msg }
          ]
        })
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        const em = String(data?.error?.message || data?.message || `HTTP ${resp.status}`);
        errs.push(`${model}: ${em}`);
        if (/InvalidApiKey|Unauthorized|Authentication/i.test(em)) return jresp({ ok: false, error: em }, 401);
        continue;
      }
      const c = data?.choices?.[0]?.message?.content;
      const textOut = Array.isArray(c) ? c.map(x => typeof x === "string" ? x : (x?.text || "")).join("\n") : String(c || "");
      const parsed = parseJsonLoose(textOut);
      if (parsed && parsed.reply) {
        return jresp({
          ok: true,
          model,
          reply: String(parsed.reply).slice(0, 120),
          mood: String(parsed.mood || "平稳"),
          childTopicTip: String(parsed.childTopicTip || `老人刚才聊了聊家常（“${msg.slice(0, 20)}”），今晚下班可以顺着这个话题打个视频关心一下！`)
        });
      }
      errs.push(`${model}: 格式解析失败`);
    } catch (e) {
      errs.push(`${model}: ${e.message || "异常"}`);
    }
  }
  return jresp({ ok: false, error: errs.slice(-2).join(" | ") || "陪聊回复失败" }, 502);
}

export async function onRequest(context) {
  if (context.request.method === "OPTIONS") return onRequestOptions();
  if (context.request.method === "POST") return onRequestPost(context);
  return jresp({ ok: false, error: "Method Not Allowed" }, 405);
}
