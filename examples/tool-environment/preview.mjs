import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { once } from "node:events";
import { pathToFileURL } from "node:url";

export async function serve(port = 0) {
  const files = new Map([
    ["/", new URL("./index.html", import.meta.url)],
    ["/init.js", new URL("../../kernel/dist/init-test.js", import.meta.url)],
  ]);
  const server = createServer(async (request, response) => {
    const file = files.get(request.url);
    if (request.method !== "GET" || request.headers.host !== host || !file) {
      return response.writeHead(404).end();
    }
    try {
      const data = await readFile(file);
      response.writeHead(200, {
        "Content-Type": request.url === "/" ? "text/html; charset=utf-8" : "text/javascript",
        "Cache-Control": "no-store",
        "Content-Security-Policy":
          "default-src 'none'; connect-src 'self'; script-src 'self' 'unsafe-inline' http://" +
          host + "; style-src 'unsafe-inline'; frame-src 'self' data: blob:; frame-ancestors http://" +
          host + "; base-uri 'none'; form-action 'none'",
      }).end(data);
    } catch {
      response.writeHead(503).end("Run npm run build:js --workspace @socialwiki/kernel first.");
    }
  }).listen(port, "127.0.0.1");
  await once(server, "listening");
  const host = "127.0.0.1:" + server.address().port;
  return { server, url: "http://" + host + "/" };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { url } = await serve(Number(process.env.PORT || 43831));
  console.log("Inspect the document at " + url);
}
