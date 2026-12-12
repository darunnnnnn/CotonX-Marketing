/**
 * What the extraction has cost so far.
 *
 *   node --experimental-strip-types scripts/cost.ts
 *
 * Every model call writes a row to gemini_usage with its token counts, so
 * this is a sum of what actually happened rather than an estimate from an
 * average message length.
 */

import { readFileSync } from "node:fs";

const DB_REF = readFileSync("secrets/marketing-db-ref", "utf8").trim();
const DB_KEY = readFileSync("secrets/erp-service-key", "utf8").trim();

const res = await fetch(`https://${DB_REF}.supabase.co/rest/v1/marketing_marketing_gemini_spend?select=*`, {
  headers: { apikey: DB_KEY, Authorization: `Bearer ${DB_KEY}` },
});
const rows = (await res.json()) as {
  model: string;
  calls: number;
  failures: number;
  prompt_tokens: number;
  output_tokens: number;
  cost_usd: number;
}[];

if (rows.length === 0) {
  console.log("No model calls yet. Nothing spent.");
  process.exit(0);
}

console.log("");
for (const row of rows) {
  console.log(`${row.model}`);
  console.log(`  calls         ${row.calls.toLocaleString()}  (${row.failures} failed)`);
  console.log(`  input tokens  ${Number(row.prompt_tokens).toLocaleString()}`);
  console.log(`  output tokens ${Number(row.output_tokens).toLocaleString()}`);
  console.log(`  cost          $${Number(row.cost_usd).toFixed(4)}`);
}

const total = rows.reduce((sum, row) => sum + Number(row.cost_usd), 0);
console.log(`\nTOTAL SPENT: $${total.toFixed(4)}\n`);
