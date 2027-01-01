// Read-only check of seven running sites. Changes nothing and needs no staff codes.
//   npm run check:deploy                 the origins in KEYSTONE_ORIGIN_* (or the local ones)
import { readOrigins, SITE_IDS } from "../build/server/origins.js";

const origins = readOrigins(process.env);
let failed = 0;
const check = (name, passed) => {
  if (!passed) failed++;
  console.log(`  ${passed ? "ok  " : "FAIL"} ${name}`);
};
// A sleeping free-plan service takes about a minute to answer.
const get = (url) => fetch(url, { redirect: "manual", signal: AbortSignal.timeout(90_000) });

for (const id of SITE_IDS) {
  const origin = origins[id];
  console.log(`${id}  ${origin}`);
  try {
    check("answers its health check", (await get(`${origin}/healthz`)).ok);
    const reply = await get(`${origin}/agent-manifest.json`);
    const manifest = await reply.json();
    check("serves its own manifest, readable across origins", manifest.networks?.[0]?.name === id && reply.headers.get("access-control-allow-origin") === "*");
    const network = await get(`${origin}/${id}.network.json`);
    check("serves its agent network, readable across origins", network.ok && network.headers.get("access-control-allow-origin") === "*");
    if (origin.startsWith("https:")) check("requires HTTPS on later visits", reply.headers.has("strict-transport-security"));
    const policy = (path) => get(`${origin}${path}`).then((r) => r.headers.get("content-security-policy") ?? "");
    if (id === "keystone") {
      const expected = SITE_IDS.filter((s) => s !== "keystone").map((s) => origins[s]).sort();
      check("allows exactly the six configured organisation origins", JSON.stringify([...manifest.allowed_peers].sort()) === JSON.stringify(expected));
      const { model } = await (await get(`${origin}/api/config`)).json();
      console.log(`  note agents run on: ${model ?? "the scripted router (not AI)"}`);
    } else {
      check("only Keystone may frame its bridge", (await policy("/bridge/action-bridge.html")).includes(origins.keystone));
      check("nobody may frame its staff console", (await policy("/")).includes("frame-ancestors 'none'"));
      const rules = await get(`${origin}/api/contract`);
      const contract = await rules.json();
      check("publishes its own rules, to its own origin only", contract.organisation?.id === id && !rules.headers.has("access-control-allow-origin"));
      check("shows no request records without a staff sign-in", (await get(`${origin}/api/requests`)).status === 401);
    }
  } catch (error) {
    check(`could be checked (${error.cause?.code ?? error.message})`, false);
  }
}
console.log(failed ? `${failed} checks failed` : "All checks passed");
process.exit(failed ? 1 : 0);
