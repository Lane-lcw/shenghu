// Serverless Edge Function: POST /api/bailian/scan-fraud
// Analyzes suspicious WeChat screenshots / health-product flyers / SMS photos using qwen3-vl-plus (1M free quota).
// Zero image retention on server.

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

const FRAUD_PROMPT = `你是中国公安反诈中心风格的“涉老反诈图像核验助手”，专门帮独居老人识别微信截图、短信截图、保健品传单、领鸡蛋海报、虚假公检法/医保冻结/百万保障扣费/AI冒充亲友借钱图片。
请严格仅输出纯 JSON（不要 markdown 代码块），格式：
{
  "readable": true,
  "rejectType": "ok | irrelevant | wrong_module | blurry",
  "detectedSubject": "若非截图/通知/传单，用2~8个字说明图中实际内容（如：风景照/宠物/自拍/桌面水杯/正规药品盒/化验单/血压计）；正常核验图填空",
  "suggestedTab": "none | med | lab | vitals",
  "reason": "",
  "riskScore": 85,
  "level": "danger | warn | safe",
  "scamType": "一句话诈骗类型（如：冒充医保冻结+屏幕共享诈骗 / 神效保健品诱骗停药 / 正规社区公益通知）",
  "redFlags": ["具体破绽1（如：要求下载会议软件共享屏幕）", "具体破绽2（如：宣称停服降压药包根治）"],
  "plainWarning": "用温和亲切的大白话，2句话直接劝阻或宽慰（<=70字）",
  "advice": "给老人与子女的具体处置建议（1句话）"
}
规则：
1. 【严格相关性判断】本入口仅用于核验聊天截图、短信、广告传单、二维码海报、缴费/中奖/通知页面或涉嫌虚假宣传的保健品海报！
   - 若图片只是普通生活照（风景、人物自拍、宠物、食物、水杯、桌面等，不含任何可疑通知、聊天文字、广告或二维码），严禁判为 safe！必须返回 readable:false, rejectType:"irrelevant", detectedSubject:"实际内容(2~8字)", suggestedTab:"none", reason:"这张图是普通生活画面，不含聊天记录、短信或广告传单"。
   - 若图片是正规药盒包装（印有国药准字且非夸张保健品传单） -> readable:false, rejectType:"wrong_module", detectedSubject:"正规药品包装盒", suggestedTab:"med"。
   - 若图片是医院化验单/体检单 -> readable:false, rejectType:"wrong_module", detectedSubject:"医院化验单", suggestedTab:"lab"。
   - 若图片是电子血压计/血糖仪屏幕 -> readable:false, rejectType:"wrong_module", detectedSubject:"电子血压计/血糖仪", suggestedTab:"vitals"。
   - 若图片严重模糊看不清文字 -> readable:false, rejectType:"blurry", detectedSubject:"模糊画面", suggestedTab:"none"。
2. 若图片出现转账、汇款、安全账户、屏幕共享、百万保障扣费、验证码、免费领鸡蛋配高价保健品、宣称包根治慢病停药，riskScore 必须 >= 75 且 level 为 "danger"。
3. 仅当图片确实是正规公益/社区/官方通知（含清晰通知文本且无收费转账套路）时，才返回 readable:true, rejectType:"ok", riskScore <= 25, level:"safe"。`;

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
  const imageDataUri = String(body.imageDataUri || "").trim();
  if (!imageDataUri.startsWith("data:image/") || imageDataUri.length < 200) {
    return jresp({ ok: false, error: "请上传有效的截图或传单照片" }, 400);
  }
  if (imageDataUri.length > 5 * 1024 * 1024) {
    return jresp({ ok: false, error: "图片过大" }, 413);
  }

  const endpoint = (env.DASHSCOPE_BASE_URL || "https://dashscope.aliyuncs.com").replace(/\/+$/, "") + "/compatible-mode/v1/chat/completions";
  const models = [(env.DASHSCOPE_VL_MODEL || "").trim(), "qwen3-vl-plus", "qwen-vl-plus", "qwen-vl-ocr"].filter((v, i, a) => v && a.indexOf(v) === i);

  const errs = [];
  for (const model of models) {
    try {
      const isOcr = model === "qwen-vl-ocr";
      const payload = isOcr
        ? { model, max_tokens: 700, messages: [{ role: "user", content: [{ type: "image_url", image_url: { url: imageDataUri } }, { type: "text", text: "请提取图中全部可见文字。" }] }] }
        : {
            model,
            enable_thinking: false,
            temperature: 0.1,
            max_tokens: 700,
            messages: [
              { role: "system", content: FRAUD_PROMPT },
              { role: "user", content: [{ type: "image_url", image_url: { url: imageDataUri } }, { type: "text", text: "请严格核验这张图片是否存在涉老诈骗或保健品虚假宣传风险，严格输出纯 JSON。" }] }
            ]
          };
      const resp = await fetch(endpoint, {
        method: "POST",
        headers: { "Authorization": `Bearer ${apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        const msg = String(data?.error?.message || data?.message || `HTTP ${resp.status}`);
        errs.push(`${model}: ${msg}`);
        if (/InvalidApiKey|Unauthorized|Authentication/i.test(msg)) return jresp({ ok: false, error: msg }, 401);
        continue;
      }
      const c = data?.choices?.[0]?.message?.content;
      const textOut = Array.isArray(c) ? c.map(x => typeof x === "string" ? x : (x?.text || "")).join("\n") : String(c || "");
      if (isOcr) return jresp({ ok: true, model, mode: "ocr_raw", rawText: textOut.slice(0, 1500) });
      const parsed = parseJsonLoose(textOut);
      if (parsed && typeof parsed === "object") {
        const rej = ["ok", "irrelevant", "wrong_module", "blurry"].includes(parsed.rejectType)
          ? parsed.rejectType
          : (parsed.readable !== false ? "ok" : "irrelevant");
        const sug = ["none", "med", "fraud", "lab", "vitals"].includes(parsed.suggestedTab) ? parsed.suggestedTab : "none";
        return jresp({
          ok: true,
          model,
          mode: "structured",
          readable: parsed.readable !== false && rej === "ok",
          rejectType: rej,
          detectedSubject: String(parsed.detectedSubject || "").slice(0, 24),
          suggestedTab: sug,
          reason: String(parsed.reason || ""),
          riskScore: Math.max(0, Math.min(99, Number(parsed.riskScore ?? 50))),
          level: ["danger", "warn", "safe"].includes(parsed.level) ? parsed.level : "warn",
          scamType: String(parsed.scamType || "风险待核实"),
          redFlags: Array.isArray(parsed.redFlags) ? parsed.redFlags.slice(0, 6).map(String) : [],
          plainWarning: String(parsed.plainWarning || ""),
          advice: String(parsed.advice || "凡涉及转账汇款，务必先电话向子女当面核实。")
        });
      }
      errs.push(`${model}: 解析失败`);
    } catch (e) {
      errs.push(`${model}: ${e.message || "异常"}`);
    }
  }
  return jresp({ ok: false, error: errs.slice(-2).join(" | ") || "图像反诈识别失败" }, 502);
}

export async function onRequest(context) {
  if (context.request.method === "OPTIONS") return onRequestOptions();
  if (context.request.method === "POST") return onRequestPost(context);
  return jresp({ ok: false, error: "Method Not Allowed" }, 405);
}
