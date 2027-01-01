/* A stand-in for an OpenAI-compatible provider, for tests only. It is NOT a model: it
   replays the scripted router's choices and logs what Keystone's server sent it. */
import { appendFileSync } from "node:fs";
import { createServer } from "node:http";
import { scriptedCompletion } from "../build/server/scripted.js";

const [port, log] = process.argv.slice(2);
createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    const asked = JSON.parse(body);
    appendFileSync(log, `${JSON.stringify({ auth: req.headers.authorization, model: asked.model, tools: (asked.tools ?? []).map((t) => t.function.name) })}\n`);
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.end(scriptedCompletion(body));
  });
}).listen(Number(port), "127.0.0.1", () => console.log("ready"));
