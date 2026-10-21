// Module hook for scripts/pc-fill.mjs: ftusa_automation's engine imports its own
// mapping/resolvers.js and engine-support.js, which no longer carry the ProConnect
// resolvers. Point those imports (including the engine's ?t= reload imports) at ftusa/.

import { register } from "node:module";

register(
  `data:text/javascript,${encodeURIComponent(`
const OURS = ${JSON.stringify(new URL("../ftusa/", import.meta.url).href)};
const REDIRECT = /\\/ftusa_automation\\/mapping\\/(resolvers|engine-support)\\.js(\\?.*)?$/;
export async function resolve(specifier, context, next) {
  const out = await next(specifier, context);
  const m = out.url.match(REDIRECT);
  return m ? { ...out, url: OURS + m[1] + ".js" + (m[2] ?? ""), shortCircuit: true } : out;
}
`)}`,
  import.meta.url
);
