# MacroPulse v0.1.0 — Live Macro, Crypto & SEC EDGAR Data API

Zero-key, zero-dependency Cloudflare Worker & interactive GitHub Pages dashboard ingesting live public market and macroeconomic feeds:
- **Coinbase Public API**: Live `BTC-USD`, `ETH-USD`, `SOL-USD` spot prices, 24h change %, and intraday range %.
- **FRED Public CSV**: Live 10Y Treasury (`DGS10`), 2Y Treasury (`DGS2`), Fed Funds (`DFF`), VIX (`VIXCLS`), and 2s10s yield-curve regime (`INVERTED` / `FLAT` / `NORMAL`).
- **SEC EDGAR Public API**: Live recent `10-K`, `10-Q`, and `8-K` filings by CIK.
- **Oracle Snapshots (`GET /v1/snapshot`)**: Unified cross-asset macro + crypto JSON snapshot with deterministic `receipt_sha256`.
- **Quantitative Forecast Evaluator (`POST /v1/forecast`)**: Implied % move, VIX-scaled horizon volatility, z-score, conviction band, macro risk tilt, and strict `413 >100KB` / `400` bad JSON guards.

## Endpoints
- `GET /health`
- `GET /openapi.json`
- `GET /v1/crypto`
- `GET /v1/macro`
- `GET /v1/sec?cik=0000320193`
- `GET /v1/snapshot`
- `POST /v1/forecast`

## Run Tests
```bash
node --test test/worker.test.mjs
```
