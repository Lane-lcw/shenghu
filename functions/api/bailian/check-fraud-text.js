// Cloudflare Pages Function: POST /api/bailian/check-fraud-text
// Real telecom phone-number risk classifier + Bailian LLM semantic anti-fraud detector for calls & SMS.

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

function classifyPhoneNumber(rawPhone) {
  const cleaned = String(rawPhone || "").replace(/[\s\-()]/g, "");
  if (!cleaned) return { hasPhone: false, score: 0, tag: "", flags: [] };
  const flags = [];
  let score = 0;
  let tag = "普通号码";
  if (/^(00|\+)(?!86)/.test(cleaned)) {
    score = Math.max(score, 88);
    tag = "境外高危来电";
    flags.push("境外国际冠码（00/+非86）来电，高发冒充公检法/客服诈骗");
  } else if (/^95\d{6,}$/.test(cleaned)) {
    score = Math.max(score, 74);
    tag = "95 长号段（高频营销/涉诈）";
    flags.push("8 位及以上 95 开头号码并非银行官方 5 位短号，高发自动语音诈骗与虚假扣费");
  } else if (/^(170|171|165|167|162)\d{8}$/.test(cleaned)) {
    score = Math.max(score, 78);
    tag = "虚拟运营商高频涉诈号段";
    flags.push("170/171/165/167 等虚拟运营商号段为涉老电诈高频号码");
  } else if (/^400\d{7}$/.test(cleaned)) {
    score = Math.max(score, 58);
    tag = "400 商业外呼号（不支持个人回拨）";
    flags.push("400 号码常用于推销保健品或冒充平台客服，官方不会用 400 要求转账");
  } else if (/^106\d{5,}$/.test(cleaned)) {
    score = Math.max(score, 42);
    tag = "106 群发端口短信";
    flags.push("106 开头为商业群发端口，含链接或扣费提醒务必先向子女核实");
  }
  return { hasPhone: true, cleaned, score, tag, flags };
}

function localRuleFraud(text, phoneInfo) {
  const s = String(text || "");
  const rules = [
    { re: /安全账户|公检法|公安局|检察院|法院|通缉|涉案|洗钱|资金清查/, pts: 94, label: "冒充公检法/安全账户诈骗" },
    { re: /屏幕共享|远程协助|会议软件|腾讯会议|云视听|Zoom|下载.*APP|开启共享/, pts: 92, label: "诱导屏幕共享/远程控屏诈骗" },
    { re: /百万保障|百万医疗|自动扣费|免密扣费|取消保单|医保.*冻结|社保.*停用/, pts: 88, label: "冒充医保/百万保障虚假扣费" },
    { re: /验证码|银行卡密码|转账|汇款|打款|急用钱|借.*万|救命钱|出车祸|被抓/, pts: 84, label: "冒充亲友/诱导转账索要验证码" },
    { re: /领鸡蛋|免费体检|包根治|停掉降压药|神效|干细胞|磁疗|高额返利|原始股|养老理财/, pts: 80, label: "保健品神效诱骗或虚假养老理财" },
    { re: /中奖|领奖|点击链接|http:\/\/|https:\/\/|快递丢失.*理赔|退费/, pts: 68, label: "虚假中奖/理赔钓鱼链接风险" }
  ];
  let score = phoneInfo.score || 0;
  const flags = [...(phoneInfo.flags || [])];
  const types = [];
  for (const r of rules) {
    if (r.re.test(s)) {
      score = Math.max(score, r.pts);
      types.push(r.label);
      flags.push("命中高危话术：" + r.label);
    }
  }
  const level = score >= 75 ? "danger" : (score >= 45 ? "warn" : "safe");
  const scamType = types[0] || (phoneInfo.score >= 55 ? phoneInfo.tag : (level === "safe" ? "暂未发现明确高危特征" : "疑似涉老营销/风险通联"));
  const plainWarning = level === "danger"
    ? "千万别信、别转账、别点链接！这极有可能是诈骗电话或短信，请马上挂断并联系子女。"
    : (level === "warn"
      ? "这条号码或内容有推销/风险特征，凡是提钱、提验证码或让您点链接的，先问子女再决定！"
      : "目前暂未发现明显诈骗高危词，但凡涉及钱财转账仍请先给子女打个电话确认。");
  return {
    riskScore: score,
    level,
    scamType,
    redFlags: flags.slice(0, 6),
    plainWarning,
    advice: level === "danger" ? "立即挂断/拉黑号码，切勿转账或共享屏幕，并通知子女核实。" : "保持警惕，不向陌生人透露验证码与银行卡信息。"
  };
}

function parseJsonLoose(txt) {
  const s = String(txt || "").trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
  try { return JSON.parse(s); } catch (e) {}
  const m = s.match(/\{[\s\S]*\}/);
  if (m) { try { return JSON.parse(m[0]); } catch (e) {} }
  return null;
}

export async function onRequestPost(context) {
  let body;
  try { body = await context.request.json(); } catch (e) { return jresp({ ok: false, error: "请求格式错误" }, 400); }
  const phone = String(body.phone || "").trim().slice(0, 40);
  const text = String(body.text || "").trim().slice(0, 1200);
  if (!phone && !text) return jresp({ ok: false, error: "请输入可疑电话号码或短信内容" }, 400);

  const phoneInfo = classifyPhoneNumber(phone);
  const base = localRuleFraud(text, phoneInfo);
  const env = context.env || {};
  const apiKey = (env.DASHSCOPE_API_KEY || "").trim();

  if (apiKey && text.length >= 4) {
    try {
      const endpoint = (env.DASHSCOPE_BASE_URL || "https://dashscope.aliyuncs.com").replace(/\/+$/, "") + "/compatible-mode/v1/chat/completions";
      const resp = await fetch(endpoint, {
        method: "POST",
        headers: { "Authorization": `Bearer ${apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          model: (env.DASHSCOPE_TEXT_MODEL || "qwen-plus").trim(),
          enable_thinking: false,
          temperature: 0.1,
          max_tokens: 420,
          messages: [
            {
              role: "system",
              content: `你是反诈中心涉老防骗专家。判断老人收到的电话号码与短信/来电话术是否涉诈，严格仅输出纯JSON：
{"riskScore":0-99,"level":"danger|warn|safe","scamType":"一句话类型","redFlags":["破绽1","破绽2"],"plainWarning":"给老人的2句大白话提醒(<=60字)","advice":"1句处置建议"}`
            },
            {
              role: "user",
              content: `来电/短信号码：${phone || "未提供"}\n号码初步特征：${phoneInfo.tag || "无"}\n短信或电话内容：${text}`
            }
          ]
        })
      });
      const data = await resp.json().catch(() => ({}));
      const raw = data?.choices?.[0]?.message?.content || "";
      const parsed = parseJsonLoose(raw);
      if (resp.ok && parsed && typeof parsed === "object") {
        const mergedScore = Math.max(base.riskScore, Math.min(99, Math.max(0, Number(parsed.riskScore ?? base.riskScore))));
        const mergedLevel = mergedScore >= 75 ? "danger" : (mergedScore >= 45 ? "warn" : (["danger", "warn", "safe"].includes(parsed.level) ? parsed.level : base.level));
        const mergedFlags = Array.from(new Set([...(phoneInfo.flags || []), ...(Array.isArray(parsed.redFlags) ? parsed.redFlags.map(String) : []), ...(base.redFlags || [])])).slice(0, 6);
        return jresp({
          ok: true,
          engine: "bailian+rules",
          phone: phoneInfo.cleaned || phone,
          phoneTag: phoneInfo.tag,
          riskScore: mergedScore,
          level: mergedLevel,
          scamType: String(parsed.scamType || base.scamType),
          redFlags: mergedFlags,
          plainWarning: String(parsed.plainWarning || base.plainWarning),
          advice: String(parsed.advice || base.advice)
        });
      }
    } catch (e) {}
  }

  return jresp({
    ok: true,
    engine: "rules",
    phone: phoneInfo.cleaned || phone,
    phoneTag: phoneInfo.tag,
    ...base
  });
}

export async function onRequest(context) {
  if (context.request.method === "OPTIONS") return onRequestOptions();
  if (context.request.method === "POST") return onRequestPost(context);
  return jresp({ ok: false, error: "Method Not Allowed" }, 405);
}
