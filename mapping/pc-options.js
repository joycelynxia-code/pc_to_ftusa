// PC dropdown choices (pc-federal-dictionary.json `options` / `optionSets`) against April
// SINGLE_CHOICE options: proposed value maps and type checks for PC→April matches.

export function optionsOf(dictionary, row) {
  return row?.options ?? dictionary?.optionSets?.[row?.optionSet]?.options ?? null;
}

// "2 = Married filing jointly" → "Married filing jointly"; "AK" stays "AK".
function optionText(o) {
  const text = String(o?.text ?? o?.label ?? "");
  const m = text.match(/^\s*[A-Z0-9]+\s*=\s*(.+)$/i);
  return (m ? m[1] : text).trim();
}

function words(s) {
  return String(s ?? "")
    .toLowerCase()
    .replace(/['’]/g, "")
    .split(/[^a-z0-9]+/)
    .filter((w) => w && !["a", "an", "the", "of", "or", "and"].includes(w));
}

function similarity(a, b) {
  const A = new Set(words(a));
  const B = new Set(words(b));
  if (!A.size || !B.size) return 0;
  const hit = [...A].filter((w) => B.has(w)).length;
  return hit / new Set([...A, ...B]).size;
}

// { pcValue: aprilValue } for PC options whose text clearly names one April option (label or value).
export function proposeValueMap(pcOptions, aprilOptions) {
  const map = {};
  if (!pcOptions?.length || !aprilOptions?.length) return map;
  for (const o of pcOptions) {
    const text = optionText(o);
    const ranked = aprilOptions
      .map((a) => ({ a, s: Math.max(similarity(text, a.label), similarity(text, String(a.value).replace(/_/g, " "))) }))
      .sort((x, y) => y.s - x.s);
    const [best, next] = ranked;
    if (best && best.s >= 0.5 && best.s - (next?.s ?? 0) >= 0.2) map[String(o.value)] = best.a.value;
  }
  return map;
}

// PC controls that can't feed an April question of this type (checkbox → state, ID type → ID number).
// `converted`: the rule has a transform/valueMap, so a coded PC text field ("1=cost") can feed a choice.
export function typeConflict(row, aprilField, { converted = false } = {}) {
  const qt = aprilField?.question_type;
  if (!row || !qt) return null;
  if (row.type === "checkbox" && qt !== "YES_NO" && qt !== "MULTI_CHOICE") {
    const yesNo = (aprilField.options ?? []).every((o) => /^(yes|no|true|false)$/i.test(String(o.value)));
    if (!(qt === "SINGLE_CHOICE" && aprilField.options?.length && yesNo)) return `PC checkbox → April ${qt}`;
  }
  if (row.type === "select" && ["NUMBER", "DATE"].includes(qt)) return `PC dropdown → April ${qt}`;
  if (row.type === "select" && qt === "TEXT" && /number|_id$|_num/i.test(aprilField.data_key ?? "")) return `PC dropdown → April ${qt} (${aprilField.data_key})`;
  // A text field whose label lists its codes ("Accounting method: 1=cash, 2=accrual") is a choice too.
  const coded = /\b\w{1,2}\s*=\s*[a-z]/i.test(row.label ?? "");
  if (!converted && !coded && row.type !== "select" && row.type !== "checkbox" && qt === "SINGLE_CHOICE" && aprilField.options?.length) return `PC ${row.type} → April SINGLE_CHOICE`;
  return null;
}

// April schema fields by normalized profile path (no "profile.", no [*]).
export function aprilFieldsByPath(aprilSchema) {
  const out = new Map();
  for (const f of aprilSchema.fields ?? []) {
    for (const p of f.writes_to_profile ?? []) out.set(normAprilPath(p), f);
  }
  return out;
}

export function normAprilPath(p) {
  return String(p ?? "").replace(/^profile\./, "").replace(/\[(\*|\d+)\]/g, "");
}
