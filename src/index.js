#!/usr/bin/env node
/**
 * Smart402 MCP server — Solana smart-money tracking over MCP (stdio).
 *
 * Each tool call is one paid Smart402 call (USDC via x402: $0.02 settled
 * on Base, $0.01 on Solana, $0.01 on Polygon), unless MCP_DEMO=1 is set,
 * in which case calls go to SMART402_BASE_URL with header
 * `X-PAYMENT: demo` (local DEMO_MODE=1 only).
 *
 * Env:
 *   SMART402_KEYFILE     payer keyfile (0x EVM private-key text, Solana CLI
 *                        keypair JSON, or base58 secret) — paid mode only
 *   SMART402_PAY_NETWORK settlement network preference: base|solana|polygon
 *                        (default base; must match the keyfile type)
 *   SMART402_BASE_URL    API base URL (default https://smart.zero-orbit.online)
 *   MCP_DEMO=1           demo mode, no keyfile, no payment
 *   SOLANA_RPC_URL       optional custom Solana RPC for building payment txs
 *
 * Note: /api/smart-wallets carries a free trial on the API side (10 free
 * calls per client IP per UTC day); the MCP client still pays per call in
 * paid mode — the trial applies to direct unpaid HTTP calls.
 */
process.env.NODE_USE_ENV_PROXY ??= "1";

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { buildPayingFetch, callEndpoint, toToolResult } from "./x402-client.js";

// Lazy payment-client init: tools/list works with no env set (registry
// crawlers, config checks); the keyfile is only required on the first call.
let ctxPromise = null;
function getCtx() {
  if (!ctxPromise) {
    ctxPromise = buildPayingFetch({
      prefix: "SMART402",
      defaultBaseUrl: "https://smart.zero-orbit.online",
    }).then((ctx) => {
      console.error(`[smart402-mcp] base=${ctx.baseUrl} mode=${ctx.mode}`);
      return ctx;
    });
  }
  return ctxPromise;
}

const server = new McpServer({ name: "smart402-mcp", version: "1.0.0" });

function tool(name, path, description, inputSchema) {
  server.registerTool(name, { title: name, description, inputSchema }, async (args) =>
    toToolResult(await (async () => { const { fetchImpl, baseUrl } = await getCtx(); return callEndpoint(fetchImpl, baseUrl, path, args); })())
  );
}

tool(
  "smart_money_feed",
  "/api/smart-money-feed",
  "Live smart-money feed in one Smart402 call ($0.02 Base / $0.01 Solana / $0.01 Polygon via x402): the curated profitable-wallet set's most recent priced swaps (SOL or USD-stable leg), merged newest-first — wallet, side, token + symbol, amounts, USD value, timestamp, signature. Cached server-side for 120s.",
  {
    limit: z
      .number()
      .int()
      .min(1)
      .max(50)
      .optional()
      .describe("Max feed entries to return (default 25)"),
    minUsd: z
      .number()
      .min(0)
      .optional()
      .describe("Minimum trade size in USD (default 100)"),
  }
);

tool(
  "wallet_score",
  "/api/wallet-score",
  "Any Solana wallet's realized PnL + 0-100 score in one Smart402 call ($0.02 Base / $0.01 Solana / $0.01 Polygon via x402): average-cost PnL in SOL over the wallet's most recent 100 swaps, win rate, closed round-trips, top tokens by realized PnL, open positions with cost basis. Score = PnL 40 + win rate 35 + activity 15 + recency 10; wallets with no closed round-trip cap at 55. Sells of positions opened before the window count proceeds at zero cost basis (disclosed in the response).",
  {
    wallet: z.string().describe("Solana wallet address (base58)"),
  }
);

tool(
  "token_smart_money",
  "/api/token-smart-money",
  "What the curated smart-money set is doing in one Solana token, in one Smart402 call ($0.02 Base / $0.01 Solana / $0.01 Polygon via x402): per-wallet buys/sells in SOL, net flow, current holding + balance, plus the set-wide aggregate (buyers, sellers, holders, net SOL/USD). Answers 'are smart wallets accumulating or exiting this token, and who still holds it'. Cached server-side for 300s; a cold call can take up to ~60s.",
  {
    token: z.string().describe("SPL token mint address (base58)"),
  }
);

tool(
  "smart_wallets",
  "/api/smart-wallets",
  "The curated smart-money wallet set in one Smart402 call ($0.02 Base / $0.01 Solana / $0.01 Polygon via x402): the snapshot leaderboard the set was selected on — realized PnL (SOL + USD), win rate, round-trips, swaps, 0-100 score — best first, with the curation snapshot date and window. Wallets enter the set only with >=5 closed round-trips, win rate >=0.55 and net PnL > +2 SOL under the published method. (Direct HTTP callers get 10 free calls/IP/day on this endpoint; MCP calls pay per call.)",
  {}
);

await server.connect(new StdioServerTransport());
