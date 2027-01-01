// Ends TLS and forwards to the app, the way a hosting platform does. Test use only.
import { readFileSync } from "node:fs";
import { request } from "node:http";
import { createServer } from "node:https";

const [front, back, key, cert] = process.argv.slice(2);
createServer({ key: readFileSync(key), cert: readFileSync(cert) }, (req, res) => {
  const headers = { ...req.headers, "x-forwarded-for": req.socket.remoteAddress };
  const upstream = request({ host: "127.0.0.1", port: back, path: req.url, method: req.method, headers }, (answer) => {
    res.writeHead(answer.statusCode, answer.headers);
    answer.pipe(res);
  });
  upstream.on("error", () => res.writeHead(502).end());
  req.pipe(upstream);
}).listen(Number(front), "127.0.0.1");
