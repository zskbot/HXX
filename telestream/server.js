import { integrations, validLink } from "./integrations.js";
import express from "express";
import session from "express-session";
import { randomBytes } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";

export function createApp(file, password, config = {}, request = fetch) {
  const app = express();
  const db = new DatabaseSync(file);
  db.exec(
    "CREATE TABLE IF NOT EXISTS videos(id INTEGER PRIMARY KEY AUTOINCREMENT,title TEXT,category TEXT,src TEXT,poster TEXT,published INTEGER)",
  );
  const demo = file === ":memory:" && config.DEMO === true;
  if (
    !db
      .prepare("PRAGMA table_info(videos)")
      .all()
      .some((c) => c.name === "views")
  )
    db.exec("ALTER TABLE videos ADD COLUMN views INTEGER NOT NULL DEFAULT 0");
  db.exec("CREATE INDEX IF NOT EXISTS visible ON videos(published,id)");
  const { admin, webhook } = integrations(db, config, request);
  const root = join(import.meta.dirname, "public");
  app.use((req, res, next) => {
    res.set(
      "Content-Security-Policy",
      "default-src 'self'; media-src 'self' https:; img-src 'self' https:; base-uri 'none'; form-action 'self'; object-src 'none'" +
        (req.path.startsWith("/embed/") ? "" : "; frame-ancestors 'none'"),
    );
    res.set("Referrer-Policy", "no-referrer");
    next();
  });
  app.use(
    "/icons",
    express.static(
      join(import.meta.dirname, "node_modules/lucide-static/icons"),
    ),
  );
  app.use(express.static(root, { index: "index.html", redirect: false }));
  app.get("/embed/:id", (req, res) => res.sendFile(join(root, "index.html")));
  app.post("/api/telegram/webhook", express.json({ limit: "64kb" }), webhook);
  app.use(
    "/api",
    session({
      secret: randomBytes(32).toString("hex"),
      resave: false,
      saveUninitialized: false,
      cookie: { sameSite: "strict", httpOnly: true, maxAge: 3600000 },
    }),
    express.json({ limit: "12kb" }),
    (req, res, next) => {
      res.set("Cache-Control", "no-store");
      if (
        !["GET", "HEAD"].includes(req.method) &&
        req.get("X-TeleStream") !== "1"
      )
        return res.sendStatus(403);
      next();
    },
  );
  // Older databases contain bundled clips. Leave those rows intact but exclude
  // them from both libraries, stats and playback.
  db.exec(
    "CREATE TEMP VIEW library AS SELECT * FROM videos WHERE src NOT LIKE '/media/%'",
  );
  const list = (admin) =>
    db
      .prepare(
        "SELECT * FROM library " +
          (admin ? "" : "WHERE published=1 ") +
          "ORDER BY id DESC",
      )
      .all();
  app.get("/api/videos", (req, res) => res.json(list(false)));
  app.get("/api/videos/:id", (req, res) => {
    const video = db
      .prepare("SELECT * FROM library WHERE published=1 AND id=?")
      .get(req.params.id);
    if (!video) return res.sendStatus(404);
    res.json(video);
  });
  app.get("/api/stats", (req, res) =>
    res.json(
      db
        .prepare(
          "SELECT count(*) AS videos,count(DISTINCT category) AS categories,coalesce(sum(views),0) AS views FROM library WHERE published=1",
        )
        .get(),
    ),
  );
  app.post("/api/videos/:id/view", (req, res) =>
    res.sendStatus(
      db
        .prepare(
          "UPDATE videos SET views=views+1 WHERE src NOT LIKE '/media/%' AND published=1 AND id=?",
        )
        .run(req.params.id).changes
        ? 204
        : 404,
    ),
  );
  app.get("/api/videos/:id/stream", (req, res) => {
    const video = db
      .prepare("SELECT id,src FROM library WHERE published=1 AND id=?")
      .get(req.params.id);
    if (!video) return res.sendStatus(404);

    // Never proxy an arbitrary URL with server privileges.
    if (validLink(video.src)) return res.redirect(307, video.src);
    const clip = db
      .prepare("SELECT length(data) AS size FROM clips WHERE video=?")
      .get(video.id);
    if (!clip) return res.sendStatus(404);
    const { size } = clip;
    let start = 0,
      end = size - 1;
    res.set("Accept-Ranges", "bytes");
    if (req.get("range")) {
      const ranges = req.range(size);
      if (ranges.type !== "bytes" || ranges.length !== 1 || ranges[0].start < 0)
        return res
          .status(416)
          .set("Content-Range", "bytes */" + size)
          .end();
      ({ start, end } = ranges[0]);
      res
        .status(206)
        .set("Content-Range", "bytes " + start + "-" + end + "/" + size);
    }
    res.type("video/mp4").set("Content-Length", String(end - start + 1));
    if (req.method === "HEAD") return res.end();
    res.end(
      db
        .prepare("SELECT substr(data,?,?) AS part FROM clips WHERE video=?")
        .get(start + 1, end - start + 1, video.id).part,
    );
  });
  app.get("/api/session", (req, res) =>
    res.json({ admin: !!req.session.admin, demo }),
  );
  app.post("/api/login", (req, res) => {
    if (!demo && !password) return res.sendStatus(503);
    if (demo ? req.body?.demo !== true : req.body?.password !== password)
      return res.sendStatus(401);
    req.session.regenerate((err) => {
      if (err) return res.sendStatus(500);
      req.session.admin = true;
      res.sendStatus(204);
    });
  });
  app.use("/api/admin", (req, res, next) =>
    req.session.admin ? next() : res.sendStatus(401),
  );
  app.use("/api/admin", admin);
  app.post("/api/admin/logout", (req, res) =>
    req.session.destroy((err) => res.sendStatus(err ? 500 : 204)),
  );
  app.get("/api/admin/videos", (req, res) => res.json(list(true)));
  function save(req, res) {
    const { title, category, src, published } = req.body ?? {};
    if (
      ![title, category, src].every((x) => typeof x === "string" && x.trim()) ||
      title.length > 120 ||
      category.length > 40 ||
      typeof published !== "boolean"
    )
      return res.sendStatus(400);
    const id = req.params.id;
    const old = id && db.prepare("SELECT * FROM library WHERE id=?").get(id);
    if (id && !old) return res.sendStatus(404);
    if (src !== old?.src && (!validLink(src) || old?.src.startsWith("/")))
      return res.sendStatus(400);
    if (
      db
        .prepare("SELECT id FROM videos WHERE src=? AND id<>?")
        .get(src, id || 0)
    )
      return res.sendStatus(409);
    const poster =
      req.body.poster === undefined ? old?.poster || "" : req.body.poster;
    if (poster !== "" && !validLink(poster, "image"))
      return res.sendStatus(400);
    const args = [
      title.trim(),
      category.trim(),
      src,
      Number(published),
      poster,
    ];
    if (id)
      db.prepare(
        "UPDATE videos SET title=?,category=?,src=?,published=?,poster=? WHERE id=?",
      ).run(...args, id);
    else
      db.prepare(
        "INSERT INTO videos(title,category,src,published,poster) VALUES(?,?,?,?,?)",
      ).run(...args);
    res.sendStatus(id ? 204 : 201);
  }
  app.post("/api/admin/videos", save);
  app.put("/api/admin/videos/:id", save);
  app.delete("/api/admin/videos/:id", (req, res) =>
    res.sendStatus(
      db
        .prepare("DELETE FROM videos WHERE src NOT LIKE '/media/%' AND id=?")
        .run(req.params.id).changes
        ? 204
        : 404,
    ),
  );
  db.exec(
    "CREATE TRIGGER IF NOT EXISTS remove_clip AFTER DELETE ON videos BEGIN DELETE FROM clips WHERE video=old.id; END",
  );
  app.use((err, req, res, next) => {
    if (res.headersSent) return res.destroy();
    res.status([400, 413, 416].includes(err.status) ? err.status : 502).end();
  });
  return app;
}
if (import.meta.main) {
  const demo = process.argv.includes("--demo");
  const app = demo
    ? createApp(":memory:", null, { DEMO: true })
    : createApp(
        join(import.meta.dirname, "library.sqlite"),
        process.env.TELESTREAM_PASSWORD,
        process.env,
      );
  app.listen(4173, "0.0.0.0");
}
