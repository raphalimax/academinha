// Academinha: ponte com o Strava (Supabase Edge Function "strava").
// Guarda o client_secret e os tokens do Strava no servidor; o app nunca vê nenhum dos dois.
// Segredos necessários (Edge Functions → Secrets): STRAVA_CLIENT_ID, STRAVA_CLIENT_SECRET.
// SUPABASE_URL e SUPABASE_SERVICE_ROLE_KEY já vêm prontos no ambiente da função.
//
// Ações (POST JSON {action, ...}, com o login do usuário no header Authorization):
//   authorize_url {redirect_uri, state} -> {url}
//   exchange      {code}                -> troca o código por tokens e já sincroniza
//   sync          {}                    -> busca atividades novas (e calorias) no Strava
//   disconnect    {}                    -> revoga o acesso no Strava e apaga tokens e atividades

import { createClient } from "npm:@supabase/supabase-js@2.118.0";

const CLIENT_ID = Deno.env.get("STRAVA_CLIENT_ID") ?? "";
const CLIENT_SECRET = Deno.env.get("STRAVA_CLIENT_SECRET") ?? "";
const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false },
});

const BACKFILL_DAYS = 90;     // primeira sincronização: últimos 90 dias
const DETAIL_PER_SYNC = 25;   // calorias só vêm no detalhe: 1 chamada por atividade (limite do Strava: 100 a cada 15 min)

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

class HttpError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

async function stravaToken(params: Record<string, string>) {
  const r = await fetch("https://www.strava.com/oauth/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: CLIENT_ID, client_secret: CLIENT_SECRET, ...params }),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new HttpError(502, "Strava recusou o token: " + (data.message ?? r.status));
  return data;
}

type TokenRow = {
  user_id: string; athlete_id: number; access_token: string; refresh_token: string;
  expires_at: number; scope: string | null; last_sync_at: string | null;
};

async function getTokens(userId: string): Promise<TokenRow | null> {
  const { data, error } = await admin.from("strava_tokens").select("*").eq("user_id", userId).maybeSingle();
  if (error) throw new HttpError(500, error.message);
  return data;
}

async function freshAccessToken(row: TokenRow): Promise<string> {
  if (row.expires_at > Math.floor(Date.now() / 1000) + 120) return row.access_token;
  const t = await stravaToken({ grant_type: "refresh_token", refresh_token: row.refresh_token });
  const { error } = await admin.from("strava_tokens").update({
    access_token: t.access_token, refresh_token: t.refresh_token, expires_at: t.expires_at,
  }).eq("user_id", row.user_id);
  if (error) throw new HttpError(500, error.message);
  return t.access_token;
}

async function stravaGet(token: string, path: string) {
  const r = await fetch("https://www.strava.com/api/v3" + path, { headers: { Authorization: "Bearer " + token } });
  if (r.status === 429) throw new HttpError(429, "Limite de chamadas do Strava atingido. Tente de novo em 15 minutos.");
  if (r.status === 401) throw new HttpError(401, "O Strava recusou o acesso. Desconecte e conecte de novo.");
  if (!r.ok) throw new HttpError(502, "Erro do Strava (" + r.status + ")");
  return r.json();
}

// deno-lint-ignore no-explicit-any
function summaryRow(userId: string, a: any) {
  return {
    user_id: userId,
    id: a.id,
    name: a.name ?? "",
    sport_type: a.sport_type ?? a.type ?? "Workout",
    start_date: a.start_date,
    start_local: String(a.start_date_local ?? a.start_date).slice(0, 19),
    day: String(a.start_date_local ?? a.start_date).slice(0, 10),
    elapsed_time: a.elapsed_time ?? null,
    moving_time: a.moving_time ?? null,
    distance: a.distance ?? null,
    total_elevation_gain: a.total_elevation_gain ?? null,
    average_heartrate: a.average_heartrate ?? null,
    max_heartrate: a.max_heartrate ?? null,
    average_speed: a.average_speed ?? null,
    device_name: a.device_name ?? null,
  };
}

async function sync(userId: string) {
  const row = await getTokens(userId);
  if (!row) return { connected: false };
  const token = await freshAccessToken(row);

  // 1) Lista: o que mudou desde a última sincronização (com 2 dias de folga para uploads atrasados)
  const since = row.last_sync_at
    ? Math.floor(new Date(row.last_sync_at).getTime() / 1000) - 2 * 86400
    : Math.floor(Date.now() / 1000) - BACKFILL_DAYS * 86400;
  let listed = 0;
  for (let page = 1; page <= 5; page++) {
    const acts = await stravaGet(token, `/athlete/activities?after=${since}&per_page=100&page=${page}`);
    if (!Array.isArray(acts) || !acts.length) break;
    // upsert sem sobrescrever calories/detail_done de linhas já detalhadas
    const rows = acts.map((a) => summaryRow(userId, a));
    const { error } = await admin.from("strava_activities").upsert(rows, { onConflict: "id", ignoreDuplicates: false });
    if (error) throw new HttpError(500, error.message);
    listed += acts.length;
    if (acts.length < 100) break;
  }

  // 2) Detalhe (calorias e dispositivo) das que ainda não foram detalhadas, das mais novas para as mais velhas
  const { data: pending, error: pErr } = await admin.from("strava_activities")
    .select("id").eq("user_id", userId).eq("detail_done", false)
    .order("start_date", { ascending: false }).limit(DETAIL_PER_SYNC);
  if (pErr) throw new HttpError(500, pErr.message);
  let detailed = 0;
  let note: string | null = null;
  for (const p of pending ?? []) {
    try {
      const d = await stravaGet(token, `/activities/${p.id}`);
      const { error } = await admin.from("strava_activities").update({
        ...summaryRow(userId, d),
        calories: typeof d.calories === "number" ? d.calories : null,
        detail_done: true,
      }).eq("id", p.id).eq("user_id", userId);
      if (error) throw new HttpError(500, error.message);
      detailed++;
    } catch (e) {
      if (e instanceof HttpError && e.status === 429) { note = e.message; break; }
      if (e instanceof HttpError && e.status === 502) continue; // atividade apagada/indisponível: tenta na próxima
      throw e;
    }
  }
  const { count } = await admin.from("strava_activities").select("id", { count: "exact", head: true })
    .eq("user_id", userId).eq("detail_done", false);

  await admin.from("strava_tokens").update({ last_sync_at: new Date().toISOString() }).eq("user_id", userId);
  return { connected: true, athlete_id: row.athlete_id, listed, detailed, pending_detail: count ?? 0, note };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  try {
    if (req.method !== "POST") throw new HttpError(405, "Use POST");
    if (!CLIENT_ID || !CLIENT_SECRET) throw new HttpError(500, "Faltam os segredos STRAVA_CLIENT_ID / STRAVA_CLIENT_SECRET na função.");

    // Quem está chamando: só o usuário logado no app (token de sessão do Supabase)
    const jwt = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
    const { data: u, error: uErr } = await admin.auth.getUser(jwt);
    if (uErr || !u?.user) throw new HttpError(401, "Entre na sincronização do app primeiro.");
    const userId = u.user.id;

    const body = await req.json().catch(() => ({}));
    switch (body.action) {
      case "authorize_url": {
        const redirect = String(body.redirect_uri ?? "");
        if (!/^https:\/\/[^\s]+$|^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//.test(redirect)) throw new HttpError(400, "redirect_uri inválido");
        const url = "https://www.strava.com/oauth/authorize?" + new URLSearchParams({
          client_id: CLIENT_ID, response_type: "code", redirect_uri: redirect,
          approval_prompt: "auto", scope: "read,activity:read_all", state: String(body.state ?? ""),
        });
        return json({ url });
      }
      case "exchange": {
        if (!body.code) throw new HttpError(400, "Falta o código do Strava.");
        const t = await stravaToken({ grant_type: "authorization_code", code: String(body.code) });
        const scope = String(body.scope ?? "");
        if (scope && !/activity:read/.test(scope)) {
          throw new HttpError(400, "Sem permissão para ler atividades. Conecte de novo e deixe marcada a opção de ver atividades.");
        }
        const { error } = await admin.from("strava_tokens").upsert({
          user_id: userId, athlete_id: t.athlete?.id ?? 0, access_token: t.access_token,
          refresh_token: t.refresh_token, expires_at: t.expires_at, scope: scope || null, last_sync_at: null,
        });
        if (error) throw new HttpError(500, error.message);
        return json(await sync(userId));
      }
      case "sync":
        return json(await sync(userId));
      case "disconnect": {
        const row = await getTokens(userId);
        if (row) {
          try {
            const token = await freshAccessToken(row);
            await fetch("https://www.strava.com/oauth/deauthorize", {
              method: "POST", headers: { Authorization: "Bearer " + token },
            });
          } catch (_) { /* se o Strava falhar, apaga do nosso lado mesmo assim */ }
          await admin.from("strava_activities").delete().eq("user_id", userId);
          await admin.from("strava_tokens").delete().eq("user_id", userId);
        }
        return json({ connected: false });
      }
      default:
        throw new HttpError(400, "Ação desconhecida");
    }
  } catch (e) {
    const status = e instanceof HttpError ? e.status : 500;
    return json({ error: (e as Error).message ?? String(e) }, status);
  }
});
