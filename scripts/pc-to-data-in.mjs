#!/usr/bin/env node
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { toDataIn } from "../lib/pc-to-april/data-in.js";

const ROOT = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const ids = process.argv.slice(2);
if (!ids.length) {
  console.error("Usage: node scripts/pc-to-data-in.mjs <aprilId>...");
  process.exit(1);
}

for (const id of ids) {
  const runDir = path.join(ROOT, "runs", id);
  const src = JSON.parse(await readFile(path.join(runDir, "payload.json"), "utf8"));
  const out = toDataIn(src);
  const dest = path.join(runDir, "data-in-payload.json");
  await writeFile(dest, `${JSON.stringify(out, null, 2)}\n`);
  const u = out.userData ?? {};
  const jobs = (u.primary?.employment?.jobs?.length ?? 0) + (u.spouse?.employment?.jobs?.length ?? 0);
  const biz = (u.primary?.businessInfo?.businesses?.length ?? 0) + (u.spouse?.businessInfo?.businesses?.length ?? 0);
  const div = (u.primary?.investmentIncome?.dividendsAndDistributionsForms1099DIV?.length ?? 0)
    + (u.spouse?.investmentIncome?.dividendsAndDistributionsForms1099DIV?.length ?? 0);
  const int = (u.primary?.investmentIncome?.interestIncomeForms1099INT?.length ?? 0)
    + (u.spouse?.investmentIncome?.interestIncomeForms1099INT?.length ?? 0);
  const b = (u.primary?.investmentIncome?.capitalAssets8949?.length ?? 0)
    + (u.spouse?.investmentIncome?.capitalAssets8949?.length ?? 0);
  console.log(`${id}  ${u.filing?.filingStatus} ${u.filing?.stateFiledIn}  w2=${jobs} int=${int} div=${div} 8949=${b} schC=${biz} dep=${u.dependents?.length ?? 0} → ${dest}`);
}
