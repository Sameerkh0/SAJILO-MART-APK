// Secrets: BOT_TOKEN, CHAT_ID, MENU_KEY, GITHUB_TOKEN, GITHUB_REPO
const json = (d, s = 200) => Response.json(d, { status: s, headers: { "Cache-Control": "no-store" } });
const RANK = { ready: 1, ontheway: 2, delivered: 3 };
const LABEL = { ready: "👨‍🍳 ORDER READY", ontheway: "🛵 ON THE WAY", delivered: "✅ DELIVERED" };
const hex = b => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, "0")).join("");
const sign = async (key, v) => hex(await crypto.subtle.sign("HMAC",
  await crypto.subtle.importKey("raw", new TextEncoder().encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]),
  new TextEncoder().encode(v)));

// Order status yahan save hota hai
export class Store {
  constructor(state) { this.s = state.storage; }
  async fetch(req) {
    const u = new URL(req.url), id = u.searchParams.get("id"), st = u.searchParams.get("st");
    if (u.searchParams.has("add")) { await this.s.put("m:" + u.searchParams.get("add"), Date.now()); return json({}); }
    const cfg = (await this.s.get("cfg")) || { mode: "after", mins: ((await this.s.get("hours")) ?? 24) * 60, time: "23:00", tz: 330, set: 0 };
    if (req.method === "POST") {
      const n = Object.assign({}, cfg, await req.json(), { set: Date.now() });
      await this.s.put("cfg", n);
      return json(n);
    }
    if (u.searchParams.has("timer")) return json(cfg);
    if (u.searchParams.has("list")) {
      let before = 0; // is time se purane messages delete honge
      if (cfg.mode === "after" && cfg.mins > 0) before = Date.now() - cfg.mins * 60000;
      if (cfg.mode === "fix") {
        const [h, m] = cfg.time.split(":").map(Number), day = 86400000, now = Date.now() + cfg.tz * 60000;
        let last = Math.floor(now / day) * day + (h * 60 + m) * 60000;
        if (last > now) last -= day;
        last -= cfg.tz * 60000;
        if (last >= cfg.set) before = last;
      }
      return json([...(await this.s.list({ prefix: "m:" }))].filter(([, t]) => t <= before).map(([k]) => +k.slice(2)));
    }
    if (u.searchParams.has("drop")) { for (const i of u.searchParams.get("drop").split(",")) await this.s.delete("m:" + i); return json({}); }
    if (st) { if (RANK[st] > (RANK[await this.s.get(id)] || 0)) await this.s.put(id, st); return json({}); }
    const out = {};
    for (const i of (u.searchParams.get("ids") || "").split(",").slice(0, 30)) { const v = i && await this.s.get(i); if (v) out[i] = v; }
    return json(out);
  }
}

// Timer poora hone wale order messages group se delete karo
async function cleanup(env) {
  const store = env.STORE.get(env.STORE.idFromName("orders"));
  const ids = await (await store.fetch("https://s/?list")).json();
  let deleted = 0;
  for (let i = 0; i < ids.length && i < 2000; i += 100) {
    const part = ids.slice(i, i + 100);
    const r = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN.trim()}/deleteMessages`, { method: "POST",
      headers: { "Content-Type": "application/json" }, body: JSON.stringify({ chat_id: env.CHAT_ID.trim(), message_ids: part }) }).then(r => r.json());
    if (!r.ok) continue;
    deleted += part.length;
    await store.fetch("https://s/?drop=" + part.join(","));
  }
  return { found: ids.length, deleted };
}

export default {
  async scheduled(event, env, ctx) { ctx.waitUntil(cleanup(env)); },
  async fetch(request, env) {
    const url = new URL(request.url), p = url.pathname;
    if (!p.startsWith("/api/")) return env.ASSETS.fetch(request);
    const token = (env.BOT_TOKEN || "").trim(), chat = (env.CHAT_ID || "").trim();
    const tg = (m, b) => fetch(`https://api.telegram.org/bot${token}/${m}`,
      { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(b) }).then(r => r.json());
    const store = () => env.STORE.get(env.STORE.idFromName("orders"));
    const keyOk = key => !!env.MENU_KEY && key === env.MENU_KEY.trim();
    const sameSite = request.headers.get("Origin") === url.origin;

    const repo = (env.GITHUB_REPO || "").trim().replace(/^https:\/\/github\.com\//, "").replace(/\/$/, "") || "Sameerkh0/sajilo-mart";
    const ghHeaders = { Authorization: `Bearer ${(env.GITHUB_TOKEN || "").trim()}`, Accept: "application/vnd.github+json", "User-Agent": "dairah" };

    if (p === "/api/check") return json({ repo,
      github_status: (await fetch(`https://api.github.com/repos/${repo}/contents/settings.json`, { headers: ghHeaders })).status, bot_token: !!token, chat_id: !!chat, menu_key: !!env.MENU_KEY, github_token: !!env.GITHUB_TOKEN,
      telegram_ok: !!(token && chat && (await tg("getChat", { chat_id: chat })).ok) });

    // Ek baar kholo: /api/setup?key=MENU_KEY  (rider buttons chalu hote hain)
    if (p === "/api/setup") {
      if (!keyOk(url.searchParams.get("key"))) return json({ ok: false }, 401);
      return json(await tg("setWebhook", { url: url.origin + "/api/tg", secret_token: await sign(token, "hook"), allowed_updates: ["callback_query"] }));
    }

    if (p === "/api/tg" && request.method === "POST") {
      if (request.headers.get("X-Telegram-Bot-Api-Secret-Token") !== await sign(token, "hook")) return json({ ok: false }, 401);
      const cb = (await request.json()).callback_query;
      const m = cb && /^(rdy|way|del)_#?(.+)$/.exec(cb.data || "");
      if (!m || !cb.message || String(cb.message.chat.id) !== chat) return json({ ok: true });
      const st = { rdy: "ready", way: "ontheway", del: "delivered" }[m[1]];
      await store().fetch(`https://s/?id=${encodeURIComponent(m[2])}&st=${st}`);
      await tg("answerCallbackQuery", { callback_query_id: cb.id, text: LABEL[st] });
      const base = (cb.message.text || "").split("\n\n📌 LIVE STATUS:")[0];
      await tg("editMessageText", { chat_id: chat, message_id: cb.message.message_id, text: base + "\n\n📌 LIVE STATUS: " + LABEL[st],
        disable_web_page_preview: true, reply_markup: st === "delivered" ? undefined : cb.message.reply_markup });
      return json({ ok: true });
    }

    if (p === "/api/status") return store().fetch("https://s/?ids=" + encodeURIComponent(url.searchParams.get("ids") || ""));

    if (p === "/api/order" && request.method === "POST") {
      if (!sameSite) return json({ ok: false }, 403);
      const { msg, orderId } = await request.json();
      const id = String(orderId).replace(/[^\w-]/g, "").slice(0, 30);
      if (typeof msg !== "string" || !msg.startsWith("New Order - Sajilo") || msg.length > 3800) return json({ ok: false }, 400);
      const btn = (text, k) => ({ text, callback_data: k + "_" + id });
      const r = await tg("sendMessage", { chat_id: chat, text: msg, disable_web_page_preview: true,
        reply_markup: { inline_keyboard: [[btn("👨‍🍳 Order Ready", "rdy"), btn("🛵 On the Way", "way")], [btn("✅ Delivered", "del")]] } });
      if (!r.ok) return json({ ok: false }, 502);
      await store().fetch("https://s/?add=" + r.result.message_id);
      return json({ ok: true, msgId: r.result.message_id, sig: await sign(token, "m" + r.result.message_id) });
    }

    if (p === "/api/cancel" && request.method === "POST") {
      const q = await request.json();
      // Sirf wahi customer cancel kar sake jiske paas is order ka sign hai
      if (!sameSite || q.sig !== await sign(token, "m" + q.msgId)) return json({ ok: false }, 403);
      await tg("deleteMessage", { chat_id: chat, message_id: q.msgId });
      const note = await tg("sendMessage", { chat_id: chat, text: String(q.text || "").slice(0, 300) });
      if (note.ok) await store().fetch("https://s/?add=" + note.result.message_id);
      return json({ ok: true });
    }

    // Control panel: auto delete setting
    if (p === "/api/timer") {
      if (!keyOk(request.headers.get("X-Key"))) return json({ ok: false }, 401);
      if (request.method !== "POST") return store().fetch("https://s/?timer");
      const q = await request.json(), c = { tz: Math.round(Number(q.tz)) || 0 };
      if (q.mode === "fix" && /^([01]\d|2[0-3]):[0-5]\d$/.test(q.time)) Object.assign(c, { mode: "fix", time: q.time });
      else if (q.mode === "after" && Number.isInteger(q.mins) && q.mins >= 1 && q.mins <= 1440) Object.assign(c, { mode: "after", mins: q.mins });
      else if (q.mode === "off") c.mode = "off";
      else return json({ ok: false }, 400);
      return store().fetch("https://s/", { method: "POST", body: JSON.stringify(c) });
    }

    // /api/cleanup?key=MENU_KEY (jinka time poora hua unhe abhi delete karta hai)
    if (p === "/api/cleanup") {
      if (!keyOk(url.searchParams.get("key"))) return json({ ok: false }, 401);
      return json(await cleanup(env));
    }

    // Admin panel ke liye: GitHub token yahan se lagta hai
    if (p === "/api/gh") {
      if (!keyOk(request.headers.get("X-Key"))) return json({ ok: false }, 401);
      const path = url.searchParams.get("path") || "";
      const read = request.method === "GET";
      if (!/^(settings\.json|(item|banner[1-4])_\d+\.jpg)$/.test(path) && !(read && path === "index.html")) return json({ ok: false }, 400);
      const r = await fetch(`https://api.github.com/repos/${repo}/contents/${path}`, {
        method: read ? "GET" : "PUT",
        headers: ghHeaders,
        body: read ? undefined : await request.text() });
      return new Response(r.body, { status: r.status === 401 ? 502 : r.status, headers: { "Content-Type": "application/json" } });
    }
    return json({ ok: false }, 404);
  }
};
