# EW–1 · Estimate Workbench

A Teenage Engineering-styled stock estimate workbench. Enter a ticker, pull live analyst
consensus (EPS & revenue estimates) plus historical actuals from Yahoo Finance, edit any
assumption, and price the stock with a forward P/E fader. Trailing P/E, forward P/E, PEG,
EPS CAGR and revenue growth recompute live as you type.

## Quick start

```bash
npm install
npm start
# → h@ttp://localhost:3000
```

Requires Node 18+.

## Architecture

```
ew1-estimate-workbench/
├── server.js          Express server + Yahoo Finance data layer (yahoo-finance2)
├── public/
│   └── index.html     The workbench UI (vanilla JS, zero frontend dependencies)
├── package.json
└── README.md
```

The frontend never talks to Yahoo directly — Yahoo's endpoints block browser CORS and
require crumb/cookie authentication. The server handles all of that via
[`yahoo-finance2`](https://github.com/gadicc/node-yahoo-finance2) and exposes one endpoint:

```
GET /api/stock/:ticker
```

which returns everything in one payload:

| Field         | Source (Yahoo module)                  | Notes                                    |
|---------------|----------------------------------------|------------------------------------------|
| `price`, `name`, `currency`, `ttmEps` | `quote`               | Real-time/delayed quote                   |
| `fiscalYears` | `quoteSummary → earningsTrend` (`0y`, `+1y`) | Consensus EPS & revenue, current + next FY |
| `quarters`    | `earningsTrend` (`0q`, `+1q`)          | Consensus for current + next quarter      |
| `ltGrowthPct` | `earningsTrend` (`+5y`)                | Long-term EPS growth estimate             |
| `history`     | `fundamentalsTimeSeries` (annual)      | Past ~4 FY actual diluted EPS & revenue   |

## Features

- **Annual module** — one continuous timeline: actual fiscal years (`·A`, read-only)
  flowing into consensus estimates (`·E`, editable). Overrides turn orange;
  double-click a cell to reset to consensus.
- **Extend** — Yahoo only publishes two estimate years; the `+ EXTEND ONE FY` button
  appends a further year (`·X`) extrapolated at the last growth rate, fully editable.
- **Quarterly module** — separate table for near-term prints; never feeds the
  pricing engine.
- **Pricing engine** — target forward P/E fader (5×–60×) × your chosen basis-year EPS
  → implied price, with the calculation spelled out and an upside/downside gauge
  vs. the live quote. Reacts on every keystroke.
- **Price override** — the quote can be corrected manually; the display flags
  `MANUAL OVERRIDE`.
- **Charts** — EPS history+estimate bars (consensus ghosted behind your edits),
  revenue trajectory (solid history → dashed estimate path), and a YoY growth chart
  with EPS vs. revenue growth per year.

## Metric definitions

- **Fwd P/E** = price ÷ consensus (or edited) EPS for the given fiscal year
- **EPS CAGR** = compound growth across the estimate years shown
- **PEG** = fwd P/E (FY1) ÷ EPS CAGR; falls back to Yahoo's long-term growth estimate
  when only one estimate year is available
- **Implied price** = target fwd P/E × basis-year EPS

## Limitations & honest caveats

- Yahoo's endpoints are **unofficial and unauthenticated** — they can change or
  rate-limit without notice. `yahoo-finance2` tracks changes, but breakage is possible.
- Consensus figures can lag analyst revisions by days; always cross-check against
  a second source before acting on a number.
- Yahoo publishes only **two forward fiscal years** (vs. three or more on paid data);
  use EXTEND + your own judgment beyond that.
- Historical EPS comes from `fundamentalsTimeSeries` diluted EPS and can differ from
  the "adjusted" EPS basis analysts estimate against — mind the GAAP vs. non-GAAP gap,
  especially for heavy SBC issuers.
- Not investment advice. Research tool only.

## License

MIT
