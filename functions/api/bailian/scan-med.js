// Serverless Edge Function: POST /api/bailian/scan-med
// Works identically on Cloudflare Pages Functions (/functions/api/bailian/scan-med.js)
// and Tencent Cloud EdgeOne Pages (/edge-functions/api/bailian/scan-med.js).
// Uses owner's env.DASHSCOPE_API_KEY with qwen3-vl-plus (1M free quota) + qwen-vl-ocr fallback.
// Zero image retention; strict anti-hallucination OCR-only structured extraction.

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type"
};

function jsonResp(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...CORS_HEADERS
    }
  });
}

export async function onRequestOptions() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

const SYSTEM_PROMPT = `你是严谨的“中国国家药监局药盒文字核验助手”。你只能忠实读取图片中肉眼清晰可见的印刷文字，绝不允许编造、猜测或自由开具处方！
请严格只输出纯 JSON（不要输出 markdown 代码块或额外解释），格式如下：
{
  "readable": true,
  "rejectType": "ok | irrelevant | wrong_module | blurry",
  "detectedSubject": "若非药盒，用2~8个字说出图中实际物体（如：风景照/宠物猫/自拍/医院化验单/电子血压计/微信聊天截图）；正常药盒填空字符串",
  "suggestedTab": "none | lab | vitals | fraud",
  "reason": "",
  "items": [
    {
      "name": "药品通用名（如：苯磺酸氨氯地平片、布洛芬缓释胶囊、999感冒灵颗粒；看不清填空字符串）",
      "brandName": "商品名或品牌（如：络活喜、芬必得，无则空）",
      "approvalNo": "批准文号（如：国药准字H20051289 / 国食健注G20200123 / 无）",
      "category": "rx | otc | health_product | unknown",
      "spec": "规格（如：5mg*14片 / 0.3g*20粒，看不清填未知）",
      "ingredients": ["提取可见的主要有效化学/中药成分，如：对乙酰氨基酚", "布洛芬", "氨氯地平"],
      "expiryDate": "有效期至 YYYY-MM 或 YYYY-MM-DD（如未拍到有效期侧面则填空字符串）",
      "whenToTake": "大白话什么时候吃（如：每天早饭后 / 疼的时候吃，盒上没写则写：请看盒内说明书或遵医嘱）",
      "howMuch": "大白话一次吃多少（如：一次1片，一天1次；盒上没写则写：请以医生处方或盒内说明书为准）",
      "dontDo": "最关键的一句禁忌提醒（如：服药期间严禁饮酒、切勿掰开嚼碎、勿与同类感冒药同服）"
    }
  ]
}
严守规则：
1. 若图片不是药盒/药瓶/说明书/保健品盒，必须返回 readable:false、items:[]，并准确填写 rejectType、detectedSubject 和 suggestedTab：
   - 拍到医院化验单/体检单 -> rejectType:"wrong_module", detectedSubject:"医院化验单/体检单", suggestedTab:"lab"
   - 拍到电子血压计/血糖仪屏幕 -> rejectType:"wrong_module", detectedSubject:"电子血压计/血糖仪", suggestedTab:"vitals"
   - 拍到微信聊天/短信截图/防骗宣传单 -> rejectType:"wrong_module", detectedSubject:"短信或聊天截图", suggestedTab:"fraud"
   - 拍到风景、人物自拍、宠物、食物、日常物品、纯色等完全无关图 -> rejectType:"irrelevant", detectedSubject:"实际看到的物体(2~8字)", suggestedTab:"none", reason:"这张图不是药盒，请对准药盒正面重新拍摄"
   - 确实是药盒但严重模糊/遮挡/反光无法辨认药名 -> rejectType:"blurry", detectedSubject:"模糊药盒", suggestedTab:"none"
2. 若一张图里同时摆了多盒药，请把每一盒分别放入 items 数组（最多 6 盒），方便系统交叉查重与 DDI 联用冲突检测。
3. 若盒子印有“蓝帽子/保健食品/国食健注/卫食健字/压片糖果/固体饮料/食字号”且没有“国药准字”，category 必须设为 "health_product"。
4. 若完全没看到批准文号且像三无/偏方产品，category 设为 "unknown"。
5. 对 expiryDate 只填肉眼确切看到的“有效期至/失效期/EXP”，切勿把生产日期当成有效期！`;

function extractJsonBlock(rawText) {
  const s = String(rawText || "").trim();
  if (!s) return null;
  const cleaned = s.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
  try {
    return JSON.parse(cleaned);
  } catch (e) {
    const m = cleaned.match(/\{[\s\S]*\}/);
    if (m) {
      try { return JSON.parse(m[0]); } catch (e2) {}
    }
  }
  return null;
}

export async function onRequestPost(context) {
  const env = context.env || {};
  const apiKey = (env.DASHSCOPE_API_KEY || "").trim();
  if (!apiKey) {
    return jsonResp({ ok: false, error: "站长尚未配置 DASHSCOPE_API_KEY 环境变量" }, 503);
  }

  let body;
  try {
    body = await context.request.json();
  } catch (e) {
    return jsonResp({ ok: false, error: "请求体格式错误" }, 400);
  }

  const imageDataUri = String(body.imageDataUri || "").trim();
  if (!imageDataUri.startsWith("data:image/") || imageDataUri.length < 200) {
    return jsonResp({ ok: false, error: "请上传有效的药盒照片" }, 400);
  }
  if (imageDataUri.length > 5 * 1024 * 1024) {
    return jsonResp({ ok: false, error: "图片过大，前端压缩后应小于 4MB" }, 413);
  }

  const baseUrl = (env.DASHSCOPE_BASE_URL || "https://dashscope.aliyuncs.com").replace(/\/+$/, "");
  const endpoint = baseUrl + "/compatible-mode/v1/chat/completions";
  const vlModels = [
    (env.DASHSCOPE_VL_MODEL || "").trim(),
    "qwen3-vl-plus",
    "qwen-vl-plus",
    "qwen-vl-ocr"
  ].filter((v, i, arr) => v && arr.indexOf(v) === i);

  const errLog = [];
  for (const model of vlModels) {
    try {
      const isOcrOnly = model === "qwen-vl-ocr";
      const payload = isOcrOnly
        ? {
            model,
            max_tokens: 800,
            messages: [
              {
                role: "user",
                content: [
                  { type: "image_url", image_url: { url: imageDataUri } },
                  { type: "text", text: "请提取图中药盒上的全部可见印刷文字（包括药名、国药准字/批准文号、规格、成分、用法用量、有效期至）。" }
                ]
              }
            ]
          }
        : {
            model,
            enable_thinking: false,
            temperature: 0.1,
            max_tokens: 950,
            messages: [
              { role: "system", content: SYSTEM_PROMPT },
              {
                role: "user",
                content: [
                  { type: "image_url", image_url: { url: imageDataUri } },
                  { type: "text", text: "请仔细核验图中药盒（如有多盒请逐一列出），仅提取肉眼可见的印刷信息，严格输出 JSON。" }
                ]
              }
            ]
          };

      const resp = await fetch(endpoint, {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${apiKey}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify(payload)
      });

      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        const msg = String(data?.error?.message || data?.message || data?.code || `HTTP ${resp.status}`);
        errLog.push(`${model}: ${msg}`);
        if (/InvalidApiKey|Unauthorized|Authentication/i.test(msg)) {
          return jsonResp({ ok: false, error: msg }, 401);
        }
        continue;
      }

      const content = data?.choices?.[0]?.message?.content;
      const textOut = Array.isArray(content)
        ? content.map(c => (typeof c === "string" ? c : (c?.text || ""))).join("\n")
        : String(content || "");

      if (isOcrOnly) {
        return jsonResp({ ok: true, model, mode: "ocr_raw", rawText: textOut.slice(0, 1800) });
      }

      const parsed = extractJsonBlock(textOut);
      if (parsed && typeof parsed === "object") {
        const rej = ["ok", "irrelevant", "wrong_module", "blurry"].includes(parsed.rejectType)
          ? parsed.rejectType
          : (parsed.readable ? "ok" : "irrelevant");
        const sug = ["none", "med", "fraud", "lab", "vitals"].includes(parsed.suggestedTab) ? parsed.suggestedTab : "none";
        return jsonResp({
          ok: true,
          model,
          mode: "structured",
          readable: Boolean(parsed.readable) && rej === "ok",
          rejectType: rej,
          detectedSubject: String(parsed.detectedSubject || "").slice(0, 24),
          suggestedTab: sug,
          reason: String(parsed.reason || ""),
          items: Array.isArray(parsed.items) ? parsed.items.slice(0, 6) : []
        });
      }
      errLog.push(`${model}: 返回格式无法解析`);
    } catch (e) {
      errLog.push(`${model}: ${e.message || "请求异常"}`);
    }
  }

  return jsonResp({ ok: false, error: errLog.slice(-2).join(" | ") || "药盒视觉识别失败" }, 502);
}

export async function onRequest(context) {
  if (context.request.method === "OPTIONS") return onRequestOptions();
  if (context.request.method === "POST") return onRequestPost(context);
  return jsonResp({ ok: false, error: "Method Not Allowed" }, 405);
}
