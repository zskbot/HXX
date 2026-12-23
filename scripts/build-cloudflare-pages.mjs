import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";

const source = await readFile(new URL("../index.html", import.meta.url), "utf8");
const html = source
  .replace(/<html\b/i, "<html data-hxx-static")
  .replaceAll(/<script\b[^>]*\bsrc="\/_vercel\/[^"\n]+"[^>]*><\/script>\r?\n?/g, "");
if (html === source || !html.includes("<html data-hxx-static")) {
  throw new Error("Cannot find the HXX homepage to build.");
}

const directory = new URL("../dist/cloudflare-pages/", import.meta.url);
await mkdir(directory, { recursive: true });
const output = {
  "index.html": html,
  "404.html": '<!doctype html><html lang="vi"><meta charset="utf-8"><title>Không tìm thấy trang</title><h1>Không tìm thấy trang</h1><a href="/">Về trang chủ HXX</a></html>\n',
};
const entries = await readdir(directory, { withFileTypes: true });
if (entries.some(entry => !entry.isFile() || !Object.hasOwn(output, entry.name))) {
  throw new Error("Clear unexpected files from dist/cloudflare-pages before building.");
}
for (const [name, contents] of Object.entries(output)) {
  await writeFile(new URL(name, directory), contents);
}
console.log("Cloudflare Pages site ready at dist/cloudflare-pages/");
