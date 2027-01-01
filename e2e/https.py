"""Run the end-to-end checks over HTTPS on seven separate host names, all on this computer.

One server listens on one port and picks the site by host name, as a real deployment with
seven domains would. A small TLS front uses a throwaway certificate. This tests secure
cookies and cross-site behaviour. It is NOT a test of any public host. Needs openssl.
"""
import os, subprocess, sys, tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
FRONT, BACK = 8443, 8444
env = {**os.environ, "E2E_SIMULATED_HTTPS": "1", "PORT": str(BACK)}
for site in ["keystone", "health", "landlord", "insurer", "market", "council", "commissary"]:
    env[f"KEYSTONE_ORIGIN_{site.upper()}"] = f"https://{site}.test:{FRONT}"
    if site != "keystone":
        env.setdefault(f"KEYSTONE_STAFF_CODE_{site.upper()}", f"simulated-{site}-{os.urandom(8).hex()}")

with tempfile.TemporaryDirectory() as folder:
    key, cert = f"{folder}/key.pem", f"{folder}/cert.pem"
    subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=keystone.test",
                    "-keyout", key, "-out", cert], check=True, capture_output=True)
    subprocess.run(["node", "scripts/build.mjs"], cwd=ROOT, env=env, check=True)
    front = subprocess.Popen(["node", "e2e/tls-front.mjs", str(FRONT), str(BACK), key, cert], cwd=ROOT)
    try:
        code = subprocess.run([sys.executable, "e2e/run.py"], cwd=ROOT, env=env).returncode
    finally:
        front.terminate()
        # Leave dist/ built for the local addresses again.
        subprocess.run(["node", "scripts/build.mjs"], cwd=ROOT, check=True,
                       env={k: v for k, v in os.environ.items() if not k.startswith("KEYSTONE_ORIGIN_")})
sys.exit(code)
