import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createApp } from "./server.js";

test("local video library", async (t) => {
  const password = randomUUID();
  const server = createApp(":memory:", password).listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  t.after(() => server.close());
  const base = "http://127.0.0.1:" + server.address().port;
  let cookie = "";
  async function request(path, method = "GET", body, status = 200) {
    const res = await fetch(base + "/api/" + path, {
      method,
      headers: {
        cookie,
        "Content-Type": "application/json",
        "X-TeleStream": "1",
      },
      body: JSON.stringify(body),
    });
    assert.equal(res.status, status);
    if (res.headers.has("set-cookie"))
      cookie = res.headers.get("set-cookie").split(";")[0];
    if (status === 200) return res.json();
  }
  const path = "admin/videos";
  assert.deepEqual(await request("videos"), []);
  await t.test("admin authentication and request checks", async () => {
    await request(path, "POST", {}, 401);
    await request("login", "POST", { password: "wrong" }, 401);
    await request("login", "POST", { password }, 204);
    assert.equal(
      (
        await fetch(base + "/api/" + path, {
          method: "POST",
          headers: { cookie },
        })
      ).status,
      403,
    );
  });
  const bytes = Buffer.alloc(256);
  bytes.write("ftyp", 4);
  const upload = await fetch(base + "/api/admin/upload?title=Upload", {
    method: "POST",
    headers: { cookie, "Content-Type": "video/mp4", "X-TeleStream": "1" },
    body: bytes,
  });
  assert.equal(upload.status, 201);
  const [first] = await request(path);
  await request(
    path + "/" + first.id,
    "PUT",
    { ...first, published: true },
    204,
  );
  await t.test("HEAD and seeking", async () => {
    const head = await fetch(base + first.src, { method: "HEAD" });
    assert.equal(head.status, 200);
    assert.ok(Number(head.headers.get("content-length")) > 100);
    const range = await fetch(base + first.src, {
      headers: { range: "bytes=10-99" },
    });
    assert.equal(range.status, 206);
    assert.equal((await range.arrayBuffer()).byteLength, 90);
  });
  await t.test(
    "hidden upload unavailable from public detail and media",
    async () => {
      await request(
        path + "/" + first.id,
        "PUT",
        { ...first, published: false },
        204,
      );
      await request("videos/" + first.id, "GET", undefined, 404);
      assert.equal((await fetch(base + first.src)).status, 404);
    },
  );
  await t.test("add, edit, publish, delete and logout", async () => {
    const v = {
      title: "Test",
      category: "Test",
      src: "https://example.org/test.mp4",
      published: false,
    };
    await request(path, "POST", { ...v, poster: "file:///invalid.jpg" }, 400);
    v.poster = "https://example.org/cover.webp";
    await request(path, "POST", v, 201);
    const [saved] = await request(path);
    assert.equal(saved.title, v.title);
    const url = path + "/" + saved.id;
    await request(url, "PUT", { ...v, category: "New", published: true }, 204);
    assert.equal((await request("videos"))[0].category, "New");
    assert.equal((await request("videos/" + saved.id)).poster, v.poster);
    await request(url, "DELETE", undefined, 204);
    await request("videos/" + saved.id, "GET", undefined, 404);
    await request("admin/logout", "POST", {}, 204);
    await request(path, "GET", undefined, 401);
  });
});
