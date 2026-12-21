import "jsr:@supabase/functions-js/edge-runtime.d.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
const SERVICE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const BOOTSTRAP = Deno.env.get("HXX_APPROVAL_BOOTSTRAP_SECRET") ?? "";
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-hxx-approval-key, x-hxx-bootstrap-secret",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
};
const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: cors });
const hex = (bytes: Uint8Array) => [...bytes].map(v => v.toString(16).padStart(2, "0")).join("");
async function digest(value: string) {
  return hex(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))));
}
function randomKey() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return "hxxa_" + [...bytes].map(v => v.toString(16).padStart(2, "0")).join("");
}
async function db(path: string, init: RequestInit = {}) {
  const r = await fetch(SUPABASE_URL + "/rest/v1/" + path, {
    ...init,
    headers: {
      apikey: SERVICE,
      Authorization: "Bearer " + SERVICE,
      "Content-Type": "application/json",
      ...(init.headers ?? {}),
    },
  });
  const raw = await r.text();
  let data: any = null;
  try { data = raw ? JSON.parse(raw) : null; } catch { data = raw; }
  if (!r.ok) throw new Error(data?.message ?? "Database request failed (" + r.status + ")");
  return { data, response: r };
}
async function authenticate(req: Request) {
  const raw = req.headers.get("x-hxx-approval-key") ?? "";
  if (!/^hxxa_[a-f0-9]{64}$/.test(raw)) return null;
  const hash = await digest(raw);
  const found = await db("hxx_admin_approval_keys?select=id,admin_user_id,scopes,expires_at&key_hash=eq." + hash + "&revoked_at=is.null&limit=1");
  const key = found.data?.[0];
  if (!key || (key.expires_at && Date.parse(key.expires_at) <= Date.now())) return null;
  await db("hxx_admin_approval_keys?id=eq." + key.id, {
    method: "PATCH", headers: { Prefer: "return=minimal" },
    body: JSON.stringify({ last_used_at: new Date().toISOString() }),
  });
  return key;
}
function safeText(v: unknown, max: number) { return String(v ?? "").trim().slice(0, max); }

Deno.serve(async req => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (!SUPABASE_URL || !SERVICE) return reply({ error: "Approval service is not configured." }, 503);
  try {
    const body = req.method === "POST" ? await req.clone().json().catch(() => ({})) : {};
    const action = String(body.action ?? "");
    if (action === "issue_key" || action === "revoke_key") {
      if (!BOOTSTRAP || req.headers.get("x-hxx-bootstrap-secret") !== BOOTSTRAP)
        return reply({ error: "Bootstrap authorization failed." }, 403);
      if (action === "issue_key") {
        const adminUserId = safeText(body.admin_user_id, 80);
        if (!/^[0-9a-f-]{36}$/i.test(adminUserId)) return reply({ error: "Admin user ID không hợp lệ." }, 400);
        const adminResponse = await fetch(
          SUPABASE_URL + "/auth/v1/admin/users/" + encodeURIComponent(adminUserId),
          { headers: { apikey: SERVICE, Authorization: "Bearer " + SERVICE } },
        );
        if (!adminResponse.ok) return reply({ error: "Không xác minh được tài khoản quản trị đích." }, 403);
        const adminRecord = await adminResponse.json();
        const appMeta = adminRecord.app_metadata ?? {};
        if (appMeta.role !== "admin" && !(Array.isArray(appMeta.roles) && appMeta.roles.includes("admin"))) {
          return reply({ error: "Chỉ tài khoản có quyền admin trong app_metadata mới được cấp approval key." }, 403);
        }
        const raw = randomKey();
        const expiresAt = body.expires_at ? new Date(String(body.expires_at)) : null;
        if (expiresAt && (!Number.isFinite(expiresAt.getTime()) || expiresAt.getTime() <= Date.now()))
          return reply({ error: "Thời hạn key không hợp lệ." }, 400);
        const inserted = await db("hxx_admin_approval_keys?select=id,admin_user_id,label,created_at,expires_at", {
          method: "POST", headers: { Prefer: "return=representation" },
          body: JSON.stringify({
            admin_user_id: adminUserId, key_hash: await digest(raw),
            label: safeText(body.label, 80) || "Admin approval key",
            scopes: ["review:read", "review:decide"], expires_at: expiresAt?.toISOString() ?? null,
          }),
        });
        return reply({ ok: true, key: raw, record: inserted.data?.[0], warning: "Key chỉ hiển thị một lần. Hãy lưu ở nơi an toàn." });
      }
      const id = safeText(body.key_id, 80);
      if (!/^[0-9a-f-]{36}$/i.test(id)) return reply({ error: "Key ID không hợp lệ." }, 400);
      await db("hxx_admin_approval_keys?id=eq." + id, {
        method: "PATCH", headers: { Prefer: "return=minimal" },
        body: JSON.stringify({ revoked_at: new Date().toISOString() }),
      });
      return reply({ ok: true });
    }

    const key = await authenticate(req);
    if (!key) return reply({ error: "Approval key không hợp lệ, hết hạn hoặc đã bị thu hồi." }, 401);
    const scopes: string[] = key.scopes ?? [];
    if (req.method === "GET") {
      if (!scopes.includes("review:read")) return reply({ error: "Thiếu quyền review:read." }, 403);
      const url = new URL(req.url);
      const offset = Math.max(0, Math.min(100000, Number(url.searchParams.get("offset") ?? 0) || 0));
      const limit = 30;
      const result = await db(
        "hxx_source_catalog?select=id,source_id,title,description,category,duration_seconds,rights_holder,license_reference,rights_evidence_url,rights_expires_at,performer_age_verified,performer_consent_verified,created_at&source_id=in.(telegram-hub,external-sitemap-3lg7zcu3)&rights_status=eq.pending_review&order=created_at.desc&limit=" + limit,
        { headers: { Prefer: "count=exact", Range: offset + "-" + (offset + limit - 1) } },
      );
      const range = result.response.headers.get("content-range") ?? "";
      const total = Number(range.match(/\/(\d+)$/)?.[1] ?? result.data?.length ?? 0);
      return reply({ items: result.data ?? [], offset, limit, total, has_more: offset + (result.data ?? []).length < total });
    }
    if (req.method !== "POST") return reply({ error: "Method not allowed." }, 405);
    if (action !== "approve_metadata" && action !== "reject") return reply({ error: "Action không hợp lệ." }, 400);
    if (!scopes.includes("review:decide")) return reply({ error: "Thiếu quyền review:decide." }, 403);
    const id = safeText(body.id, 80);
    if (!/^[0-9a-f-]{36}$/i.test(id)) return reply({ error: "Catalog ID không hợp lệ." }, 400);
    const reason = safeText(body.reason, 1000);
    if (action === "reject" && !reason) return reply({ error: "Cần nhập lý do từ chối." }, 400);
    const applied = await db("rpc/hxx_apply_admin_decision", {
      method: "POST", headers: { Prefer: "return=representation" },
      body: JSON.stringify({
        p_catalog_id: id, p_admin_user_id: key.admin_user_id, p_key_id: key.id,
        p_decision: action === "reject" ? "rejected" : "approved_metadata", p_reason: reason,
      }),
    });
    if (applied.data !== true) return reply({ error: "Bản ghi không còn chờ duyệt hoặc không tồn tại." }, 409);
    return reply({ ok: true, id, decision: action });
  } catch (error) {
    return reply({ error: error instanceof Error ? error.message : "Lỗi máy chủ." }, 500);
  }
});
