import express from "express";
import yahooFinance from "yahoo-finance2";

// Silence the non-critical survey notice.
yahooFinance.suppressNotices(["yahooSurvey"]);

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.static("public"));

// Cache successful responses per ticker so repeated lookups don't re-hit
// Yahoo (which rate-limits aggressively with plain-text 429 responses).
const CACHE_TTL_MS = 5 * 60 * 1000;
const cache = new Map(); // ticker -> { at, payload }

const isRateLimit = (err) =>
  err?.message?.includes("Too Many Requests") || err?.response?.status === 429;

// Yahoo's edge 429s the library's default "yahoo-finance2/x.y.z" User-Agent
// outright; a browser UA is accepted.
const YF_OPTS = {
  fetchOptions: {
    headers: {
      "User-Agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
    },
  },
};

// After Yahoo 429s us, stop hitting it for a while — more traffic only
// extends the block.
const COOLDOWN_MS = 60 * 1000;
let rateLimitedUntil = 0;

const toB = (v) => (v === null || v === undefined || isNaN(v) ? null : v / 1e9);
const numOrNull = (v) =>
  v === null || v === undefined || isNaN(Number(v)) ? null : Number(v);

/**
 * GET /api/stock/:ticker
 * One call returns everything the workbench needs:
 * { ticker, name, currency, price, priceAsOf, ttmEps, fwdEps, ltGrowthPct,
 *   marketCapB, low52, high52, divYieldPct, avgRating,
 *   history: [{label, eps, revenueB}],        // past fiscal years, actuals
 *   fiscalYears: [{label, eps, revenueB}] }   // current + next FY consensus
 */
app.get("/api/stock/:ticker", async (req, res) => {
  const ticker = String(req.params.ticker || "").trim().toUpperCase();
  if (!/^[A-Z0-9.\-^]{1,10}$/.test(ticker)) {
    return res.status(400).json({ error: "Invalid ticker." });
  }

  const cached = cache.get(ticker);
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) {
    return res.json(cached.payload);
  }

  if (Date.now() < rateLimitedUntil) {
    if (cached) return res.json(cached.payload);
    const waitS = Math.ceil((rateLimitedUntil - Date.now()) / 1000);
    return res.status(429).json({
      error: `Yahoo Finance is rate-limiting requests — try again in ~${waitS}s.`,
    });
  }

  try {
    const fiveYearsAgo = new Date(Date.now() - 5.5 * 365 * 24 * 3600 * 1000);

    // Sequential, not Promise.all — a three-request burst per lookup is what
    // trips Yahoo's rate limiter.
    const quote = await yahooFinance.quote(ticker, {}, YF_OPTS);
    const summary = await yahooFinance.quoteSummary(
      ticker,
      { modules: ["earningsTrend"] },
      YF_OPTS,
    );
    const fundamentals = await yahooFinance
      .fundamentalsTimeSeries(
        ticker,
        { period1: fiveYearsAgo, type: "annual", module: "financials" },
        YF_OPTS,
      )
      .catch((err) => {
        if (isRateLimit(err)) rateLimitedUntil = Date.now() + COOLDOWN_MS;
        return null; // history is nice-to-have; don't fail the request
      });

    if (!quote || quote.regularMarketPrice === undefined) {
      return res.status(404).json({ error: "Ticker not found on Yahoo Finance." });
    }

    // ---- price block ----
    const price = numOrNull(quote.regularMarketPrice);
    const currency = quote.currency === "USD" ? "$" : quote.currency || "";
    const name = quote.longName || quote.shortName || ticker;
    const ttmEps = numOrNull(quote.epsTrailingTwelveMonths);
    const priceAsOf = quote.regularMarketTime
      ? new Date(quote.regularMarketTime).toISOString().slice(0, 10)
      : null;
    const fwdEps = numOrNull(quote.epsForward);
    const marketCapB = toB(numOrNull(quote.marketCap));
    const low52 = numOrNull(quote.fiftyTwoWeekLow);
    const high52 = numOrNull(quote.fiftyTwoWeekHigh);
    const divYieldPct = numOrNull(quote.trailingAnnualDividendYield);
    const avgRating = quote.averageAnalystRating || null;
    const shares = numOrNull(quote.sharesOutstanding);

    // ---- estimates block (earningsTrend) ----
    // Yahoo periods: 0q = current quarter, +1q = next quarter,
    //                0y = current fiscal year, +1y = next fiscal year,
    //                +5y = long-term growth estimate.
    const trend = summary?.earningsTrend?.trend || [];
    const byPeriod = Object.fromEntries(trend.map((t) => [t.period, t]));

    const fyLabel = (t) => {
      const d = t?.endDate ? new Date(t.endDate) : null;
      return d ? `FY${d.getFullYear()}` : null;
    };
    const estRow = (t, labelFn) =>
      t
        ? {
            label: labelFn(t),
            eps: numOrNull(t.earningsEstimate?.avg),
            revenueB: toB(numOrNull(t.revenueEstimate?.avg)),
          }
        : null;

    const fiscalYears = [
      estRow(byPeriod["0y"], fyLabel),
      estRow(byPeriod["+1y"], fyLabel),
    ].filter((r) => r && r.label && (r.eps !== null || r.revenueB !== null));

    const ltGrowthPct =
      byPeriod["+5y"]?.growth !== undefined && byPeriod["+5y"]?.growth !== null
        ? Number(byPeriod["+5y"].growth) * 100
        : null;

    // ---- history block (fundamentalsTimeSeries, annual) ----
    let history = [];
    if (Array.isArray(fundamentals)) {
      history = fundamentals
        .map((r) => ({
          label: r.date ? `FY${new Date(r.date).getFullYear()}` : null,
          eps: numOrNull(r.dilutedEPS ?? r.basicEPS),
          revenueB: toB(numOrNull(r.totalRevenue)),
        }))
        .filter((r) => r.label && (r.eps !== null || r.revenueB !== null))
        .sort((a, b) => a.label.localeCompare(b.label))
        .slice(-4);
      // Drop history years that overlap the current-FY estimate label.
      const estLabels = new Set(fiscalYears.map((r) => r.label));
      history = history.filter((r) => !estLabels.has(r.label));
    }

    const payload = {
      ticker,
      name,
      currency,
      price,
      priceAsOf,
      ttmEps,
      fwdEps,
      ltGrowthPct,
      marketCapB,
      low52,
      high52,
      divYieldPct: divYieldPct !== null ? divYieldPct * 100 : null,
      avgRating,
      shares,
      history,
      fiscalYears,
      sources: ["yahoo: quote", "yahoo: earningsTrend", "yahoo: fundamentals"],
      asOf: new Date().toISOString().slice(0, 10),
    };
    cache.set(ticker, { at: Date.now(), payload });
    res.json(payload);
  } catch (err) {
    console.error(`[/api/stock/${ticker}]`, err?.message || err);
    if (isRateLimit(err)) {
      rateLimitedUntil = Date.now() + COOLDOWN_MS;
      // Serve stale data if we have it rather than failing outright.
      if (cached) return res.json(cached.payload);
      return res.status(429).json({
        error: "Yahoo Finance is rate-limiting requests — wait a minute and try again.",
      });
    }
    const msg =
      err?.message?.includes("Not Found") || err?.name === "HTTPError"
        ? "Ticker not found on Yahoo Finance."
        : "Yahoo Finance request failed — try again.";
    res.status(502).json({ error: msg });
  }
});

app.listen(PORT, () => {
  console.log(`EW-1 estimate workbench → http://localhost:${PORT}`);
});
