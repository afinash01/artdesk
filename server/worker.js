// ArtDesk referral server — Cloudflare Worker + D1 (binding name: DB, secret: ADMIN_KEY)
// Anonymous: only a random install ID and app version are ever sent.
const ID_RE = /^[a-zA-Z0-9-]{8,64}$/;
const CLAIM_WINDOW_MS = 7 * 864e5;
const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { "content-type": "application/json; charset=utf-8" } });
const html = (b, s = 200) => new Response(b, { status: s, headers: { "content-type": "text/html; charset=utf-8" } });
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const day = () => new Date().toISOString().slice(0, 10);
const authed = (req, env) => env.ADMIN_KEY && req.headers.get("authorization") === "Bearer " + env.ADMIN_KEY;
async function sha(s) { const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)); return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 32); }
async function body(req) { try { return await req.json(); } catch { return {}; } }
async function node(env, id) { return env.DB.prepare("SELECT * FROM nodes WHERE id=?").bind(id).first(); }
async function ensure(env, id) { await env.DB.prepare("INSERT OR IGNORE INTO nodes(id) VALUES(?)").bind(id).run(); }
async function limited(env, req, route, max) {
  const ip = req.headers.get("cf-connecting-ip") || "0";
  const k = await sha(ip + route + day() + new Date().getUTCHours());
  await env.DB.prepare("INSERT INTO hits(k,n) VALUES(?,1) ON CONFLICT(k) DO UPDATE SET n=n+1").bind(k).run();
  const r = await env.DB.prepare("SELECT n FROM hits WHERE k=?").bind(k).first();
  return r && r.n > max;
}

async function tree(env, id) {
  const all = (await env.DB.prepare("SELECT * FROM nodes").all()).results || [];
  const kids = {};
  for (const n of all) if (n.parent) (kids[n.parent] = kids[n.parent] || []).push(n);
  let total = 0;
  const seen = new Set();
  const build = (n, depth) => {
    seen.add(n.id);
    const ch = (kids[n.id] || []).filter((c) => !seen.has(c.id));
    const children = depth < 50 ? ch.map((c) => { if (c.pinged) total++; return build(c, depth + 1); }) : [];
    return { id: n.id, label: n.label, seq: n.seq, first_seen: n.first_seen, last_seen: n.last_seen, version: n.version, clicks: n.clicks || 0, direct_installs: ch.filter((c) => c.pinged).length, children };
  };
  const root = all.find((n) => n.id === id) || { id };
  return { tree: build(root, 0), total_downline: total };
}

const SETUP_URL = "https://github.com/afinash01/artdesk/releases/latest/download/ArtDesk-Setup.exe";
function goPage(origin, ref) {
  return `<!DOCTYPE html><html lang="uk"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>ArtDesk</title>
<style>body{margin:0;background:#161a22;color:#e8ecf3;font:16px/1.55 system-ui,sans-serif;display:grid;place-items:center;min-height:100vh}main{max-width:560px;padding:28px;background:#212733;border:1px solid #2a313e;border-radius:16px;margin:16px}h1{margin:0 0 6px;font-size:30px}p{color:#8b94a7}a.b{display:inline-block;background:#4c9bff;color:#06142a;font-weight:700;padding:14px 22px;border-radius:10px;text-decoration:none;font-size:18px}ol{padding-left:20px}li{margin:6px 0}small{color:#8b94a7}</style></head>
<body><main><h1>ArtDesk</h1><p>Робочий стіл художника: програми, проєкти, файли, замовлення й оплати в одному вікні. Для Windows 10 і 11.</p>
<a class="b" href="${SETUP_URL}">Завантажити ArtDesk</a>
<ol><li>Відкрий завантажений файл ArtDesk-Setup.exe.</li><li>Якщо Windows покаже синє вікно «Windows захистила ваш ПК», натисни «Докладніше» і «Усе одно запустити».</li><li>Тисни «Далі» і «Встановити». ArtDesk зʼявиться на робочому столі.</li></ol>
<small>Безкоштовно. Програма оновлюється сама.</small></main></body></html>`;
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const p = url.pathname.replace(/\/+$/, "") || "/";
    const now = Date.now();
    try {
      if (p === "/ping" && req.method === "POST") {
        if (await limited(env, req, "ping", 120)) return json({ ok: false }, 429);
        const { id, v } = await body(req);
        if (!ID_RE.test(id || "")) return json({ ok: false }, 400);
        await env.DB.prepare("INSERT INTO nodes(id,first_seen,last_seen,version,pinged) VALUES(?,?,?,?,1) ON CONFLICT(id) DO UPDATE SET first_seen=COALESCE(first_seen,excluded.first_seen), last_seen=excluded.last_seen, version=excluded.version, pinged=1").bind(id, now, now, String(v || "").slice(0, 20)).run();
        await env.DB.prepare("INSERT INTO pings(day,id) VALUES(?,?) ON CONFLICT DO NOTHING").bind(day(), id).run();
        const me = await node(env, id);
        if (me && !me.claimed && !me.parent && now - (me.first_seen || now) < CLAIM_WINDOW_MS) {
          const pk = await sha("via" + (req.headers.get("cf-connecting-ip") || "0"));
          const pend = await env.DB.prepare("SELECT ref, ts FROM pending WHERE k=?").bind(pk).first();
          if (pend && pend.ref !== id && now - pend.ts < CLAIM_WINDOW_MS) {
            let cur = pend.ref, hops = 0, cyc = false;
            while (cur && hops++ < 60) { if (cur === id) { cyc = true; break; } cur = (await node(env, cur))?.parent; }
            const ph = await node(env, pend.ref);
            if (!cyc && ph && ph.label && !ph.pinged && ph.parent) {
              // named invite («Іменне запрошення»): the new install takes the invite's name and place in the tree
              await env.DB.prepare("UPDATE nodes SET parent=?, label=COALESCE(label,?), clicks=COALESCE(clicks,0)+COALESCE(?,0), claimed=1 WHERE id=?").bind(ph.parent, ph.label, ph.clicks || 0, id).run();
              await env.DB.prepare("UPDATE nodes SET parent=? WHERE parent=?").bind(id, ph.id).run();
              await env.DB.prepare("DELETE FROM nodes WHERE id=?").bind(ph.id).run();
            } else if (!cyc) await env.DB.prepare("UPDATE nodes SET parent=?, claimed=1 WHERE id=?").bind(pend.ref, id).run();
            await env.DB.prepare("DELETE FROM pending WHERE k=?").bind(pk).run();
          }
        }
        return json({ ok: true });
      }
      if (p === "/stt" && req.method === "POST") {
        // Voice commands: short WAV clip (base64) -> text via Workers AI Whisper.
        if (!env.AI) return json({ ok: false, error: "no-ai" }, 503);
        if (await limited(env, req, "stt", 300)) return json({ ok: false }, 429);
        const raw = await req.text();
        if (raw.length > 3000000) return json({ ok: false }, 413);
        let b; try { b = JSON.parse(raw); } catch (e) { return json({ ok: false }, 400); }
        if (!ID_RE.test(b.id || "") || typeof b.audio !== "string" || b.audio.length < 100) return json({ ok: false }, 400);
        const o = { audio: b.audio };
        if (/^[a-z]{2}$/.test(b.lang || "")) o.language = b.lang;
        if (typeof b.prompt === "string") o.initial_prompt = b.prompt.slice(0, 400);
        const r = await env.AI.run("@cf/openai/whisper-large-v3-turbo", o);
        return json({ ok: true, text: String(r?.text || "").trim() });
      }
      if (p === "/go" && req.method === "GET") {
        const ref = url.searchParams.get("ref") || "";
        if (ID_RE.test(ref) && !(await limited(env, req, "go", 60))) {
          const k = await sha((req.headers.get("cf-connecting-ip") || "0") + day() + ref);
          const r = await env.DB.prepare("INSERT INTO clicks(k) VALUES(?) ON CONFLICT DO NOTHING").bind(k).run();
          if (r.meta?.changes) { await ensure(env, ref); await env.DB.prepare("UPDATE nodes SET clicks=COALESCE(clicks,0)+1 WHERE id=?").bind(ref).run(); }
          const ipk = await sha("via" + (req.headers.get("cf-connecting-ip") || "0"));
          await env.DB.prepare("INSERT INTO pending(k,ref,ts) VALUES(?,?,?) ON CONFLICT(k) DO UPDATE SET ref=excluded.ref, ts=excluded.ts").bind(ipk, ref, now).run();
        }
        return html(goPage(url.origin, ID_RE.test(ref) ? ref : ""));
      }
      if (p === "/download" && req.method === "GET") {
        const f = await env.DB.prepare("SELECT body FROM files WHERE name='artdesk.html'").first();
        if (!f) return html("<p>Файл ArtDesk ще не завантажено на сервер.</p>", 404);
        const ref = url.searchParams.get("ref") || "";
        const meta = `<meta name="artdesk-server" content="${esc(url.origin)}">` + (ID_RE.test(ref) ? `<meta name="artdesk-ref" content="${esc(ref)}">` : "");
        const out = f.body.replace(/<meta name="artdesk-(ref|server)"[^>]*>/g, "").replace(/<title>/i, meta + "<title>");
        return new Response(out, { headers: { "content-type": "text/html; charset=utf-8", "content-disposition": "attachment; filename=\"artdesk.html\"" } });
      }
      if (p === "/claim" && req.method === "POST") {
        if (await limited(env, req, "claim", 30)) return json({ ok: false }, 429);
        const { id, ref } = await body(req);
        if (!ID_RE.test(id || "") || !ID_RE.test(ref || "") || id === ref) return json({ ok: false, why: "bad" }, 400);
        const me = await node(env, id);
        if (!me || !me.pinged) return json({ ok: false, why: "no ping" }, 409);
        if (me.claimed) return json({ ok: true, already: true });
        if (me.first_seen && now - me.first_seen > CLAIM_WINDOW_MS) return json({ ok: false, why: "late" }, 409);
        // no cycles: ref must not be inside my own downline
        let cur = ref, hops = 0;
        while (cur && hops++ < 60) { if (cur === id) return json({ ok: false, why: "cycle" }, 409); cur = (await node(env, cur))?.parent; }
        await ensure(env, ref);
        await env.DB.prepare("UPDATE nodes SET parent=?, claimed=1 WHERE id=?").bind(ref, id).run();
        return json({ ok: true });
      }
      if (p === "/report" && req.method === "POST") {
        if (await limited(env, req, "report", 20)) return json({ ok: false }, 429);
        const { v, issue, error } = await body(req);
        await env.DB.prepare("INSERT INTO reports(ts,v,issue,error) VALUES(?,?,?,?)").bind(now, String(v || "").slice(0, 20), String(issue || "").slice(0, 500), String(error || "").slice(0, 2000)).run();
        return json({ ok: true });
      }
      // ---- admin (Authorization: Bearer ADMIN_KEY) ----
      if (["/referrals", "/label", "/next_seq", "/stats", "/reports", "/upload"].includes(p)) {
        if (!authed(req, env)) return json({ ok: false }, 401);
        if (p === "/referrals") { const id = url.searchParams.get("id") || ""; if (!ID_RE.test(id)) return json({ ok: false }, 400); return json(await tree(env, id)); }
        if (p === "/label" && req.method === "POST") {
          const { id, label, parent } = await body(req);
          if (!ID_RE.test(id || "") || (parent && !ID_RE.test(parent))) return json({ ok: false }, 400);
          await ensure(env, id);
          if (parent) {
            const seq = ((await env.DB.prepare("SELECT MAX(seq) m FROM nodes WHERE parent=?").bind(parent).first())?.m || 0) + 1;
            await env.DB.prepare("UPDATE nodes SET parent=COALESCE(parent,?), seq=COALESCE(seq,?) WHERE id=?").bind(parent, seq, id).run();
          }
          if (label !== undefined) await env.DB.prepare("UPDATE nodes SET label=? WHERE id=?").bind(String(label).slice(0, 80), id).run();
          return json({ ok: true });
        }
        if (p === "/next_seq") { const id = url.searchParams.get("id") || ""; const m = (await env.DB.prepare("SELECT MAX(seq) m FROM nodes WHERE parent=?").bind(id).first())?.m || 0; return json({ next: m + 1 }); }
        if (p === "/stats") {
          const u = (await env.DB.prepare("SELECT COUNT(*) c FROM nodes WHERE pinged=1").first())?.c || 0;
          const t = (await env.DB.prepare("SELECT COUNT(*) c FROM pings WHERE day=?").bind(day()).first())?.c || 0;
          return json({ unique_installs: u, pings_today: t });
        }
        if (p === "/reports") return json({ reports: (await env.DB.prepare("SELECT ts,v,issue,error FROM reports ORDER BY ts DESC LIMIT 200").all()).results || [] });
        if (p === "/upload" && req.method === "POST") {
          const b = await req.text();
          if (!b.includes("claude-artifacts-manifest") || b.length > 5e6) return json({ ok: false, why: "not ArtDesk" }, 400);
          await env.DB.prepare("INSERT INTO files(name,body,updated) VALUES('artdesk.html',?,?) ON CONFLICT(name) DO UPDATE SET body=excluded.body, updated=excluded.updated").bind(b, now).run();
          return json({ ok: true, bytes: b.length });
        }
      }
      if (p === "/") return html(goPage(url.origin, ""));
      return json({ ok: false }, 404);
    } catch (e) {
      return json({ ok: false, error: String(e && e.message || e) }, 500);
    }
  },
};
