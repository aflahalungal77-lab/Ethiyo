import { createClient } from "https://esm.sh/@supabase/supabase-js@2.57.4";

const URL = Deno.env.get("SUPABASE_URL")!;
const KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const db = createClient(URL, KEY, { auth: { persistSession: false, autoRefreshToken: false } });
const ALLOWED_ORIGINS = new Set(["https://ethiyo.vercel.app"]);
const cors = { "Access-Control-Allow-Origin": "https://ethiyo.vercel.app", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS", "Vary": "Origin", "Content-Type": "application/json" };

function reply(body: unknown, status = 200) { return new Response(JSON.stringify(body), { status, headers: cors }); }
function randomHex(bytes = 32) { const a = crypto.getRandomValues(new Uint8Array(bytes)); return [...a].map(x => x.toString(16).padStart(2, "0")).join(""); }
async function sha(value: string) { const bytes = new TextEncoder().encode(value); const digest = await crypto.subtle.digest("SHA-256", bytes); return [...new Uint8Array(digest)].map(x => x.toString(16).padStart(2, "0")).join(""); }
function pin6() {
  const max = 4294000000;
  let value = 0;
  do { const a = new Uint32Array(1); crypto.getRandomValues(a); value = a[0]; } while (value >= max);
  return String(value % 1000000).padStart(6, "0");
}
function validName(v: unknown) { return typeof v === "string" && v.trim().length >= 1 && v.trim().length <= 40; }
async function takeRateLimit(req: Request, scope: "create" | "join", limit: number) {
  const ip = req.headers.get("cf-connecting-ip") || req.headers.get("x-real-ip") || req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
  const ipHash = await sha(ip + "|" + new Date().toISOString().slice(0, 10));
  const { data, error } = await db.rpc("ethiyo_take_rate_limit", { p_scope: scope, p_ip_hash: ipHash, p_limit: limit, p_window_seconds: 900 });
  if (error) throw error;
  return data === true;
}

async function session(token: unknown) {
  if (typeof token !== "string" || token.length !== 64) return null;
  const token_hash = await sha(token);
  const { data: device, error: de } = await db.from("journey_devices").select("id,journey_id,device_role,display_name,revoked_at").eq("token_hash", token_hash).is("revoked_at", null).maybeSingle();
  if (de || !device) return null;
  const { data: journey, error: je } = await db.from("journeys").select("id,created_at,ended_at,expires_at,sharing_status,sharing_updated_at").eq("id", device.journey_id).maybeSingle();
  if (je || !journey || journey.ended_at || (journey.expires_at && new Date(journey.expires_at).getTime() < Date.now())) return null;
  return { device, journey };
}

Deno.serve(async (req) => {
  const origin = req.headers.get("origin");
  if (origin && !ALLOWED_ORIGINS.has(origin)) return reply({ error: "Origin not allowed." }, 403);
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return reply({ error: "Method not allowed." }, 405);
  try {
    const body = await req.json();
    const action = body?.action;

    if (action === "create") {
      if (!await takeRateLimit(req, "create", 5)) return reply({ error: "Too many journey attempts. Please wait 15 minutes and try again." }, 429);
      if (!validName(body.display_name)) return reply({ error: "Enter a name (1–40 characters)." }, 400);
      const pin = pin6();
      const token = randomHex();
      const now = new Date();
      const expires = new Date(now.getTime() + 24 * 60 * 60 * 1000).toISOString();
      const pinExpires = new Date(now.getTime() + 10 * 60 * 1000).toISOString();
      const { data: journey, error: je } = await db.from("journeys").insert({ title: "My journey", expires_at: expires, sharing_status: "not_started" }).select("id").single();
      if (je || !journey) throw je ?? new Error("Could not create journey");
      const { error: de } = await db.from("journey_devices").insert({ journey_id: journey.id, device_role: "traveller", display_name: body.display_name.trim(), token_hash: await sha(token) });
      if (de) { await db.from("journeys").delete().eq("id", journey.id); throw de; }
      const { error: pe } = await db.from("pairing_codes").insert({ journey_id: journey.id, pin_hash: await sha(pin), expires_at: pinExpires });
      if (pe) { await db.from("journey_devices").delete().eq("journey_id", journey.id); await db.from("journeys").delete().eq("id", journey.id); throw pe; }
      return reply({ journey_id: journey.id, session_token: token, pin, pin_expires_at: pinExpires });
    }

    if (action === "join") {
      if (!await takeRateLimit(req, "join", 10)) return reply({ error: "Too many PIN attempts. Please wait 15 minutes before trying again." }, 429);
      if (!validName(body.display_name) || !/^\\d{6}$/.test(body.pin ?? "")) return reply({ error: "Enter your name and the 6-digit code." }, 400);
      const pin_hash = await sha(body.pin);
      const { data: journeyId, error: redeemError } = await db.rpc("ethiyo_redeem_pairing_code", { p_pin_hash: pin_hash });
      if (redeemError) throw redeemError;
      if (!journeyId) return reply({ error: "That code is invalid, expired, or already used." }, 400);
      const { data: journey } = await db.from("journeys").select("id,ended_at,expires_at").eq("id", journeyId).maybeSingle();
      if (!journey || journey.ended_at || (journey.expires_at && new Date(journey.expires_at).getTime() < Date.now())) return reply({ error: "This journey has ended." }, 410);
      const token = randomHex();
      const { error: de } = await db.from("journey_devices").insert({ journey_id: journeyId, device_role: "viewer", display_name: body.display_name.trim(), token_hash: await sha(token) });
      if (de) throw de;
      return reply({ journey_id: journeyId, session_token: token });
    }

    const auth = await session(body.session_token);
    if (!auth) return reply({ error: "Session expired or disconnected. Pair again." }, 401);

    if (action === "snapshot") {
      const afterId = Number.isSafeInteger(Number(body.route_after_id)) ? Math.max(0, Number(body.route_after_id)) : 0;
      let routeQuery = db.from("location_points")
        .select("id,latitude,longitude,recorded_at")
        .eq("journey_id", auth.journey.id)
        .order("id", { ascending: true })
        .limit(1000);
      if (afterId > 0) routeQuery = routeQuery.gt("id", afterId);
      const [{ data: location, error: locationError }, { data: updates, error: updatesError }, { data: emergencyContact, error: contactError }, { data: routePoints, error: routeError }] = await Promise.all([
        db.from("location_points").select("latitude,longitude,accuracy_m,recorded_at").eq("journey_id", auth.journey.id).order("recorded_at", { ascending: false }).limit(1).maybeSingle(),
        db.from("travel_updates").select("id,message,created_at").eq("journey_id", auth.journey.id).order("created_at", { ascending: false }).limit(60),
        db.from("journey_emergency_contacts").select("contact_name,phone_number,updated_at").eq("journey_id", auth.journey.id).maybeSingle(),
        routeQuery
      ]);
      if (locationError || updatesError || contactError || routeError) throw locationError ?? updatesError ?? contactError ?? routeError;
      const safeUpdates = (updates ?? []).filter((item: any) => !String(item.message || "").startsWith("ETHIYO_EMERGENCY|"));
      return reply({
        location: location ?? null,
        route_points: routePoints ?? [],
        route_has_more: (routePoints ?? []).length === 1000,
        journey_created_at: auth.journey.created_at,
        updates: safeUpdates,
        emergency_contact: emergencyContact ? { name: emergencyContact.contact_name, phone: emergencyContact.phone_number, updated_at: emergencyContact.updated_at } : null,
        sharing_status: auth.journey.sharing_status,
        sharing_updated_at: auth.journey.sharing_updated_at
      });
    }

    if (action === "location") {
      if (auth.device.device_role !== "traveller") return reply({ error: "Only the traveller can share location." }, 403);
      const lat = Number(body.latitude), lng = Number(body.longitude), accuracy = body.accuracy_m == null ? null : Number(body.accuracy_m);
      if (!Number.isFinite(lat) || lat < -90 || lat > 90 || !Number.isFinite(lng) || lng < -180 || lng > 180 || (accuracy !== null && (!Number.isFinite(accuracy) || accuracy < 0 || accuracy > 100000))) return reply({ error: "Invalid location data." }, 400);
      const { error } = await db.from("location_points").insert({ journey_id: auth.journey.id, latitude: lat, longitude: lng, accuracy_m: accuracy });
      if (error) throw error;
      const { error: statusError } = await db.from("journeys").update({ sharing_status: "active", sharing_updated_at: new Date().toISOString() }).eq("id", auth.journey.id).is("ended_at", null);
      if (statusError) throw statusError;
      return reply({ ok: true });
    }

    if (action === "pause") {
      if (auth.device.device_role !== "traveller") return reply({ error: "Only the traveller can pause sharing." }, 403);
      const { error } = await db.from("journeys").update({ sharing_status: "paused", sharing_updated_at: new Date().toISOString() }).eq("id", auth.journey.id).is("ended_at", null);
      if (error) throw error;
      return reply({ ok: true });
    }

    if (action === "emergency_contact") {
      if (auth.device.device_role !== "traveller") return reply({ error: "Only the traveller can manage this contact." }, 403);
      if (body.operation === "clear") {
        const { error } = await db.from("journey_emergency_contacts").delete().eq("journey_id", auth.journey.id);
        if (error) throw error;
        return reply({ ok: true });
      }
      const name = typeof body.name === "string" ? body.name.trim() : "";
      const phone = typeof body.phone === "string" ? body.phone.trim() : "";
      if (name.length < 2 || name.length > 60 || phone.length < 7 || phone.length > 20 || !/^[+0-9() .-]+$/.test(phone)) return reply({ error: "Enter a valid contact name and phone number." }, 400);
      const { error } = await db.from("journey_emergency_contacts").upsert({ journey_id: auth.journey.id, contact_name: name, phone_number: phone, updated_at: new Date().toISOString() }, { onConflict: "journey_id" });
      if (error) throw error;
      return reply({ ok: true });
    }

    if (action === "update") {
      if (auth.device.device_role !== "traveller") return reply({ error: "Only the traveller can post updates." }, 403);
      const message = typeof body.message === "string" ? body.message.trim() : "";
      if (!message || message.length > 240) return reply({ error: "Update must be 1–240 characters." }, 400);
      const { error } = await db.from("travel_updates").insert({ journey_id: auth.journey.id, message });
      if (error) throw error;
      return reply({ ok: true });
    }

    if (action === "disconnect") {
      const { error: deviceError } = await db.from("journey_devices").update({ revoked_at: new Date().toISOString() }).eq("id", auth.device.id);
      if (deviceError) throw deviceError;
      if (auth.device.device_role === "traveller") {
        const { error: journeyError } = await db.from("journeys").update({ ended_at: new Date().toISOString(), sharing_status: "ended", sharing_updated_at: new Date().toISOString() }).eq("id", auth.journey.id).is("ended_at", null);
        if (journeyError) throw journeyError;
      }
      return reply({ ok: true });
    }
    return reply({ error: "Unknown action." }, 400);
  } catch (error) {
    console.error("Ethiyo API error", error);
    return reply({ error: "A server error occurred. Please try again." }, 500);
  }
});
