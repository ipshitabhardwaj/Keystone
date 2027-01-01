"""Drive the real app in Chromium across five origins. Run after `npm run build`.

    python e2e/run.py          local, five ports (needs: pip install playwright && playwright install chromium)
    python e2e/https.py        the same checks over HTTPS on five host names, on this computer
    E2E_REMOTE=1 python e2e/run.py
                               against a deployment: set the seven KEYSTONE_ORIGIN_* and the
                               six KEYSTONE_STAFF_CODE_*. It RESETS every organisation's demo data.

Set CHROMIUM to use an already installed browser binary, SHOTS to keep screenshots.
"""
import json, os, secrets, shutil, socket, ssl, subprocess, tempfile, time, urllib.error, urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parent.parent
def origin_of(site, port, host="localhost"):
    return os.environ.get(f"KEYSTONE_ORIGIN_{site.upper()}", f"http://{host}:{port}")


KEYSTONE = origin_of("keystone", 4600, "127.0.0.1")
ORGS = {site: origin_of(site, port) for site, port in
        [("health", 4601), ("landlord", 4602), ("insurer", 4603), ("market", 4604), ("council", 4605), ("commissary", 4606)]}
REMOTE = os.environ.get("E2E_REMOTE") == "1"
SIMULATED = os.environ.get("E2E_SIMULATED_HTTPS") == "1"
CODES = {site: os.environ.get(f"KEYSTONE_STAFF_CODE_{site.upper()}") or secrets.token_urlsafe(18) for site in ORGS}
CONTEXT = ssl.create_default_context()
if SIMULATED:
    # Made-up *.test names with a throwaway certificate, served by this computer.
    real_lookup = socket.getaddrinfo
    socket.getaddrinfo = lambda host, *a, **k: real_lookup("127.0.0.1" if host.endswith(".test") else host, *a, **k)
    CONTEXT.check_hostname, CONTEXT.verify_mode = False, ssl.CERT_NONE
urllib.request.install_opener(urllib.request.build_opener(urllib.request.ProxyHandler({}) if SIMULATED else urllib.request.ProxyHandler(),
                                                          urllib.request.HTTPSHandler(context=CONTEXT)))
SHOTS = os.environ.get("SHOTS")
data = tempfile.mkdtemp(prefix="keystone-e2e-")
checks = []


def check(name, condition):
    checks.append(name)
    if not condition:
        raise AssertionError(name)
    print("  ok", name)


def serve(extra={}):
    if REMOTE:
        return None
    env = {**os.environ, **extra, "KEYSTONE_DATA": data, **{f"KEYSTONE_STAFF_CODE_{k.upper()}": v for k, v in CODES.items()}}
    process = subprocess.Popen(["node", "build/server/serve.js"], cwd=ROOT, env=env, stdout=subprocess.DEVNULL)
    for _ in range(100):
        if process.poll() is not None:
            raise RuntimeError("server exited; is a port already in use?")
        try:
            urllib.request.urlopen(KEYSTONE + "/", timeout=1)
            return process
        except OSError:
            time.sleep(0.1)
    raise RuntimeError("server did not start")


def stop(process):
    if process is None:
        return
    process.terminate()
    process.wait(timeout=10)


def get(url, cookie=None):
    return json.load(urllib.request.urlopen(urllib.request.Request(url, headers={"Cookie": cookie} if cookie else {}), timeout=90))


def post(url, body, origin, cookie=None):
    headers = {"Content-Type": "application/json", "Origin": origin, **({"Cookie": cookie} if cookie else {})}
    try:
        return urllib.request.urlopen(urllib.request.Request(url, json.dumps(body).encode(), headers), timeout=90).status
    except urllib.error.HTTPError as error:
        return error.code


def staff_cookie(site):
    request = urllib.request.Request(ORGS[site] + "/api/login", json.dumps({"code": CODES[site]}).encode(),
                                     {"Content-Type": "application/json", "Origin": ORGS[site]})
    return urllib.request.urlopen(request, timeout=90).headers["Set-Cookie"].split(";")[0]


def records(site):
    return get(ORGS[site] + "/api/requests", staff_cookie(site))


def shot(page, name):
    if SHOTS:
        page.screenshot(path=f"{SHOTS}/{name}.png", full_page=True)


DEMO = "/?scenario=alder-vale"


def investigate(page):
    """Click investigate, allow every consent card as it appears, and return the origins asked for."""
    seen = []
    page.click("#read")
    expect(page.locator("#read")).to_be_disabled()
    deadline = time.time() + 120
    while time.time() < deadline:
        if page.locator("#consent").is_visible():
            seen.append(page.inner_text("#consent-origin"))
            page.click('#consent button[value="always"]')
        elif page.locator("#read").is_enabled():
            return seen
        page.wait_for_timeout(100)
    raise AssertionError("the investigation did not finish: " + page.inner_text("#steps"))


def request_permit(page, context, permit):
    page.click(f'#repairs button[data-permit="{permit}"]')
    expect(page.locator("#popup-prompt")).to_be_visible(timeout=30000)
    with context.expect_page() as info:
        page.click("#popup-open")
    popup = info.value
    popup.wait_for_load_state()
    origin = popup.url.split("/bridge/")[0]
    confirm = popup.get_by_role("button", name="Confirm actions")
    expect(confirm).to_be_visible(timeout=20000)
    text = popup.inner_text("body")
    shot(popup, "popup")
    confirm.click()
    # Recording it is followed by a fresh read of what the owners now say.
    expect(page.locator("#status")).to_have_text("Recorded by the organisation as pending.", timeout=90000)
    return origin, text


def console(context, errors, site):
    page = context.new_page()
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.goto(ORGS[site] + "/")
    if page.locator("#signin").is_visible() or not page.locator("#staff").is_visible():
        expect(page.locator("#signin")).to_be_visible()
        page.fill("#code", CODES[site])
        page.click("#login button")
    expect(page.locator("#staff")).to_be_visible()
    return page


def approve(context, errors, site):
    page = console(context, errors, site)
    expect(page.locator("#inbox .request.pending")).to_have_count(1)
    page.get_by_role("button", name="Approve").click()
    expect(page.locator("#inbox .request.pending")).to_have_count(0)
    page.close()


server = serve()
if REMOTE:
    for site in ORGS:
        assert post(ORGS[site] + "/api/reset", {}, ORGS[site], staff_cookie(site)) == 200, f"could not reset {site}"
try:
    with sync_playwright() as playwright:
        options = {"executable_path": os.environ["CHROMIUM"]} if os.environ.get("CHROMIUM") else {}
        if SIMULATED:
            options["args"] = ["--host-resolver-rules=MAP *.test 127.0.0.1", "--no-proxy-server"]
        browser = playwright.chromium.launch(**options)
        context = browser.new_context(viewport={"width": 1180, "height": 900}, ignore_https_errors=SIMULATED)
        errors, requests = [], []
        context.on("request", lambda r: requests.append((r.method, r.url)))
        page = context.new_page()
        page.on("pageerror", lambda e: errors.append(str(e)))
        print("the front page")
        page.goto(KEYSTONE + "/")
        expect(page.locator("#demos li")).to_have_count(1)
        front = page.inner_text("body").lower()
        leaked = [w for w in ["sourdough", "bake", "baking", "bread", "loaves", "landlord", "market", "birchwood", "cedar mutual",
                              "dunmore", "millrace", "town council", "health department"] if w in front]
        check(f"the front page says nothing about the demonstration's subject {leaked}", not leaked)
        check("no scenario question or organisation is shown", page.locator("#questions fieldset").count() == 0 and page.locator("#orgs .card").count() == 0)
        shot(page, "0-front")

        def ask(text):
            page.fill("#open-text", text)
            page.click("#open-form button")
            return page.locator("#coverage [data-coverage]").get_attribute("data-coverage")

        check("an unrelated goal is unsupported", ask("Rent out a spare room") == "unsupported")
        check("it offers no way to start and no verdict",
              page.locator("#coverage button").count() == 0 and page.locator("#verdict .banner").count() == 0 and page.locator("#goal-section").is_hidden())
        check("a related goal is only partly covered", ask("Start a small food business") == "partial"
              and "cannot tell you" in page.inner_text("#coverage").lower())
        shot(page, "0-partial")
        check("a matching goal is shown for confirmation", ask("Sell my sourdough at a market stall") == "supported"
              and page.locator("#goal-section").is_hidden())
        page.get_by_role("button", name="Yes, that is my goal").click()
        expect(page.locator("#goal-section")).to_be_visible()
        check("confirming opens the scenario with that goal", "Your own goal" in page.inner_text("#goals")
              and page.locator("#questions fieldset").count() == 2)
        check("checking a goal contacts nobody", not any(url.startswith(tuple(ORGS.values())) for _, url in requests))

        print("the demonstration")
        page.goto(KEYSTONE + "/")
        page.locator("#demos li").get_by_role("button", name="Open", exact=True).click()
        expect(page).to_have_url(KEYSTONE + DEMO)
        expect(page.locator("#orgs .card")).to_have_count(6)
        check("no organisation is contacted before the visitor asks",
              not any(url.startswith(tuple(ORGS.values())) for _, url in requests))
        verdict = lambda: page.get_attribute("#verdict .banner", "data-status")
        option = lambda key: page.get_attribute(f'[data-option="{key}"]', "data-status")
        market_home = "sell.market_stall+make.home_kitchen"
        answer = lambda fact, word: page.locator(f'#questions [data-fact="{fact}"]').get_by_role("button", name=word, exact=True).click()
        shot(page, "0-start")

        print("no discovery without the server's clearance")
        plan = "async () => (await import('/app/session.js')).session.plan().instruction"
        check("the planner names nobody before a goal is cleared", page.evaluate(plan) == "READ_NEXT=")
        tampered = {"scenario": "alder-vale", "goal": {"text": "Rent out a spare room", "choices": [["sell.market_stall"], ["make.home_kitchen"]]}}
        page.route("**/api/investigation", lambda route: route.continue_(post_data=json.dumps(tampered)))
        page.click("#read")
        expect(page.locator("#status")).to_contain_text("Failed:")
        check("a request the server rejects contacts nobody",
              page.locator("#consent").is_hidden() and not any(url.startswith(tuple(ORGS.values())) for _, url in requests))
        check("and solves and shows nothing", page.locator("#verdict .banner").count() == 0 and page.locator("#steps li").count() == 0
              and page.evaluate(plan) == "READ_NEXT=")
        page.unroute("**/api/investigation")

        print("discovery in rounds")
        asked = investigate(page)
        check("one consent card for each of the six organisations", len(asked) == 6 and len(set(asked)) == 6)
        check("each organisation's manifest and bridge came from its own origin",
              all(("GET", f"{o}/agent-manifest.json") in requests and any(u.startswith(f"{o}/bridge/") for _, u in requests) for o in ORGS.values()))
        steps = page.inner_text("#steps")
        check("discovery took two rounds, the second reached through a rule",
              "Round 1:" in steps and "Round 2:" in steps and "Round 3:" not in steps and "Cedar Mutual Insurance" in steps.split("Round 2:")[1])
        check("the insurer was found because a rule requires product liability", "Product liability insurance" in steps.split("Round 2:")[1])
        check("the second agent ran the solver through the page's own action", "Goal analyst ran the solver" in page.text_content("#log"))
        check("eight ways are evaluated", page.locator("#options [data-option]").count() == 8)
        check("the verdict is not today", verdict() == "infeasible")
        check("an unsettled rule is shown as uncertain, not open", option("sell.home_pickup+make.home_kitchen") == "uncertain")
        check("a hard rule closes a way", option("sell.shipping+make.home_kitchen") == "closed")
        check("Keystone asks the question that changes the answer", "40 loaves" in page.inner_text("#ask"))
        shot(page, "1-blocked")

        answer("you.high_volume", "No")
        page.click(f'[data-option="{market_home}"]')
        path = page.locator('#repairs [data-repair="landlord.issue-noc council.register market.grant-pitch"], #repairs [data-repair="council.register market.grant-pitch landlord.issue-noc"], #repairs [data-repair="council.register landlord.issue-noc market.grant-pitch"]')
        check("answering narrows the market stall to one path of three approvals", path.count() == 1 and page.locator("#repairs [data-repair]").count() == 1)
        check("the path states the approval order", "only after" in path.inner_text())
        check("the question is no longer asked", page.locator("#ask").is_hidden())
        page.locator("#graph .node", has_text="Product liability").click()
        check("clicking the graph opens the rule behind a requirement", "Dunmore" in page.inner_text("#rule"))
        page.click("#rule button")
        shot(page, "2-path")

        print("approval flow")
        origin, popup_text = request_permit(page, context, "landlord.issue-noc")
        check("the request window is on the landlord's origin", origin == ORGS["landlord"])
        check("the request window names Keystone as the caller", KEYSTONE in popup_text)
        stored = records("landlord")
        check("the landlord stored one pending request", [(r["permitId"], r["status"]) for r in stored] == [("landlord.issue-noc", "pending")])
        check("a request alone changes no verdict", verdict() == "infeasible")

        decide = f'{ORGS["landlord"]}/api/requests/{stored[0]["id"]}/decision'
        check("Keystone's origin cannot approve", post(decide, {"decision": "approved"}, KEYSTONE) == 403)
        check("another organisation cannot approve", post(decide, {"decision": "approved"}, ORGS["market"], staff_cookie("market")) == 403)
        check("without signing in, even the right origin cannot approve", post(decide, {"decision": "approved"}, ORGS["landlord"]) == 401)
        check("another organisation's staff session is not accepted", post(decide, {"decision": "approved"}, ORGS["landlord"], staff_cookie("market")) == 401)
        check("Keystone cannot change an organisation's policy", post(ORGS["landlord"] + "/api/policy", {"amended": True, "offline": False}, KEYSTONE) == 403)
        forged = page.evaluate("""async url => { try { const r = await fetch(url, {method: "POST",
            headers: {"Content-Type": "application/json"}, body: '{"decision":"approved"}'}); return r.status; }
            catch { return "blocked"; } }""", decide)
        check("a script on Keystone's page is blocked from approving", forged == "blocked")
        check("still pending after those attempts", records("landlord")[0]["status"] == "pending")

        request_permit(page, context, "council.register")
        request_permit(page, context, "market.grant-pitch")
        approve(context, errors, "landlord")
        approve(context, errors, "council")
        investigate(page)
        check("two of three approvals are not enough", option(market_home) == "needs_permission")
        approve(context, errors, "market")
        if not REMOTE:
            stop(server)
            server = serve()
            check("approvals survived a server restart", records("landlord")[0]["status"] == "approved")
        investigate(page)
        check("the third approval opens the market stall", option(market_home) == "open" and verdict() == "feasible")
        changes = page.inner_text("#changes")
        check("the change is stated", "approved: Allocate a pitch" in changes and "needs permission → open" in changes)
        shot(page, "3-open")

        print("a policy changes")
        landlord = console(context, errors, "landlord")
        landlord.get_by_role("button", name="Publish the amendment").click()
        expect(landlord.get_by_role("button", name="Withdraw the amendment")).to_be_visible()
        shot(landlord, "4-console")
        investigate(page)
        changes = page.inner_text("#changes")
        check("the amendment is reported", "Birchwood Residences amended its policy" in changes)
        check("the earlier approval is out of date", "Out of date" in changes and "open → needs permission" in changes)
        check("the route closed again", option(market_home) == "needs_permission" and verdict() == "infeasible")
        check("only the certificate has to be asked for again",
              page.locator("#repairs [data-repair]").first.get_attribute("data-repair") == "landlord.issue-noc")
        shot(page, "5-amended")
        landlord.get_by_role("button", name="Withdraw the amendment").click()
        expect(landlord.get_by_role("button", name="Publish the amendment")).to_be_visible()
        investigate(page)
        check("withdrawing it restores the approval", option(market_home) == "open")

        print("an organisation goes offline")
        insurer = console(context, errors, "insurer")
        insurer.get_by_role("button", name="Take the service offline").click()
        expect(insurer.get_by_role("button", name="Go back online")).to_be_visible()
        investigate(page)
        check("the offline organisation is shown as unavailable", page.get_attribute('#orgs [data-org="insurer"]', "data-state") == "unavailable")
        check("ways it has a say over are not verified", option(market_home) == "unread")
        check("ways it has no say over are still evaluated", option("sell.shipping+make.shared_kitchen") == "needs_permission")
        shot(page, "6-offline")
        insurer.get_by_role("button", name="Go back online").click()
        expect(insurer.get_by_role("button", name="Take the service offline")).to_be_visible()
        investigate(page)
        check("it is verified again once back", option(market_home) == "open")

        print("sentences")
        page.fill("#goal-text", "I want to learn the guitar")
        page.click("#goal-form button")
        expect(page.locator("#goal-reading .notice")).to_be_visible()
        check("an unrelated sentence inside the demonstration is refused, not mapped to it",
              page.locator("#goal-reading button").count() == 0 and page.locator("#options [data-option]").count() == 8)
        page.fill("#goal-text", "I rent a flat and want a market stall. I bake 20 loaves a week.")
        page.click("#goal-form button")
        expect(page.locator("#goal-reading .card")).to_be_visible()
        check("the reading of the goal is shown before it is used", page.locator("#options [data-option]").count() == 8)
        page.get_by_role("button", name="Use this goal").click()
        check("the confirmed goal is solved", page.locator("#options [data-option]").count() == 2)
        answer("you.rents_home", "No")
        expect(page.locator("#status")).to_contain_text("Not changed.")
        check("an answer that contradicts the typed goal is questioned, not applied",
              page.locator('#questions [data-fact="you.rents_home"]').get_by_role("button", name="Yes", exact=True).get_attribute("aria-pressed") == "true")
        page.fill("#goal-text", "I want a market stall but I do not want a market stall")
        page.click("#goal-form button")
        expect(page.locator("#goal-reading")).to_contain_text("Which do you mean?")
        check("a contradictory sentence asks which was meant and offers nothing to use", page.locator("#goal-reading button").count() == 0)
        page.get_by_text("Try a rule of your own").scroll_into_view_if_needed()
        page.fill("#rule-text", "Farmers' market stalls are not allowed.")
        page.click("#interpret")
        expect(page.locator("#proposal [data-status=proposed]")).to_be_visible()
        check("a proposed rule changes nothing until confirmed", verdict() == "feasible")
        page.get_by_role("button", name="Confirm and add this rule").click()
        check("the confirmed rule reaches the solver", verdict() == "infeasible")
        page.get_by_role("button", name="Remove").click()
        check("removing it restores the verdict", verdict() == "feasible")
        page.fill("#rule-text", "Market stalls are banned unless it rains.")
        page.click("#interpret")
        expect(page.locator("#proposal [data-status=ambiguous]")).to_be_visible()
        check("an ambiguous sentence cannot be added", page.get_by_role("button", name="Confirm and add this rule").count() == 0)

        print("phone width")
        page.set_viewport_size({"width": 390, "height": 800})
        check("no sideways page scroll on a phone width", page.evaluate("document.documentElement.scrollWidth <= window.innerWidth + 1"))
        shot(page, "7-phone")

        print("unreachable origin")
        context.route(ORGS["health"] + "/**", lambda route: route.abort())
        other = context.new_page()
        other.goto(KEYSTONE + DEMO)
        investigate(other)
        check("an unreachable organisation is reported, not guessed",
              other.get_attribute('#orgs [data-org="health"]', "data-state") == "unavailable"
              and other.get_attribute("#verdict .banner", "data-status") == "unknown")
        if not REMOTE:
            print("site-paid model router (against a fake provider, not a real model)")
            stop(server)
            log = os.path.join(data, "provider.log")
            provider = subprocess.Popen(["node", "e2e/fake-model.mjs", "4699", log], cwd=ROOT, stdout=subprocess.PIPE)
            try:
                provider.stdout.readline()
                key = "e2e-fake-key-not-a-secret"
                server = serve({"KEYSTONE_LLM_API_KEY": key, "KEYSTONE_LLM_MODEL": "fake-test-model",
                                "KEYSTONE_LLM_BASE_URL": "http://127.0.0.1:4699/v1"})
                seen_bodies = []
                fresh = browser.new_context(ignore_https_errors=SIMULATED)
                fresh.on("request", lambda r: seen_bodies.append(f"{r.url} {r.headers} {r.post_data or ''}"))
                with_model = fresh.new_page()
                with_model.on("pageerror", lambda e: errors.append(str(e)))
                with_model.goto(KEYSTONE + DEMO)
                investigate(with_model)
                calls = [json.loads(line) for line in Path(log).read_text().splitlines()]
                used = {name for c in calls for name in c["tools"]}
                check("every agent turn went to the configured provider with the server's key",
                      calls and all(c["auth"] == f"Bearer {key}" and c["model"] == "fake-test-model" for c in calls))
                check("both Keystone's agent and the organisations' agents ran on it",
                      "website_plan_discovery" in used and "website_get_rules" in used)
                check("the browser never saw the key", not any(key in body for body in seen_bodies))
                check("the page names the model in use", "fake-test-model" in with_model.inner_text("#mode"))
                check("all six organisations were read through it",
                      with_model.locator('#orgs .card[data-state="read"]').count() + with_model.locator('#orgs .card[data-state="unsettled"]').count() == 6
                      or "6 organisations read" in with_model.inner_text("#status"))
                fresh.close()
            finally:
                provider.terminate()
        check("no page errors", not errors)
        browser.close()
    print(f"\n{len(checks)} end-to-end checks passed")
finally:
    stop(server)
    shutil.rmtree(data, ignore_errors=True)
