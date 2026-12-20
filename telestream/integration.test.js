import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { createApp } from "./server.js";

test("publishing and integrations", async (t) => {
  const key = randomUUID();
  const calls = [];
  const bytes = Buffer.from("0000ftypisom");
  const config = {
    TELEGRAM_BOT_TOKEN: key,
    TELEGRAM_WEBHOOK_SECRET: key,
    TELEGRAM_CHAT_IDS: "123, -1009000000001, 123",
    TELEGRAM_CHAT_ID: "9",
    PUBLIC_URL: "https://example.org",
    OPENAI_API_KEY: key,
    GEMINI_API_KEY: key,
  };
  async function mock(url, options) {
    const method = url.split("/").pop();
    calls.push(method);
    if (method === "completions")
      return Response.json({
        choices: [{ message: { content: "Rừng xanh" } }],
      });
    if (method.endsWith(":generateContent"))
      return Response.json({
        candidates: [{ content: { parts: [{ text: "Hồ xanh" }] } }],
      });
    if (method === "demo.mp4") return new Response(bytes);
    const result = {
      getWebhookInfo: {
        url: "https://example.org/api/telegram/webhook",
        pending_update_count: 2,
      },
      getFile: { file_path: "videos/demo.mp4" },
      setWebhook: true,
      deleteWebhook: true,
    }[method];
    if (!result) throw Error();
    return Response.json({ ok: true, result });
  }
  const server = createApp(":memory:", key, config, mock).listen(
    0,
    "127.0.0.1",
  );
  await new Promise((resolve) => server.once("listening", resolve));
  t.after(() => server.close());
  let cookie = "";
  const origin = "http://127.0.0.1:" + server.address().port;
  async function send(path, method = "GET", body, status = 200, headers = {}) {
    const r = await fetch(origin + "/api/" + path, {
      method,
      headers: {
        cookie,
        "Content-Type": "application/json",
        "X-TeleStream": "1",
        ...headers,
      },
      body: JSON.stringify(body),
    });
    assert.equal(r.status, status, path);
    if (r.headers.has("set-cookie"))
      cookie = r.headers.get("set-cookie").split(";")[0];
    if (status === 200) {
      const text = await r.text();
      assert.ok(!text.includes(key));
      return JSON.parse(text);
    }
  }
  await t.test("session protects integration settings", async () => {
    for (const path of ["rules", "ai", "bot"])
      await send("admin/" + path, "GET", undefined, 401);
    await send("login", "POST", { demo: true }, 401);
    await send("login", "POST", { password: key }, 204);
    assert.deepEqual(await send("session"), { admin: true, demo: false });
  });
  const src = "https://example.org/rung-xanh.mp4";
  await t.test(
    "persistent rules, title preview and link validation",
    async () => {
      await send(
        "admin/rules",
        "POST",
        { keyword: "rừng", category: "Cây" },
        204,
      );
      const [rule] = await send("admin/rules");
      await send(
        "admin/rules/" + rule.id,
        "PUT",
        { keyword: "Rừng", category: "Xanh" },
        204,
      );
      assert.deepEqual(await send("admin/preview", "POST", { src }), {
        title: "rung xanh",
        category: "Xanh",
      });
      await send("admin/rules/" + rule.id, "DELETE", undefined, 204);
      assert.equal((await send("admin/rules")).length, 0);
      for (const src of [
        "http://example.org/a.mp4",
        "https://localhost/a.mp4",
        "https://127.0.0.1/a.mp4",
        "https://example.org/a.txt",
      ])
        await send("admin/preview", "POST", { src }, 400);
      assert.equal(calls.length, 0);
    },
  );
  await t.test("AI provider selection with mocked responses", async () => {
    for (const [provider, title] of [
      ["openai", "Rừng xanh"],
      ["gemini", "Hồ xanh"],
      ["local", "rung xanh"],
    ]) {
      await send("admin/ai", "PUT", { provider }, 204);
      assert.equal((await send("admin/ai")).provider, provider);
      assert.equal((await send("admin/preview", "POST", { src })).title, title);
    }
  });
  await t.test("Telegram connect, status and disconnect", async () => {
    for (const connected of [true, false])
      await send("admin/bot", "PUT", { connected }, 204);
    assert.deepEqual(await send("admin/bot"), {
      configured: true,
      connected: true,
      pending: 2,
      allowedChats: 2,
    });
    assert.deepEqual(calls.slice(-3), [
      "setWebhook",
      "deleteWebhook",
      "getWebhookInfo",
    ]);
  });
  const headers = { "X-Telegram-Bot-Api-Secret-Token": key };
  const hook = "telegram/webhook";
  const update = {
    update_id: 1,
    message: {
      chat: { id: 123 },
      video: { mime_type: "video/mp4", file_id: "sample" },
    },
  };
  await t.test(
    "only allowlisted groups and channels can create drafts",
    async () => {
      await send(hook, "POST", update, 403);
      await send(
        hook,
        "POST",
        { update_id: 2, message: { ...update.message, chat: { id: 9 } } },
        204,
        headers,
      );
      assert.equal(calls.includes("getFile"), false);
      await Promise.all(
        [1, 2].map(() => send(hook, "POST", update, 204, headers)),
      );
      await send(
        hook,
        "POST",
        {
          update_id: 3,
          channel_post: { chat: { id: -1009000000001 }, text: src },
        },
        204,
        headers,
      );
      assert.equal((await send("admin/videos")).length, 2);
      assert.equal((await send("stats")).videos, 0);
    },
  );
  await t.test(
    "Telegram clip publication, HEAD, ranges, views and hiding",
    async () => {
      const clip = (await send("admin/videos")).find((v) =>
        v.src.startsWith("/api/"),
      );
      const url = origin + clip.src;
      assert.equal((await fetch(url)).status, 404);
      const path = "admin/videos/" + clip.id;
      await send(path, "PUT", { ...clip, published: true }, 204);
      const head = await fetch(url, { method: "HEAD" });
      assert.equal(Number(head.headers.get("content-length")), bytes.length);
      const part = await fetch(url, { headers: { range: "bytes=1-9" } });
      assert.equal(part.status, 206);
      assert.deepEqual(
        Buffer.from(await part.arrayBuffer()),
        bytes.subarray(1, 10),
      );
      assert.equal(
        (
          await fetch(url, {
            headers: { range: "bytes=" + bytes.length + "-" },
          })
        ).status,
        416,
      );
      await send("videos/" + clip.id + "/view", "POST", {}, 204);
      assert.equal((await send("stats")).views, 1);
      await send(path, "PUT", { ...clip, published: false }, 204);
      assert.equal((await send("stats")).views, 0);
      assert.equal((await fetch(url)).status, 404);
    },
  );
  await t.test("MP4 links stay private until publication", async () => {
    const link = (await send("admin/videos")).find((v) => v.src === src);
    const playback = origin + "/api/videos/" + link.id + "/stream";
    assert.equal((await fetch(playback, { redirect: "manual" })).status, 404);
    await send(
      "admin/videos/" + link.id,
      "PUT",
      { ...link, published: true },
      204,
    );
    const response = await fetch(playback, { redirect: "manual" });
    assert.equal(response.status, 307);
    assert.equal(response.headers.get("location"), src);
    await send(
      "admin/videos/" + link.id,
      "PUT",
      { ...link, published: false },
      204,
    );
  });
});

test("Telegram chat configuration preserves legacy access and rejects invalid lists", async (t) => {
  for (const [name, list, status] of [
    ["legacy chat ID", undefined, 204],
    ["empty list", "", 403],
    ["partly invalid list", "123,@channel", 403],
  ]) {
    await t.test(name, async (t) => {
      const key = randomUUID();
      const server = createApp(":memory:", key, {
        TELEGRAM_BOT_TOKEN: key,
        TELEGRAM_WEBHOOK_SECRET: key,
        TELEGRAM_CHAT_ID: "123",
        TELEGRAM_CHAT_IDS: list,
        PUBLIC_URL: "https://example.org",
      }).listen(0, "127.0.0.1");
      await new Promise((resolve) => server.once("listening", resolve));
      t.after(() => server.close());
      const response = await fetch(
        `http://127.0.0.1:${server.address().port}/api/telegram/webhook`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Telegram-Bot-Api-Secret-Token": key,
          },
          body: JSON.stringify({
            update_id: 1,
            message: {
              chat: { id: 123 },
              text: "https://example.org/video.mp4",
            },
          }),
        },
      );
      assert.equal(response.status, status);
    });
  }
});
