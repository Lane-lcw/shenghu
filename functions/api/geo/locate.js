// Cloudflare Pages Function: GET /api/geo/locate
// Privacy-first reverse geocoding + IP city fallback + WGS84->GCJ02 conversion for accurate Amap navigation.
// Zero third-party API key required; zero coordinates logged or retained on server.

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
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

// Standard WGS-84 -> GCJ-02 (Mars coordinates for accurate Gaode/Amap pin in Mainland China)
function outOfChina(lat, lon) {
  return lon < 72.004 || lon > 137.8347 || lat < 0.8293 || lat > 55.8271;
}
function transformLat(x, y) {
  let ret = -100.0 + 2.0 * x + 3.0 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x));
  ret += ((20.0 * Math.sin(6.0 * x * Math.PI) + 20.0 * Math.sin(2.0 * x * Math.PI)) * 2.0) / 3.0;
  ret += ((20.0 * Math.sin(y * Math.PI) + 40.0 * Math.sin((y / 3.0) * Math.PI)) * 2.0) / 3.0;
  ret += ((160.0 * Math.sin((y / 12.0) * Math.PI) + 320 * Math.sin((y * Math.PI) / 30.0)) * 2.0) / 3.0;
  return ret;
}
function transformLon(x, y) {
  let ret = 300.0 + x + 2.0 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x));
  ret += ((20.0 * Math.sin(6.0 * x * Math.PI) + 20.0 * Math.sin(2.0 * x * Math.PI)) * 2.0) / 3.0;
  ret += ((20.0 * Math.sin(x * Math.PI) + 40.0 * Math.sin((x / 3.0) * Math.PI)) * 2.0) / 3.0;
  ret += ((150.0 * Math.sin((x / 12.0) * Math.PI) + 300.0 * Math.sin((x / 30.0) * Math.PI)) * 2.0) / 3.0;
  return ret;
}
function wgs84ToGcj02(lat, lon) {
  if (outOfChina(lat, lon)) return { lat: +lat.toFixed(6), lon: +lon.toFixed(6) };
  const a = 6378245.0;
  const ee = 0.00669342162296594323;
  let dLat = transformLat(lon - 105.0, lat - 35.0);
  let dLon = transformLon(lon - 105.0, lat - 35.0);
  const radLat = (lat / 180.0) * Math.PI;
  let magic = Math.sin(radLat);
  magic = 1 - ee * magic * magic;
  const sqrtMagic = Math.sqrt(magic);
  dLat = (dLat * 180.0) / (((a * (1 - ee)) / (magic * sqrtMagic)) * Math.PI);
  dLon = (dLon * 180.0) / ((a / sqrtMagic) * Math.cos(radLat) * Math.PI);
  return { lat: +(lat + dLat).toFixed(6), lon: +(lon + dLon).toFixed(6) };
}

const CHINA_CITIES = [
  ["北京", "北京市", "北京市", 39.9042, 116.4074],
  ["上海", "上海市", "上海市", 31.2304, 121.4737],
  ["广州", "广东省", "广州市", 23.1291, 113.2644],
  ["深圳", "广东省", "深圳市", 22.5431, 114.0579],
  ["成都", "四川省", "成都市", 30.5728, 104.0668],
  ["杭州", "浙江省", "杭州市", 30.2741, 120.1551],
  ["武汉", "湖北省", "武汉市", 30.5928, 114.3055],
  ["重庆", "重庆市", "重庆市", 29.5630, 106.5516],
  ["南京", "江苏省", "南京市", 32.0603, 118.7969],
  ["西安", "陕西省", "西安市", 34.3416, 108.9398],
  ["天津", "天津市", "天津市", 39.0842, 117.2009],
  ["苏州", "江苏省", "苏州市", 31.2989, 120.5853],
  ["长沙", "湖南省", "长沙市", 28.2282, 112.9388],
  ["郑州", "河南省", "郑州市", 34.7466, 113.6253],
  ["青岛", "山东省", "青岛市", 36.0671, 120.3826],
  ["合肥", "安徽省", "合肥市", 31.8206, 117.2272],
  ["福州", "福建省", "福州市", 26.0745, 119.2965],
  ["厦门", "福建省", "厦门市", 24.4798, 118.0894],
  ["济南", "山东省", "济南市", 36.6512, 117.1201],
  ["昆明", "云南省", "昆明市", 25.0389, 102.7183],
  ["沈阳", "辽宁省", "沈阳市", 41.8057, 123.4315],
  ["大连", "辽宁省", "大连市", 38.9140, 121.6147],
  ["哈尔滨", "黑龙江省", "哈尔滨市", 45.8038, 126.5349],
  ["长春", "吉林省", "长春市", 43.8171, 125.3235],
  ["贵阳", "贵州省", "贵阳市", 26.6470, 106.6302],
  ["南宁", "广西壮族自治区", "南宁市", 22.8170, 108.3665],
  ["南昌", "江西省", "南昌市", 28.6820, 115.8579],
  ["太原", "山西省", "太原市", 37.8706, 112.5489],
  ["石家庄", "河北省", "石家庄市", 38.0428, 114.5149],
  ["兰州", "甘肃省", "兰州市", 36.0611, 103.8343],
  ["乌鲁木齐", "新疆维吾尔自治区", "乌鲁木齐市", 43.8256, 87.6168],
  ["海口", "海南省", "海口市", 20.0440, 110.1999],
  ["宁波", "浙江省", "宁波市", 29.8683, 121.5440],
  ["无锡", "江苏省", "无锡市", 31.4912, 120.3119],
  ["佛山", "广东省", "佛山市", 23.0215, 113.1214],
  ["东莞", "广东省", "东莞市", 23.0207, 113.7518],
  ["温州", "浙江省", "温州市", 27.9938, 120.6994],
  ["珠海", "广东省", "珠海市", 22.2707, 113.5767],
  ["呼和浩特", "内蒙古自治区", "呼和浩特市", 40.8414, 111.7519],
  ["银川", "宁夏回族自治区", "银川市", 38.4872, 106.2309],
  ["西宁", "青海省", "西宁市", 36.6171, 101.7782],
  ["拉萨", "西藏自治区", "拉萨市", 29.6500, 91.1000],
  ["香港", "香港特别行政区", "香港", 22.3193, 114.1694],
  ["台北", "台湾省", "台北市", 25.0330, 121.5654]
];

const CF_CITY_ZH = {
  beijing: ["北京", "北京市", "北京市"],
  shanghai: ["上海", "上海市", "上海市"],
  guangzhou: ["广州", "广东省", "广州市"],
  shenzhen: ["深圳", "广东省", "深圳市"],
  chengdu: ["成都", "四川省", "成都市"],
  hangzhou: ["杭州", "浙江省", "杭州市"],
  wuhan: ["武汉", "湖北省", "武汉市"],
  chongqing: ["重庆", "重庆市", "重庆市"],
  nanjing: ["南京", "江苏省", "南京市"],
  "xi'an": ["西安", "陕西省", "西安市"],
  xian: ["西安", "陕西省", "西安市"],
  tianjin: ["天津", "天津市", "天津市"],
  suzhou: ["苏州", "江苏省", "苏州市"],
  changsha: ["长沙", "湖南省", "长沙市"],
  zhengzhou: ["郑州", "河南省", "郑州市"],
  qingdao: ["青岛", "山东省", "青岛市"],
  hefei: ["合肥", "安徽省", "合肥市"],
  fuzhou: ["福州", "福建省", "福州市"],
  xiamen: ["厦门", "福建省", "厦门市"],
  jinan: ["济南", "山东省", "济南市"],
  kunming: ["昆明", "云南省", "昆明市"],
  shenyang: ["沈阳", "辽宁省", "沈阳市"],
  dalian: ["大连", "辽宁省", "大连市"],
  harbin: ["哈尔滨", "黑龙江省", "哈尔滨市"],
  changchun: ["长春", "吉林省", "长春市"],
  guiyang: ["贵阳", "贵州省", "贵阳市"],
  nanning: ["南宁", "广西壮族自治区", "南宁市"],
  nanchang: ["南昌", "江西省", "南昌市"],
  taiyuan: ["太原", "山西省", "太原市"],
  shijiazhuang: ["石家庄", "河北省", "石家庄市"],
  lanzhou: ["兰州", "甘肃省", "兰州市"],
  urumqi: ["乌鲁木齐", "新疆维吾尔自治区", "乌鲁木齐市"],
  haikou: ["海口", "海南省", "海口市"],
  ningbo: ["宁波", "浙江省", "宁波市"],
  wuxi: ["无锡", "江苏省", "无锡市"],
  foshan: ["佛山", "广东省", "佛山市"],
  dongguan: ["东莞", "广东省", "东莞市"],
  wenzhou: ["温州", "浙江省", "温州市"],
  zhuhai: ["珠海", "广东省", "珠海市"],
  "hong kong": ["香港", "香港特别行政区", "香港"],
  taipei: ["台北", "台湾省", "台北市"]
};

function nearestChinaCity(lat, lon) {
  let best = null;
  let bestDist2 = Infinity;
  for (const row of CHINA_CITIES) {
    const dLat = lat - row[3];
    const dLon = lon - row[4];
    const d2 = dLat * dLat + dLon * dLon;
    if (d2 < bestDist2) {
      bestDist2 = d2;
      best = row;
    }
  }
  // ~1.5 degrees (~150km)
  return best && bestDist2 < 2.25 ? best : null;
}

async function fetchJsonWithTimeout(url, headers = {}, timeoutMs = 3500) {
  const ctrl = new AbortController();
  const tid = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const resp = await fetch(url, { headers, signal: ctrl.signal });
    if (!resp.ok) return null;
    return await resp.json();
  } catch (e) {
    return null;
  } finally {
    clearTimeout(tid);
  }
}

function cleanPart(s) {
  return String(s || "").trim().replace(/\s+/g, " ");
}

function stripCitySuffix(s) {
  const t = cleanPart(s);
  if (t.length >= 3 && t.endsWith("市")) return t.slice(0, -1);
  return t;
}

function buildLocationPayload({ source, lat, lon, accuracy, province, city, district, street }) {
  const p = cleanPart(province);
  let c = cleanPart(city);
  let d = cleanPart(district);
  const st = cleanPart(street);

  // Deduplicate municipality (e.g. 北京市 + 北京市)
  if (!c && p && /市$/.test(p)) c = p;
  if (d && (d === c || d === p)) d = "";

  const cityShort = stripCitySuffix(c || p || d || "当前位置");
  const shortLabel = d && d !== cityShort && stripCitySuffix(d) !== cityShort
    ? `${cityShort} · ${d}`
    : cityShort;

  const parts = [];
  for (const seg of [p, c, d, st]) {
    if (seg && !parts.includes(seg) && !(parts.length && parts[parts.length - 1].includes(seg))) {
      parts.push(seg);
    }
  }
  const baseFull = parts.join("") || shortLabel;
  const fullAddress = st ? `${baseFull}附近` : (source === "ip" ? `${baseFull}（网络参考城市）` : baseFull);

  const gcj = (lat != null && lon != null) ? wgs84ToGcj02(lat, lon) : { lat: null, lon: null };
  const pinName = st ? `${shortLabel} ${st}` : shortLabel;
  const amapUrl = (gcj.lat != null && gcj.lon != null)
    ? `https://uri.amap.com/marker?position=${gcj.lon},${gcj.lat}&name=${encodeURIComponent(pinName)}&coordinate=gaode`
    : "";

  return {
    ok: true,
    source,
    lat: lat != null ? +Number(lat).toFixed(6) : null,
    lon: lon != null ? +Number(lon).toFixed(6) : null,
    gcjLat: gcj.lat,
    gcjLon: gcj.lon,
    accuracy: accuracy != null && !Number.isNaN(Number(accuracy)) ? Math.round(Number(accuracy)) : null,
    province: p,
    city: c,
    district: d,
    street: st,
    cityShort,
    shortLabel,
    fullAddress,
    amapUrl
  };
}

async function reverseGeocode(lat, lon, wantStreet = true) {
  const bdcUrl = `https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${lat}&longitude=${lon}&localityLanguage=zh`;
  const nomUrl = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${lat}&lon=${lon}&accept-language=zh-CN&zoom=18`;

  const reqs = [fetchJsonWithTimeout(bdcUrl, { Accept: "application/json" }, 3200)];
  if (wantStreet) {
    reqs.push(fetchJsonWithTimeout(nomUrl, {
      Accept: "application/json",
      "Accept-Language": "zh-CN,zh;q=0.9",
      "User-Agent": "ShengHuYinLing-ElderlyGuard/1.0"
    }, 3500));
  }
  const [bdc, nom] = await Promise.all(reqs);

  let province = "";
  let city = "";
  let district = "";
  let street = "";

  if (bdc && typeof bdc === "object") {
    province = cleanPart(bdc.principalSubdivision);
    city = cleanPart(bdc.city);
    district = cleanPart(bdc.locality);
    if (!district && bdc.localityInfo && Array.isArray(bdc.localityInfo.administrative)) {
      const adm = bdc.localityInfo.administrative;
      const dItem = adm.find(x => x.adminLevel === 6) || adm.find(x => x.adminLevel === 8);
      if (dItem && dItem.name) district = cleanPart(dItem.name);
    }
  }

  if (nom && nom.address && typeof nom.address === "object") {
    const a = nom.address;
    if (!province) province = cleanPart(a.state || a.province || a.region);
    if (!city) city = cleanPart(a.city || a.municipality || a.prefecture);
    const nomDist = cleanPart(a.city_district || a.district || a.county || a.borough);
    if (nomDist && (!district || district === city)) district = nomDist;
    const road = cleanPart(a.road || a.pedestrian || a.residential || a.neighbourhood || a.suburb || a.town || a.village);
    const house = cleanPart(a.house_number);
    street = road ? (house ? `${road}${house}号` : road) : cleanPart(nom.name && nom.name !== district && nom.name !== city ? nom.name : "");
  }

  return { province, city, district, street };
}

export async function onRequestGet(context) {
  const url = new URL(context.request.url);
  const latStr = url.searchParams.get("lat");
  const lonStr = url.searchParams.get("lon");
  const accStr = url.searchParams.get("acc");
  const cf = context.request.cf || {};

  // Mode A: GPS coordinates reverse geocoding
  if (latStr != null && lonStr != null) {
    const lat = Number(latStr);
    const lon = Number(lonStr);
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
      return jresp({ ok: false, error: "经纬度参数无效" }, 400);
    }
    const geo = await reverseGeocode(lat, lon, true);
    let { province, city, district, street } = geo;

    if (!city && !province) {
      const near = nearestChinaCity(lat, lon);
      if (near) {
        province = near[1];
        city = near[2];
      } else if (cf.city) {
        const mapped = CF_CITY_ZH[String(cf.city).toLowerCase()];
        if (mapped) { province = mapped[1]; city = mapped[2]; }
        else city = String(cf.city);
      }
    }

    return jresp(buildLocationPayload({
      source: "gps",
      lat, lon,
      accuracy: accStr,
      province, city, district, street
    }));
  }

  // Mode B: Cloudflare Edge IP-level city fallback (zero GPS permission required)
  const cfLat = cf.latitude != null ? Number(cf.latitude) : null;
  const cfLon = cf.longitude != null ? Number(cf.longitude) : null;
  let province = cleanPart(cf.region);
  let city = cleanPart(cf.city);
  let district = "";

  const mapped = CF_CITY_ZH[city.toLowerCase()];
  if (mapped) {
    province = mapped[1];
    city = mapped[2];
  } else if (cfLat != null && cfLon != null && Number.isFinite(cfLat) && Number.isFinite(cfLon)) {
    const geo = await reverseGeocode(cfLat, cfLon, false);
    if (geo.city || geo.province) {
      province = geo.province || province;
      city = geo.city || city;
      district = geo.district || "";
    } else {
      const near = nearestChinaCity(cfLat, cfLon);
      if (near) { province = near[1]; city = near[2]; }
    }
  }

  if (!city) {
    return jresp(buildLocationPayload({
      source: "ip",
      lat: 30.5728, lon: 104.0668,
      accuracy: null,
      province: "四川省", city: "成都市", district: "", street: ""
    }));
  }

  return jresp(buildLocationPayload({
    source: "ip",
    lat: cfLat, lon: cfLon,
    accuracy: null,
    province, city, district, street: ""
  }));
}

export async function onRequest(context) {
  if (context.request.method === "OPTIONS") return onRequestOptions();
  if (context.request.method === "GET") return onRequestGet(context);
  return jresp({ ok: false, error: "Method Not Allowed" }, 405);
}
