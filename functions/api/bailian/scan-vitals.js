// Serverless Edge Function: POST /api/bailian/scan-vitals
// Reads home digital blood pressure monitors (systolic/diastolic/pulse) or blood glucose meters via qwen3-vl-plus.
// Classifies strictly per Chinese Hypertension Guidelines; zero diagnosis or prescribing!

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

const VITALS_PROMPT = `你是严谨的“家用电子血压计/血糖仪屏幕读数识别助手”。请只忠实读取图片中电子屏幕上清晰可见的数字，严禁猜测或开药！
请严格仅输出纯 JSON（不要 markdown 代码块）：
{
  "readable": true,
  "rejectType": "ok | irrelevant | wrong_module | blurry",
  "detectedSubject": "若非血压计/血糖仪屏幕，用2~8个字说明图中实际物体（如：药盒/医院化验单/微信截图/风景照/自拍）；正常读数填空",
  "suggestedTab": "none | med | fraud | lab",
  "reason": "",
  "deviceType": "bp | glucose",
  "systolic": 138,
  "diastolic": 86,
  "pulse": 74,
  "glucose": null,
  "glucoseTiming": "空腹 | 餐后2小时 | 随机",
  "level": "normal | elevated | high | crisis",
  "plainSummary": "用温和亲切的大白话播报读数与安全提示（<=75字，严禁确诊、开药或调药；单次高压>=180或低压>=110时提醒静坐5分钟复测并联系子女医生，伴胸痛气短麻木等症状立即拨打120）"
}
判定标准（仅作家庭监测风险提示，不替代临床诊断）：
- 血压(bp)：高压>=180 或 低压>=110 -> "crisis"（显著升高，需复测并排查伴随症状）；高压>=140 或 低压>=90 -> "high"；高压>=120 或 低压>=80 -> "elevated"；其余 "normal"。
- 血糖(glucose)：>=16.7 或 <=3.9 -> "crisis"；空腹>=7.0 或餐后>=11.1 -> "high"；空腹>=6.1 -> "elevated"；其余 "normal"。
- 若不是血压计/血糖仪屏幕或数字模糊，必须返回 readable:false 并准确填写 rejectType、detectedSubject、suggestedTab：
  - 拍到药盒 -> rejectType:"wrong_module", detectedSubject:"药品包装盒", suggestedTab:"med"
  - 拍到医院化验单/体检单 -> rejectType:"wrong_module", detectedSubject:"医院化验单", suggestedTab:"lab"
  - 拍到微信聊天/短信/传单 -> rejectType:"wrong_module", detectedSubject:"聊天截图或传单", suggestedTab:"fraud"
  - 拍到风景、宠物、人像、食物、日常物品等无关图 -> rejectType:"irrelevant", detectedSubject:"实际内容(2~8字)", suggestedTab:"none", reason:"这张图不是血压计或血糖仪屏幕，请对准液晶屏重新拍摄"
  - 确实是仪器但反光模糊看不清数字 -> rejectType:"blurry", detectedSubject:"模糊屏幕", suggestedTab:"none", reason:"未看清电子屏幕数字，请避开反光对准屏幕重拍"`;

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
    return jresp({ ok: false, error: "请拍摄清晰的血压计或血糖仪屏幕照片" }, 400);
  }
  if (imageDataUri.length > 5 * 1024 * 1024) {
    return jresp({ ok: false, error: "图片过大" }, 413);
  }

  const endpoint = (env.DASHSCOPE_BASE_URL || "https://dashscope.aliyuncs.com").replace(/\/+$/, "") + "/compatible-mode/v1/chat/completions";
  const models = [(env.DASHSCOPE_VL_MODEL || "").trim(), "qwen3-vl-plus", "qwen-vl-plus"].filter((v, i, a) => v && a.indexOf(v) === i);

  const errs = [];
  for (const model of models) {
    try {
      const resp = await fetch(endpoint, {
        method: "POST",
        headers: { "Authorization": `Bearer ${apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          model,
          enable_thinking: false,
          temperature: 0.1,
          max_tokens: 450,
          messages: [
            { role: "system", content: VITALS_PROMPT },
            { role: "user", content: [{ type: "image_url", image_url: { url: imageDataUri } }, { type: "text", text: "请读取图中电子血压计或血糖仪屏幕数字，严格输出纯JSON。" }] }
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
      if (parsed && typeof parsed === "object") {
        const rej = ["ok", "irrelevant", "wrong_module", "blurry"].includes(parsed.rejectType)
          ? parsed.rejectType
          : (parsed.readable !== false ? "ok" : "irrelevant");
        const sug = ["none", "med", "fraud", "lab", "vitals"].includes(parsed.suggestedTab) ? parsed.suggestedTab : "none";
        return jresp({
          ok: true,
          model,
          readable: parsed.readable !== false && rej === "ok",
          rejectType: rej,
          detectedSubject: String(parsed.detectedSubject || "").slice(0, 24),
          suggestedTab: sug,
          reason: String(parsed.reason || ""),
          deviceType: parsed.deviceType === "glucose" ? "glucose" : "bp",
          systolic: parsed.systolic != null ? Number(parsed.systolic) : null,
          diastolic: parsed.diastolic != null ? Number(parsed.diastolic) : null,
          pulse: parsed.pulse != null ? Number(parsed.pulse) : null,
          glucose: parsed.glucose != null ? Number(parsed.glucose) : null,
          glucoseTiming: String(parsed.glucoseTiming || "空腹"),
          level: ["normal", "elevated", "high", "crisis"].includes(parsed.level) ? parsed.level : "elevated",
          plainSummary: String(parsed.plainSummary || "")
        });
      }
      errs.push(`${model}: 解析失败`);
    } catch (e) {
      errs.push(`${model}: ${e.message || "异常"}`);
    }
  }
  return jresp({ ok: false, error: errs.slice(-2).join(" | ") || "血压/血糖读数识别失败" }, 502);
}

export async function onRequest(context) {
  if (context.request.method === "OPTIONS") return onRequestOptions();
  if (context.request.method === "POST") return onRequestPost(context);
  return jresp({ ok: false, error: "Method Not Allowed" }, 405);
}
