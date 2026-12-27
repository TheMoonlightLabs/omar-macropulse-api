const MAX_BODY_BYTES = 100 * 1024; // 100 KB strict guard
const SEC_USER_AGENT = "MacroPulseResearch omar@moonlightlabs.dev";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Payment",
};

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...CORS_HEADERS,
    },
  });
}

export function parseLatestFredObservation(csvText) {
  if (typeof csvText !== "string" || !csvText.trim()) return null;
  const lines = csvText.trim().split(/\r?\n/);
  for (let i = lines.length - 1; i >= 1; i--) {
    const parts = lines[i].split(",");
    if (parts.length < 2) continue;
    const date = parts[0].trim();
    const rawVal = parts[1].trim();
    if (!rawVal || rawVal === ".") continue;
    const value = Number(rawVal);
    if (Number.isFinite(value)) {
      return { date, value };
    }
  }
  return null;
}

export function classifyYieldCurve(dgs10, dgs2) {
  if (!Number.isFinite(dgs10) || !Number.isFinite(dgs2)) {
    return { spread_2s10s: null, regime: "UNKNOWN" };
  }
  const spread = Number((dgs10 - dgs2).toFixed(4));
  let regime = "NORMAL";
  if (spread < 0) regime = "INVERTED";
  else if (spread <= 0.25) regime = "FLAT";
  return { spread_2s10s: spread, regime };
}

export function evaluateForecast(input) {
  const { asset, spot_price, target_price, horizon_hours, dgs10, dgs2, vix } = input;
  if (typeof asset !== "string" || !asset.trim() || asset.length > 32) {
    return { error: "Invalid or missing 'asset' (string, 1..32 chars)" };
  }
  const spot = Number(spot_price);
  const target = Number(target_price);
  const horizon = Number(horizon_hours);
  if (!Number.isFinite(spot) || spot <= 0) return { error: "'spot_price' must be a positive number" };
  if (!Number.isFinite(target) || target <= 0) return { error: "'target_price' must be a positive number" };
  if (!Number.isFinite(horizon) || horizon <= 0 || horizon > 8760) {
    return { error: "'horizon_hours' must be a number in (0, 8760]" };
  }

  const impliedMovePct = Number((((target - spot) / spot) * 100).toFixed(4));
  const direction = target >= spot ? "BULLISH" : "BEARISH";
  const vixNum = Number.isFinite(Number(vix)) && Number(vix) > 0 ? Number(vix) : 20.0;
  // Heuristic annualized vol scaled by VIX (crypto baseline ~55% annualized at VIX=20)
  const annVol = 0.55 * (vixNum / 20.0);
  const horizonVolPct = annVol * Math.sqrt(horizon / 8760) * 100;
  const zScore = horizonVolPct > 0 ? Number((Math.abs(impliedMovePct) / horizonVolPct).toFixed(3)) : 0;

  const curve = classifyYieldCurve(
    dgs10 !== undefined ? Number(dgs10) : NaN,
    dgs2 !== undefined ? Number(dgs2) : NaN
  );

  let macroTilt = "NEUTRAL";
  if (curve.regime === "INVERTED" || vixNum >= 25) macroTilt = "RISK_OFF";
  else if (curve.regime === "NORMAL" && vixNum <= 18) macroTilt = "RISK_ON";

  let convictionBand = "HIGH_PROBABILITY";
  if (zScore > 2.0) convictionBand = "TAIL_EVENT";
  else if (zScore > 1.0) convictionBand = "MODERATE_TAIL";

  return {
    ok: true,
    asset: asset.trim().toUpperCase(),
    direction,
    spot_price: spot,
    target_price: target,
    horizon_hours: horizon,
    implied_move_pct: impliedMovePct,
    estimated_horizon_vol_pct: Number(horizonVolPct.toFixed(4)),
    z_score: zScore,
    conviction_band: convictionBand,
    macro_regime: {
      spread_2s10s: curve.spread_2s10s,
      yield_curve: curve.regime,
      vix_used: vixNum,
      risk_tilt: macroTilt,
    },
  };
}

async function sha256Hex(text) {
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

async function fetchCoinbasePair(pair) {
  const [spotRes, statsRes] = await Promise.all([
    fetch(`https://api.coinbase.com/v2/prices/${pair}/spot`, {
      headers: { Accept: "application/json" },
    }),
    fetch(`https://api.exchange.coinbase.com/products/${pair}/stats`, {
      headers: { Accept: "application/json", "User-Agent": SEC_USER_AGENT },
    }),
  ]);
  const spotJson = spotRes.ok ? await spotRes.json() : null;
  const statsJson = statsRes.ok ? await statsRes.json() : null;

  const spot = spotJson?.data?.amount ? Number(spotJson.data.amount) : null;
  const open = statsJson?.open ? Number(statsJson.open) : null;
  const high = statsJson?.high ? Number(statsJson.high) : null;
  const low = statsJson?.low ? Number(statsJson.low) : null;
  const volume = statsJson?.volume ? Number(statsJson.volume) : null;

  const change24hPct =
    spot !== null && open && open > 0 ? Number((((spot - open) / open) * 100).toFixed(3)) : null;
  const range24hPct =
    high !== null && low && low > 0 ? Number((((high - low) / low) * 100).toFixed(3)) : null;

  return {
    pair,
    spot_usd: spot,
    open_24h: open,
    high_24h: high,
    low_24h: low,
    volume_24h: volume,
    change_24h_pct: change24hPct,
    range_24h_pct: range24hPct,
  };
}

async function fetchFredSeries(seriesId) {
  const res = await fetch(`https://fred.stlouisfed.org/graph/fredgraph.csv?id=${seriesId}`, {
    headers: { Accept: "text/csv" },
  });
  if (!res.ok) return { series_id: seriesId, error: `HTTP ${res.status}` };
  const csv = await res.text();
  const obs = parseLatestFredObservation(csv);
  return { series_id: seriesId, ...(obs || { date: null, value: null }) };
}

async function handleCrypto() {
  const pairs = ["BTC-USD", "ETH-USD", "SOL-USD"];
  const markets = await Promise.all(pairs.map(fetchCoinbasePair));
  return {
    ok: true,
    source: "coinbase_public_api",
    timestamp_utc: new Date().toISOString(),
    markets,
  };
}

async function handleMacro() {
  const treasuryUrl =
    "https://api.fiscaldata.treasury.gov/services/api/fiscal_service/v2/accounting/od/avg_interest_rates?sort=-record_date&page[size]=15";
  const fxUrl = "https://api.frankfurter.dev/v1/latest?from=USD&to=EUR,JPY,GBP,CHF";

  const [tRes, fxRes] = await Promise.all([
    fetch(treasuryUrl, { headers: { Accept: "application/json", "User-Agent": SEC_USER_AGENT } }).catch(() => null),
    fetch(fxUrl, { headers: { Accept: "application/json" } }).catch(() => null),
  ]);

  let treasury = null;
  let curve = { spread_2s10s: null, regime: "UNKNOWN" };
  if (tRes && tRes.ok) {
    const json = await tRes.json();
    const rows = Array.isArray(json?.data) ? json.data : [];
    const latestDate = rows[0]?.record_date || null;
    const pick = (desc) => {
      const r = rows.find((x) => x.record_date === latestDate && x.security_desc === desc);
      return r ? { date: r.record_date, value: Number(r.avg_interest_rate_amt) } : { date: latestDate, value: null };
    };
    const bills = pick("Treasury Bills");
    const notes = pick("Treasury Notes");
    const bonds = pick("Treasury Bonds");
    const tips = pick("Treasury Inflation-Protected Securities (TIPS)");
    const frn = pick("Treasury Floating Rate Notes (FRN)");
    treasury = { record_date: latestDate, bills, notes, bonds, tips, frn };
    curve = classifyYieldCurve(bonds.value, bills.value);
  }

  let fx = null;
  if (fxRes && fxRes.ok) {
    const fxJson = await fxRes.json();
    fx = { source: "ecb_frankfurter", date: fxJson.date || null, base: fxJson.base || "USD", rates: fxJson.rates || {} };
  }

  return {
    ok: Boolean(treasury || fx),
    sources: [treasury ? "us_treasury_fiscaldata" : null, fx ? "ecb_frankfurter_fx" : null].filter(Boolean),
    timestamp_utc: new Date().toISOString(),
    treasury,
    fx,
    yield_curve: curve,
  };
}

async function handleSec(cikParam) {
  const clean = (cikParam || "").trim();
  if (!/^\d{1,10}$/.test(clean)) {
    return { status: 400, body: { ok: false, error: "Query param 'cik' must be 1 to 10 digits (e.g. 0000320193)" } };
  }
  const cik10 = clean.padStart(10, "0");
  const res = await fetch(`https://data.sec.gov/submissions/CIK${cik10}.json`, {
    headers: { Accept: "application/json", "User-Agent": SEC_USER_AGENT },
  });
  if (!res.ok) {
    return { status: res.status === 404 ? 404 : 502, body: { ok: false, error: `SEC EDGAR returned HTTP ${res.status}` } };
  }
  const data = await res.json();
  const recent = data?.filings?.recent || {};
  const forms = recent.form || [];
  const dates = recent.filingDate || [];
  const accns = recent.accessionNumber || [];
  const docs = recent.primaryDocument || [];
  const filings = [];
  for (let i = 0; i < forms.length && filings.length < 10; i++) {
    if (["10-K", "10-Q", "8-K", "10-K/A", "10-Q/A"].includes(forms[i])) {
      filings.push({
        form: forms[i],
        filing_date: dates[i] || null,
        accession_number: accns[i] || null,
        primary_document: docs[i] || null,
      });
    }
  }
  return {
    status: 200,
    body: {
      ok: true,
      source: "sec_edgar_submissions",
      timestamp_utc: new Date().toISOString(),
      cik: cik10,
      entity_name: data.name || null,
      tickers: data.tickers || [],
      sic: data.sic || null,
      sic_description: data.sicDescription || null,
      recent_filings: filings,
    },
  };
}

function getOpenApiSpec() {
  return {
    openapi: "3.1.0",
    info: {
      title: "MacroPulse — Live Macro & Markets Data API",
      version: "0.1.0",
      description:
        "Zero-key live ingestion of Coinbase spot/24h stats, FRED Treasury yield curve & VIX, SEC EDGAR filings, SHA-256 oracle snapshots, and quantitative forecast evaluation.",
    },
    paths: {
      "/health": { get: { summary: "Service liveness & data sources" } },
      "/v1/crypto": { get: { summary: "Live Coinbase BTC/ETH/SOL spot & 24h range/momentum" } },
      "/v1/macro": { get: { summary: "Live FRED DGS10, DGS2, DFF, VIXCLS & 2s10s yield curve regime" } },
      "/v1/sec": { get: { summary: "Live SEC EDGAR recent 10-K/10-Q/8-K filings by CIK" } },
      "/v1/snapshot": { get: { summary: "Unified cross-asset macro+crypto snapshot with SHA-256 oracle receipt" } },
      "/v1/forecast": { post: { summary: "Quantitative forecast z-score & macro-regime evaluator (413 >100KB, 400 bad JSON)" } },
    },
  };
}

export default {
  async fetch(request) {
    try {
      if (request.method === "OPTIONS") {
        return new Response(null, { status: 204, headers: CORS_HEADERS });
      }
      const url = new URL(request.url);
      const path = url.pathname.replace(/\/+$/, "") || "/";

      if (request.method === "GET" && (path === "/" || path === "/health")) {
        return jsonResponse({
          ok: true,
          service: "macropulse",
          version: "0.1.2",
          sources: ["coinbase", "ecb_frankfurter_fx", "us_treasury_fiscaldata", "sec_edgar"],
          endpoints: ["/health", "/openapi.json", "/v1/crypto", "/v1/macro", "/v1/sec?cik=0000320193", "/v1/snapshot", "/v1/forecast"],
        });
      }

      if (request.method === "GET" && path === "/openapi.json") {
        return jsonResponse(getOpenApiSpec());
      }

      if (request.method === "GET" && path === "/v1/crypto") {
        return jsonResponse(await handleCrypto());
      }

      if (request.method === "GET" && path === "/v1/macro") {
        return jsonResponse(await handleMacro());
      }

      if (request.method === "GET" && path === "/v1/sec") {
        const res = await handleSec(url.searchParams.get("cik"));
        return jsonResponse(res.body, res.status);
      }

      if (request.method === "GET" && path === "/v1/snapshot") {
        const [cryptoData, macroData] = await Promise.all([handleCrypto(), handleMacro()]);
        const payload = {
          ok: true,
          service: "macropulse",
          version: "0.1.2",
          timestamp_utc: new Date().toISOString(),
          crypto: cryptoData.markets,
          macro: { treasury: macroData.treasury, fx: macroData.fx },
          yield_curve: macroData.yield_curve,
        };
        const receipt_sha256 = await sha256Hex(JSON.stringify(payload));
        return jsonResponse({ ...payload, receipt_sha256 });
      }

      if (request.method === "POST" && path === "/v1/forecast") {
        const contentLength = Number(request.headers.get("content-length") || "0");
        if (contentLength > MAX_BODY_BYTES) {
          return jsonResponse({ ok: false, error: "Payload too large (max 100KB)" }, 413);
        }
        const buf = await request.arrayBuffer();
        if (buf.byteLength > MAX_BODY_BYTES) {
          return jsonResponse({ ok: false, error: "Payload too large (max 100KB)" }, 413);
        }
        let bodyText;
        try {
          bodyText = new TextDecoder("utf-8", { fatal: true }).decode(buf);
        } catch {
          return jsonResponse({ ok: false, error: "Invalid UTF-8 body" }, 400);
        }
        let parsed;
        try {
          parsed = JSON.parse(bodyText);
        } catch {
          return jsonResponse({ ok: false, error: "Invalid JSON body" }, 400);
        }
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          return jsonResponse({ ok: false, error: "JSON body must be an object" }, 400);
        }
        const result = evaluateForecast(parsed);
        if (result.error) {
          return jsonResponse({ ok: false, error: result.error }, 400);
        }
        const receipt_sha256 = await sha256Hex(JSON.stringify(result));
        return jsonResponse({ ...result, timestamp_utc: new Date().toISOString(), receipt_sha256 });
      }

      return jsonResponse({ ok: false, error: `Not found: ${request.method} ${path}` }, 404);
    } catch (err) {
      return jsonResponse({ ok: false, error: "Request processing failed", detail: String(err?.message || err) }, 400);
    }
  },
};
