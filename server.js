import express from "express";
import yahooFinance from "yahoo-finance2";

// Silence the non-critical survey notice.
yahooFinance.suppressNotices(["yahooSurvey"]);

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.static("public"));

const toB = (v) => (v === null || v === undefined || isNaN(v) ? null : v / 1e9);
const numOrNull = (v) =>
  v === null || v === undefined || isNaN(Number(v)) ? null : Number(v);

/**
 * GET /api/stock/:ticker
 * One call returns everything the workbench needs:
 * { ticker, name, currency, price, priceAsOf, ttmEps, ltGrowthPct,
 *   history: [{label, eps, revenueB}],        // past fiscal years, actuals
 *   fiscalYears: [{label, eps, revenueB}],    // current + next FY consensus
 *   quarters: [{label, eps, revenueB}] }      // current + next quarter consensus
 */
app.get("/api/stock/:ticker", async (req, res) => {
  const ticker = String(req.params.ticker || "").trim().toUpperCase();
  if (!/^[A-Z0-9.\-^]{1,10}$/.test(ticker)) {
    return res.status(400).json({ error: "Invalid ticker." });
  }

  try {
    const fiveYearsAgo = new Date(Date.now() - 5.5 * 365 * 24 * 3600 * 1000);

    const [quote, summary, fundamentals] = await Promise.all([
      yahooFinance.quote(ticker),
      yahooFinance.quoteSummary(ticker, { modules: ["earningsTrend"] }),
      yahooFinance
        .fundamentalsTimeSeries(ticker, {
          period1: fiveYearsAgo,
          type: "annual",
          module: "financials",
        })
        .catch(() => null), // history is nice-to-have; don't fail the request
    ]);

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
    const qLabel = (t) => {
      const d = t?.endDate ? new Date(t.endDate) : null;
      if (!d) return null;
      const q = Math.floor(d.getMonth() / 3) + 1;
      return `Q${q} ${d.getFullYear()}`;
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

    const quarters = [
      estRow(byPeriod["0q"], qLabel),
      estRow(byPeriod["+1q"], qLabel),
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

    res.json({
      ticker,
      name,
      currency,
      price,
      priceAsOf,
      ttmEps,
      ltGrowthPct,
      history,
      fiscalYears,
      quarters,
      sources: ["yahoo: quote", "yahoo: earningsTrend", "yahoo: fundamentals"],
      asOf: new Date().toISOString().slice(0, 10),
    });
  } catch (err) {
    const msg =
      err?.message?.includes("Not Found") || err?.name === "HTTPError"
        ? "Ticker not found on Yahoo Finance."
        : "Yahoo Finance request failed — try again.";
    console.error(`[/api/stock/${ticker}]`, err?.message || err);
    res.status(502).json({ error: msg });
  }
});

app.listen(PORT, () => {
  console.log(`EW-1 estimate workbench → http://localhost:${PORT}`);
});
