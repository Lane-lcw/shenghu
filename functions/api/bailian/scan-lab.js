// Serverless Edge Function: POST /api/bailian/scan-lab
// Translates hospital lab reports / health checkup photos into 3 plain-Chinese sentences for elders + child summary.
// Uses qwen3-vl-plus (1M free quota). Strictly no medical diagnosis or prescribing!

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

const LAB_PROMPT = `你是温和严谨的“适老化医院化验单大白话解读助手”。你只能忠实读取图片中清晰可见的化验项目与数值（特别是带 ↑/↓/偏高/偏低 箭头的项目），严禁编造数据，严禁做临床确诊或开药！
请严格仅输出纯 JSON（不要 markdown 代码块），格式：
{
  "readable": true,
  "rejectType": "ok | irrelevant | wrong_module | blurry",
  "detectedSubject": "若非化验单，用2~8个字说出图中实际内容（如：药盒/电子血压计/聊天截图/风景照/食物）；正常化验单填空",
  "suggestedTab": "none | med | fraud | vitals",
  "reason": "",
  "reportType": "报告名称（如：空腹血糖与血脂化验单 / 血常规检验报告）",
  "abnormalItems": [
    { "name": "指标名称（如：低密度脂蛋白胆固醇）", "value": "实测值（如：4.2 mmol/L ↑）", "status": "high | low | normal", "plainExplain": "一句话老人听得懂的解释" }
  ],
  "summary3": [
    "① 整体情况一句话（温和不吓人）",
    "② 饮食与日常最该注意的一句话",
    "③ 复查与带单子找医生的一句话"
  ],
  "childNote": "给异地子女看的一句话专业跟进提示（含关键异常项数值）",
  "spoken": "用孙子对奶奶说话的温暖大白话口播稿（<=85字，安抚情绪并提醒按医嘱复诊）"
}
规则：
1. 若图片不是医院化验单或体检报告单，必须返回 readable:false、abnormalItems:[]、summary3:[]，并准确填写 rejectType、detectedSubject 和 suggestedTab：
   - 拍到药盒/说明书 -> rejectType:"wrong_module", detectedSubject:"药品包装盒", suggestedTab:"med"
   - 拍到电子血压计/血糖仪屏幕 -> rejectType:"wrong_module", detectedSubject:"电子血压计/血糖仪", suggestedTab:"vitals"
   - 拍到聊天截图/短信/广告传单 -> rejectType:"wrong_module", detectedSubject:"聊天截图或传单", suggestedTab:"fraud"
   - 拍到风景、人像、宠物、食物、桌面等无关画面 -> rejectType:"irrelevant", detectedSubject:"实际内容(2~8字)", suggestedTab:"none", reason:"这张图不是医院化验单，请对准纸质化验单重新拍摄"
   - 确实是化验单但过糊/遮挡看不清数字 -> rejectType:"blurry", detectedSubject:"模糊化验单", suggestedTab:"none", reason:"未看清化验单数字，请铺平后在亮处重拍"
2. 绝不开具药物名称或要求老人擅自停药，所有异常均提醒“带原单请社区/主治医生评估”。`;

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
    return jresp({ ok: false, error: "请上传清晰的化验单或体检报告照片" }, 400);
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
          max_tokens: 900,
          messages: [
            { role: "system", content: LAB_PROMPT },
            { role: "user", content: [{ type: "image_url", image_url: { url: imageDataUri } }, { type: "text", text: "请读取化验单上清晰可见的指标并用大白话解读，严格输出纯 JSON。" }] }
          ]
        })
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
          reportType: String(parsed.reportType || "医院检验/体检单"),
          abnormalItems: Array.isArray(parsed.abnormalItems) ? parsed.abnormalItems.slice(0, 8) : [],
          summary3: Array.isArray(parsed.summary3) ? parsed.summary3.slice(0, 3).map(String) : [],
          childNote: String(parsed.childNote || ""),
          spoken: String(parsed.spoken || "")
        });
      }
      errs.push(`${model}: 返回格式无法解析`);
    } catch (e) {
      errs.push(`${model}: ${e.message || "异常"}`);
    }
  }
  return jresp({ ok: false, error: errs.slice(-2).join(" | ") || "化验单解读失败" }, 502);
}

export async function onRequest(context) {
  if (context.request.method === "OPTIONS") return onRequestOptions();
  if (context.request.method === "POST") return onRequestPost(context);
  return jresp({ ok: false, error: "Method Not Allowed" }, 405);
}
