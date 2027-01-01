# Keystone

> When every organisation's rules make sense individually, but together they leave you with no way
> forward, Keystone finds the permission that could unlock your goal.

Keystone is a cross-organisation constraint solver and permission path planner. It works on data a
**scenario** provides: independent organisations, the rules each one owns and publishes from its own
origin, goal types, follow-up questions, permissions, prerequisites, fees, times and approvers.

One scenario is implemented: **Alder Vale: Home food business**, a fictional town where six
organisations (28 rules) each control part of selling home-baked bread. Keystone cannot investigate
goals outside the scenarios it ships with, and says so.

A typed goal is first matched on Keystone's server, by fixed word patterns, against what each scenario's rules cover:

- **supported**: the reading is shown for you to confirm;
- **partly supported**: what can and cannot be investigated is listed first;
- **unsupported**: nothing is contacted and there is no verdict.

For a goal in an open scenario, Keystone:

1. works out from your goal which organisations have a say, and why;
2. asks each one's agent through the Open Agentic Web (OAW) runtime, with your consent, finding
   more organisations as rules point to them;
3. computes, in code, every way of reaching the goal: open, needs permission, uncertain, not
   verified, depends on your answer, or closed, and every smallest set of approvals that works;
4. sends a request to the owner only when you choose, and recalculates from what owners publish;
5. tells you what changed: a new decision, an amended policy, an out-of-date approval, or an
   organisation that has gone offline.

No model ever decides what is possible. All organisations and rules are invented. This is not legal
advice.

## Run it

Needs Node 22.9 or later.

```
npm install
npm start
```

Open http://127.0.0.1:4600/ (use this address, not `localhost:4600`).

| Site | Address |
| --- | --- |
| Keystone | http://127.0.0.1:4600 |
| Health Department | http://localhost:4601 |
| Landlord | http://localhost:4602 |
| Insurer | http://localhost:4603 |
| Farmers' Market | http://localhost:4604 |
| Town Council | http://localhost:4605 |
| Shared Kitchen | http://localhost:4606 |

`npm start` prints a staff access code for each organisation. Locally a new code is made at every
start unless you set one (see Settings).

### Demo

1. Under **Explore a demonstration** open **Alder Vale: Home food business** (or go straight to
   `/?scenario=alder-vale`), then **Investigate my goal** and answer the six consent cards. Two rounds: the insurer appears only
   because a market rule asks for insurance.
2. Answer **No** to "more than 40 loaves a week". The paths narrow.
3. Open **Sell at the farmers' market · own kitchen**: the chain, what blocks it, one path of three
   approvals.
4. Ask the landlord, the council and the market (one window each). Approve each in that
   organisation's console, then **Check again for changes**. Two approvals are not enough; the third
   opens the stall.
5. **The 30-second moment:** in the landlord's console choose **Publish the amendment**, then check
   again. Keystone reports the change, marks the old approval out of date, closes the route and shows
   what to ask for now.
6. In the insurer's console take the service **offline** and check again: the ways it has a say over
   become "not verified", the others are still answered.

Decisions are saved in `data/`. `npm run reset` clears them.

## With a real AI model

Set `KEYSTONE_LLM_API_KEY` and `KEYSTONE_LLM_MODEL` (an OpenAI-compatible service with tool
calling). Keystone's manifest then names Keystone's own server as a site-paid router
(`publisher_funded`, OAW §4), so its agent, its goal analyst and the organisations' agents run on
that model. The server adds the key; the browser never receives it. The same model reads typed goals
and rules, which you confirm before use.

| Step | With a model | Without one |
| --- | --- | --- |
| Choosing the next agent or tool | the model | a scripted router (`src/server/scripted.ts`), **not AI** |
| Which organisations must be read, and why | code | code |
| Reading a typed goal or rule | the model, checked by code | fixed word patterns |
| Feasibility, repair paths, costs, changes | code | code |

This has been tested only against a fake provider, **not a real model**. A model may choose tools
badly. Keystone then shows an organisation as not read; it does not guess.

### With Ollama, on your own computer

Install [Ollama](https://ollama.com), run `ollama pull qwen3:4b`, and put this in `.env`:

```
KEYSTONE_LLM_API_KEY=ollama
KEYSTONE_LLM_MODEL=qwen3:4b
KEYSTONE_LLM_BASE_URL=http://127.0.0.1:11434/v1
```

Ollama ignores the key, but Keystone wants both settings. There is no usage bill. This works only
where Ollama runs beside Keystone: a public deployment cannot reach a model on your computer.

To test a real model (with a hosted one, this uses your credit; put the key in the environment, never in a file you commit):

```
npm run build
KEYSTONE_LLM_API_KEY=… KEYSTONE_LLM_MODEL=… npm run e2e:model
```

It records what the model called beside what the planner listed, plants instructions in one
organisation's rules, and writes `real-model-report.json`. Without a key it says `NOT RUN`.
Against Groq it waits 20 seconds between agent turns, and against Gemini 8, to stay within per-minute limits, so allow
up to 20 minutes (`KEYSTONE_PACE_SECONDS` changes this). One run makes roughly 60 model requests.

[docs/agent-workflow.md](docs/agent-workflow.md) lists every step and whether the model, the code,
the person or an organisation performs it. Keystone does **not** discover organisations on its own:
the six addresses are a fixed list, and code chooses which of them to ask.

## Settings

Put these in the environment or in a `.env` file (see `.env.example`). None is needed locally.

| Variable | Purpose |
| --- | --- |
| `KEYSTONE_STAFF_CODE_HEALTH`, `_LANDLORD`, `_INSURER`, `_MARKET`, `_COUNCIL`, `_COMMISSARY` | Staff access codes, at least 12 characters. **Required on a public address.** |
| `KEYSTONE_ORIGIN_KEYSTONE`, `_HEALTH`, `_LANDLORD`, `_INSURER`, `_MARKET`, `_COUNCIL`, `_COMMISSARY` | Public origins. Set all seven or none. Needed at build **and** run time. |
| `PORT` | Listen on one port and choose the site by host name. Hosting platforms set it. |
| `KEYSTONE_SITE` | With `PORT`: serve one site only (`keystone`, `health`, `landlord`, `insurer`, `market`, `council`, `commissary`). |
| `KEYSTONE_DATA` | Folder for requests and decisions. Default `data/`. |
| `KEYSTONE_LLM_API_KEY`, `KEYSTONE_LLM_MODEL` | Optional model for the agents and sentence reading. Set both or neither. Server only. |
| `KEYSTONE_LLM_BASE_URL` | OpenAI-compatible base URL. Default `https://api.groq.com/openai/v1`. |

## Deploy

Each site needs its own HTTPS origin, and the organisations need a running server to record
decisions, so static hosting is not enough. `render.yaml` describes seven Render web services.

1. Push this folder to a GitHub repository.
2. In `render.yaml`, check the seven addresses in `keystone-origins`.
3. In Render: **New → Blueprint**, pick the repository and apply. Leave the model variables empty
   unless you want a model.
4. Render may add a suffix to a taken service name. If any address differs from step 2, correct it in
   the `keystone-origins` group and redeploy **all seven** (addresses are written into the build).
5. In each organisation service, read `KEYSTONE_STAFF_CODE_…` under **Environment**. Give judges the
   codes privately, for example in the submission notes, not in the public repository.
6. With the seven origins in the environment, run `npm run check:deploy`. It only reads.
7. Verify the whole flow (this **resets every organisation's records**):

```
E2E_REMOTE=1 KEYSTONE_ORIGIN_KEYSTONE=https://… (all seven) KEYSTONE_STAFF_CODE_LANDLORD=… (all six) python e2e/run.py
```

On Render's free plan a service sleeps after 15 idle minutes, takes about a minute to wake, and loses
its saved decisions. Before a demo set the origins in `.env` and run `npm run wake`. For judging that
happens at an unknown time, use a paid instance for that period.

With your own domain you can instead run one server with `PORT`, point seven subdomains at it and set
the seven origins.

## Test it

```
npm test            # solver (incl. brute force), contracts, approval security, model router, parsing
pip install playwright && playwright install chromium
npm run e2e         # real browser, seven local origins
npm run e2e:https   # the same over HTTPS on seven made-up host names (needs openssl)
```

## How it works

| Part | Where |
| --- | --- |
| Rule contract `keystone.rules/v2` and its validator | `src/core/contract.ts` |
| What a remit (directory entry) is | `src/core/directory.ts` |
| Is this goal covered at all (server) | `src/server/coverage.ts` |
| May this be investigated (server) | `src/server/admission.ts`, `POST /api/investigation` |
| The shape of a scenario, and the list of scenarios | `src/scenarios/types.ts`, `index.ts` |
| Alder Vale's organisations, goals, questions and wording (public) | `src/scenarios/alder-vale/scenario.ts` |
| Deterministic solver | `src/core/solver.ts` |
| What changed between two checks | `src/core/diff.ts` |
| Simulated organisations' rules, permits and amendments | `src/scenarios/alder-vale/contracts.ts` (server only) |
| OAW runtime gateway (consent, receipts) | `src/app/gateway.ts` |
| Site manifests and agent networks | `scripts/build.mjs` |
| Staff sign-in, owner records, model router | `src/server/` |

**Solver.** Rules are conjunctive: "never all of A" or "if all of A then all of B". For each way of
reaching the goal, forward chaining finds the facts that must hold, and every unmet one is listed.
Repair paths are found by trying permit subsets from smallest to largest, in an order that respects
prerequisites; each is inclusion-minimal. Above 16 relevant permits it refuses to answer. An
unanswered question is tried both ways, and only paths that work either way are offered. Tests
compare it with an independent brute force on 1,500 random rule sets.

**Cost.** Days are the longest chain of dependent approvals (unrelated ones run side by side); fees
are summed. Both are the organisations' own stated figures, not predictions.

**"Which rules matter most?"** lifts one rule at a time and solves again. It is a what-if, not a
permission.

**Trust.** Which organisation a document came from is decided by its address. A document that claims
another identity, rules outside its owner's remit, or waives another's rule is rejected. There is no
approve action.

## Adding a scenario

Add a folder under `src/scenarios/` with `scenario.ts` (public) and `contracts.ts` (server only), then
list them in `src/scenarios/index.ts` and `contracts.ts`. Organisation ids and ports must be unique
across scenarios. Also needed for a new set of organisations, and not yet automatic: their
`KEYSTONE_ORIGIN_*` and staff-code entries in `render.yaml` and the test scripts. The engine assumes
facts about the person start with `you.`, and lays options out on at most two sets of choices. This
path has **not** been proven with a second scenario.

## Security

### What the server enforces about goals, and what it cannot

If what you wrote and what is selected or answered disagree (another way of selling, a refused
kitchen, "I rent" against "I do not rent", a loaf count on the other side of 40), nothing starts
and you are asked which you meant. A model's reading is held to the same test. This is word
matching: it catches plain contradictions, not every way of saying one, which is why you still
confirm the reading yourself. A preset goal has no sentence to contradict.

Before every investigation, including a re-check, the page asks `POST /api/investigation`. The server
checks the scenario, the goal, its choices and the answers against the registered definitions, works
out coverage itself, refuses fields such as `supported: true`, and builds the goal the solver runs on.
The shipped page contacts no organisation and names none to its agents without that clearance.

This is **not** enforcement against a modified client. Discovery and the solver run in the visitor's
browser, as OAW intends, and each organisation publishes its rules for anyone to read. Someone who
rewrites the page, or calls an organisation directly, is not stopped by Keystone's server. The model
router also does not know which goal an agent turn belongs to; it is limited by origin, tool names
and rate. Choosing a preset goal again after an investigation re-solves it in the page on rules
already read.

- A request is anonymous and can only create a pending record; asking twice creates nothing new.
- Listing, deciding, changing policy and resetting need a staff session: the organisation's access
  code, then a two-hour `HttpOnly`, `SameSite=Strict` cookie (`Secure` over HTTPS).
- Changes are accepted only from the organisation's own origin, with validated fields and ids.
- A decision is bound to the terms it was made on. If they change it becomes out of date, and an old
  pending request cannot be approved.
- Staff consoles cannot be framed. Only Keystone can frame an organisation's bridge page.
- The model router accepts only Keystone's origin and tool names, fixes the model and size, and is
  rate limited (60 a minute per caller, 1,500 a day).

## What is real and what is simulated

- Coverage matching is keyword patterns, not understanding. It can miss a relevant wording or call a
  goal partly covered when it is not; that is why nothing runs before you confirm.

Real: seven separate origins, agent manifests and networks, loading each listed peer from its own origin, consent cards, the
cross-origin action bridge, the request window, owner-side records, staff sign-in, policy changes,
the solver.

Simulated or limited:

- **Organisations, rules, permits and approvals** are invented. Amendments are prepared in advance;
  staff only publish or withdraw them.
- **Without a key, no AI is used.** With one, only a fake provider has been tested.
- **The model router can be called by a script** that forges the Origin header. The limits cap the
  cost; use a key with its own spending limit.
- **One shared code per organisation.** No staff accounts or audit of who decided. Sessions end when
  the server restarts.
- **Shared demo state.** All visitors see the same requests, decisions and policy until staff reset.
- **Six consent cards** on a first investigation, one per organisation, by design of the runtime.
- **Not yet deployed.** Nothing has been tested on a public host.
- **Fixed vocabulary** (`src/scenarios/alder-vale/scenario.ts`). Rules cannot say "either X or Y is required".
- Not production grade.

## Third-party code

`vendor/agentify-website/` is copied unmodified from
[cognizant-ai-labs/agentic-web](https://github.com/cognizant-ai-labs/agentic-web) (see
`UPSTREAM.txt` there). The build layout and the scripted-router idea follow the Relay Desk example
project (Apache-2.0); the code here is our own.

## Fonts

The pages use Newsreader and Instrument Sans, served from each site's own `fonts/` folder. Both are
under the SIL Open Font License 1.1; the licence texts are in `web/app/fonts/`.
