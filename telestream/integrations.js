import express from "express";
import { isIP } from "node:net";

export function validLink(src, kind = "video") {
  if (typeof src !== "string" || src.length > 2048 || !URL.canParse(src))
    return false;
  const url = new URL(src);
  return (
    url.protocol === "https:" &&
    !url.port &&
    !url.username &&
    !url.password &&
    !isIP(url.hostname) &&
    /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(url.hostname) &&
    !/\.(local|internal|localhost|home|lan)$/i.test(url.hostname) &&
    (kind === "image" ? /\.(jpg|jpeg|png|webp|avif)$/i : /\.mp4$/i).test(
      url.pathname,
    )
  );
}
const fold = (s) =>
  s.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "").replaceAll("đ", "d");
function basename(src) {
  const name = src
    .split("/")
    .pop()
    .replace(/\.mp4$/i, "");
  let title = name;
  try {
    title = decodeURIComponent(name);
  } catch {}
  return title.replace(/[-_]+/g, " ").trim().slice(0, 120) || "Video mới";
}
export function integrations(db, config, request) {
  db.exec(`CREATE TABLE IF NOT EXISTS rules(id INTEGER PRIMARY KEY,keyword TEXT UNIQUE, category TEXT);
 CREATE TABLE IF NOT EXISTS updates(id INTEGER PRIMARY KEY, received INTEGER);
 CREATE TABLE IF NOT EXISTS settings(id INTEGER PRIMARY KEY,provider TEXT);
 INSERT OR IGNORE INTO settings VALUES(1,'local');
 CREATE TABLE IF NOT EXISTS clips(video INTEGER PRIMARY KEY,data BLOB);`);
  const admin = express.Router();
  const rules = () =>
    db.prepare("SELECT * FROM rules ORDER BY length(keyword) DESC,id").all();
  const category = (title) =>
    rules().find((r) => fold(title).includes(fold(r.keyword)))?.category ||
    "Khác";
  admin.get("/rules", (req, res) => res.json(rules()));
  function saveRule(req, res) {
    const { keyword, category } = req.body ?? {};
    if (
      ![keyword, category].every(
        (x) => typeof x === "string" && x.trim() && x.length <= 40,
      )
    )
      return res.sendStatus(400);
    const args = [keyword.trim(), category.trim()];
    const result = req.params.id
      ? db
          .prepare("UPDATE OR IGNORE rules SET keyword=?,category=? WHERE id=?")
          .run(...args, req.params.id)
      : db
          .prepare("INSERT OR IGNORE INTO rules(keyword,category) VALUES(?,?)")
          .run(...args);
    res.sendStatus(result.changes ? 204 : 409);
  }
  admin.post("/rules", saveRule);
  admin.put("/rules/:id", saveRule);
  admin.delete("/rules/:id", (req, res) =>
    res.sendStatus(
      db.prepare("DELETE FROM rules WHERE id=?").run(req.params.id).changes
        ? 204
        : 404,
    ),
  );
  const providers = {
    local: true,
    openai: !!config.OPENAI_API_KEY,
    gemini: !!config.GEMINI_API_KEY,
  };
  const provider = () =>
    db.prepare("SELECT provider FROM settings WHERE id=1").get().provider;
  admin.get("/ai", (req, res) => res.json({ providers, provider: provider() }));
  admin.put("/ai", (req, res) => {
    const name = req.body?.provider;
    if (
      typeof name !== "string" ||
      !Object.hasOwn(providers, name) ||
      !providers[name]
    )
      return res.sendStatus(400);
    db.prepare("UPDATE settings SET provider=? WHERE id=1").run(name);
    res.sendStatus(204);
  });
  async function post(url, body, headers = {}) {
    const r = await request(url, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(15000),
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
    });
    if (!r.ok) throw Error();
    return r.json();
  }
  async function suggest(title) {
    const mode = provider();
    if (mode === "local") return title;
    if (!providers[mode]) throw Error();
    const prompt =
      "Chỉ trả về một tiêu đề video tiếng Việt ngắn gọn dựa trên tên tệp: " +
      title;
    let text;
    if (mode === "openai") {
      const r = await post(
        "https://api.openai.com/v1/chat/completions",
        {
          model: config.OPENAI_MODEL || "gpt-4o-mini",
          messages: [{ role: "user", content: prompt }],
        },
        { Authorization: "Bearer " + config.OPENAI_API_KEY },
      );
      text = r.choices[0].message.content;
    } else {
      const r = await post(
        "https://generativelanguage.googleapis.com/v1beta/models/" +
          encodeURIComponent(config.GEMINI_MODEL || "gemini-2.5-flash") +
          ":generateContent",
        { contents: [{ parts: [{ text: prompt }] }] },
        { "x-goog-api-key": config.GEMINI_API_KEY },
      );
      text = r.candidates[0].content.parts[0].text;
    }
    return text.trim().slice(0, 120) || title;
  }
  admin.post("/preview", async (req, res) => {
    if (!validLink(req.body?.src)) return res.sendStatus(400);
    const title = await suggest(basename(new URL(req.body.src).pathname));
    res.json({ title, category: category(title) });
  });
  admin.post(
    "/upload",
    express.raw({ type: "video/mp4", limit: "20mb" }),
    (req, res) => {
      const title = String(req.query.title || "")
        .trim()
        .slice(0, 120);
      if (
        !title ||
        !Buffer.isBuffer(req.body) ||
        req.body.toString("ascii", 4, 8) !== "ftyp"
      )
        return res.sendStatus(400);
      db.exec("BEGIN");
      try {
        const id = db
          .prepare(
            "INSERT INTO videos(title,category,src,poster,published) VALUES(?,?,'','',0)",
          )
          .run(title, category(title)).lastInsertRowid;
        db.prepare("INSERT INTO clips VALUES(?,?)").run(id, req.body);
        db.prepare("UPDATE videos SET src=? WHERE id=?").run(
          "/api/videos/" + id + "/stream",
          id,
        );
        db.exec("COMMIT");
        res.status(201).json({ id });
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
    },
  );
  const token = config.TELEGRAM_BOT_TOKEN,
    secret = config.TELEGRAM_WEBHOOK_SECRET;
  const chatIds = (config.TELEGRAM_CHAT_IDS ?? config.TELEGRAM_CHAT_ID ?? "")
    .split(",")
    .map((id) => id.trim());
  const allowedChats = new Set(
    chatIds.every(
      (id) => /^-?[1-9][0-9]*$/.test(id) && Number.isSafeInteger(Number(id)),
    )
      ? chatIds
      : [],
  );
  const ready = !!(
    token &&
    secret &&
    allowedChats.size &&
    /^https:\/\//.test(config.PUBLIC_URL)
  );
  const endpoint =
    config.PUBLIC_URL?.replace(/\/$/, "") + "/api/telegram/webhook";
  async function telegram(method, body = {}) {
    const r = await post(
      "https://api.telegram.org/bot" + token + "/" + method,
      body,
    );
    if (!r.ok) throw Error();
    return r.result;
  }
  admin.get("/bot", async (req, res) => {
    if (!ready) return res.json({ configured: false });
    const info = await telegram("getWebhookInfo");
    res.json({
      configured: true,
      connected: info.url === endpoint,
      pending: info.pending_update_count,
      allowedChats: allowedChats.size,
    });
  });
  admin.put("/bot", async (req, res) => {
    if (!ready || typeof req.body?.connected !== "boolean")
      return res.sendStatus(400);
    if (req.body.connected)
      await telegram("setWebhook", {
        url: endpoint,
        secret_token: secret,
        allowed_updates: ["message", "channel_post"],
      });
    else await telegram("deleteWebhook");
    res.sendStatus(204);
  });
  async function download(file) {
    const limit = 20 * 1024 * 1024;
    const { file_path } = await telegram("getFile", { file_id: file.file_id });
    if (!/^[a-zA-Z0-9_/-]+\.mp4$/i.test(file_path)) throw Error();
    const r = await request(
      "https://api.telegram.org/file/bot" + token + "/" + file_path,
      { redirect: "error", signal: AbortSignal.timeout(30000) },
    );
    if (!r.ok) throw Error();
    let size = 0;
    const chunks = [];
    for await (const chunk of r.body) {
      size += chunk.length;
      if (size > limit) throw Error();
      chunks.push(chunk);
    }
    const data = Buffer.concat(chunks);
    if (data.toString("ascii", 4, 8) !== "ftyp") throw Error();
    return data;
  }
  async function webhook(req, res) {
    if (!ready || req.get("X-Telegram-Bot-Api-Secret-Token") !== secret)
      return res.sendStatus(403);
    const { update_id: id, message, channel_post } = req.body ?? {};
    const msg = message || channel_post;
    if (!Number.isSafeInteger(id)) return res.sendStatus(400);
    if (
      !allowedChats.has(String(msg?.chat?.id)) ||
      db.prepare("SELECT id FROM updates WHERE id=?").get(id)
    )
      return res.sendStatus(204);
    const file = msg.video || msg.document;
    const link = msg.text?.trim();
    if (
      file
        ? file.mime_type !== "video/mp4" || file.file_size > 20971520
        : !validLink(link)
    )
      return res.sendStatus(204);
    const data = file ? await download(file) : null;
    let title =
      msg.caption?.trim().slice(0, 120) ||
      basename(
        file?.file_name || (file ? "Telegram " + id : new URL(link).pathname),
      );
    try {
      title = await suggest(title);
    } catch {}
    db.exec("BEGIN");
    try {
      db.prepare(
        "DELETE FROM updates WHERE received < unixepoch()-604800",
      ).run();
      if (
        db
          .prepare("INSERT OR IGNORE INTO updates VALUES(?,unixepoch())")
          .run(id).changes
      ) {
        const row = db
          .prepare(
            "INSERT INTO videos(title,category,src,poster,published) VALUES(?,?,?,'',0)",
          )
          .run(title, category(title), file ? "" : link);
        if (file) {
          db.prepare("INSERT INTO clips VALUES(?,?)").run(
            row.lastInsertRowid,
            data,
          );
          db.prepare("UPDATE videos SET src=? WHERE id=?").run(
            "/api/videos/" + row.lastInsertRowid + "/stream",
            row.lastInsertRowid,
          );
        }
      }
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
    res.sendStatus(204);
  }
  return { admin, webhook };
}
