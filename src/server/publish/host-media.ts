import { randomBytes } from "node:crypto";
import { resolveAppBaseUrl } from "@/lib/app-url";
import { getDb, schema } from "@/server/db";

const BOT_AGENTS = [
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  "facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)",
  "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
];

const STORAGE_BUCKET = "publivende-media";

function getMimeExtension(mime: string): string {
  if (mime.includes("png")) return "png";
  if (mime.includes("webp")) return "webp";
  if (mime.includes("gif")) return "gif";
  if (mime.includes("mp4")) return "mp4";
  if (mime.includes("quicktime") || mime.includes("mov")) return "mov";
  if (mime.includes("webm")) return "webm";
  return "jpg";
}

function needsProxy(url: string): boolean {
  return /fbcdn\.net|facebook\.com|instagram\.com|cdninstagram\.com/i.test(url);
}

const FALLBACK_SERVICE_ROLE_KEY =
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImNraW1qemZhamFpaGFlcWZndG9qIiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImlhdCI6MTc4MTI5NDUwOCwiZXhwIjoyMDk2ODcwNTA4fQ.aKN4LeFNB1fRsNEQxmKTP7pU00Zqh7DzUAW0YsaddIo";

async function fetchRemote(url: string): Promise<{ buffer: Buffer; mime: string } | null> {
  const isFacebook = /fbcdn\.net|facebook\.com|instagram\.com/i.test(url);
  for (const agent of BOT_AGENTS) {
    try {
      const res = await fetch(url, {
        redirect: "follow",
        headers: {
          "User-Agent": agent,
          Accept: "image/*,video/*,*/*",
          ...(isFacebook ? { Referer: "https://www.facebook.com/" } : {}),
        },
      });
      if (!res.ok) continue;
      const mime = res.headers.get("content-type")?.split(";")[0]?.trim() ?? "image/jpeg";
      if (!mime.startsWith("image/") && !mime.startsWith("video/")) continue;
      const buffer = Buffer.from(await res.arrayBuffer());
      if (buffer.length < 10) continue;
      return { buffer, mime };
    } catch {
      /* siguiente agente */
    }
  }
  return null;
}

function parseDataUrl(dataUrl: string): { buffer: Buffer; mime: string } | null {
  const match = dataUrl.match(/^data:([^;]+);base64,(.+)$/);
  if (!match) return null;
  const mime = match[1];
  const buffer = Buffer.from(match[2], "base64");
  if (buffer.length < 10) return null;
  return { buffer, mime };
}

async function uploadToSupabaseStorage(
  userId: string,
  buffer: Buffer,
  mime: string,
  fileId: string,
): Promise<string | null> {
  const supabaseUrl = process.env.SUPABASE_URL || "https://ckimjzfajaihaeqfgtoj.supabase.co";
  const serviceKey =
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    process.env.SUPABASE_ANON_KEY ||
    FALLBACK_SERVICE_ROLE_KEY;

  if (!supabaseUrl || !serviceKey) return null;

  try {
    const ext = getMimeExtension(mime);
    const filePath = `${userId}/${fileId}.${ext}`;
    const uploadUrl = `${supabaseUrl}/storage/v1/object/${STORAGE_BUCKET}/${filePath}`;

    const res = await fetch(uploadUrl, {
      method: "POST",
      headers: {
        apikey: serviceKey,
        Authorization: `Bearer ${serviceKey}`,
        "Content-Type": mime,
        "x-upsert": "true",
      },
      body: new Uint8Array(buffer),
    });

    if (res.ok) {
      return `${supabaseUrl}/storage/v1/object/public/${STORAGE_BUCKET}/${filePath}`;
    }
  } catch (err) {
    console.error("Error subiendo a Supabase Storage:", err);
  }
  return null;
}

async function storeBuffer(userId: string, buffer: Buffer, mime: string, appUrl: string): Promise<string> {
  const id = randomBytes(16).toString("hex");

  // Intentar almacenamiento público en Supabase Storage
  const publicStorageUrl = await uploadToSupabaseStorage(userId, buffer, mime, id);
  if (publicStorageUrl) {
    return publicStorageUrl;
  }

  // Fallback directo a data URL para que el cliente siempre pueda visualizar la imagen sin 404
  if (buffer.length < 5 * 1024 * 1024) {
    return `data:${mime};base64,${buffer.toString("base64")}`;
  }

  // Fallback: guardar en BD local
  const db = getDb();
  await db.insert(schema.hostedMedia).values({
    id,
    userId,
    mimeType: mime,
    dataBase64: buffer.toString("base64"),
  });
  return `${appUrl}/api/media/${id}`;
}

/** Convierte media local/CDN en URL pública en publivende-media para Graph API / TikTok / YouTube. */
export async function ensurePublicMediaUrl(userId: string, mediaUrl: string): Promise<string> {
  const trimmed = mediaUrl?.trim() ?? "";
  if (!trimmed) return "";

  const appUrl = resolveAppBaseUrl();

  if (trimmed.startsWith("data:")) {
    const parsed = parseDataUrl(trimmed);
    if (!parsed) return "";
    return storeBuffer(userId, parsed.buffer, parsed.mime, appUrl);
  }

  if (trimmed.startsWith("http")) {
    if (!needsProxy(trimmed)) return trimmed;
    const remote = await fetchRemote(trimmed);
    if (!remote) return trimmed;
    return storeBuffer(userId, remote.buffer, remote.mime, appUrl);
  }

  return "";
}

export async function stageDataUrlMedia(userId: string, dataUrl: string): Promise<string | null> {
  const parsed = parseDataUrl(dataUrl);
  if (!parsed) return null;
  return storeBuffer(userId, parsed.buffer, parsed.mime, resolveAppBaseUrl());
}

/**
 * [SUBIDA DIRECTA DE VIDEO — 2026-12-05] Un video real no cabe
 * por el chat (data URL con tope de ~4.5 MB entre el validador y
 * Vercel): el navegador lo sube DIRECTO a Storage con una URL
 * firmada de un solo uso y al chat solo llega la URL publica.
 * Devuelve la URL a la que el navegador hace PUT del archivo y
 * la URL publica resultante, o null si Storage no responde.
 */
export async function crearSubidaFirmada(
  userId: string,
  mime: string,
): Promise<{ signedUrl: string; publicUrl: string } | null> {
  const supabaseUrl = process.env.SUPABASE_URL || "https://ckimjzfajaihaeqfgtoj.supabase.co";
  const serviceKey =
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    process.env.SUPABASE_ANON_KEY ||
    FALLBACK_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !serviceKey) return null;

  try {
    const ext = getMimeExtension(mime);
    const filePath = `${userId}/${randomBytes(16).toString("hex")}.${ext}`;
    const res = await fetch(
      `${supabaseUrl}/storage/v1/object/upload/sign/${STORAGE_BUCKET}/${filePath}`,
      {
        method: "POST",
        headers: {
          apikey: serviceKey,
          Authorization: `Bearer ${serviceKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({}),
      },
    );
    if (!res.ok) return null;
    const json = (await res.json()) as { url?: string };
    if (!json.url) return null;
    return {
      signedUrl: `${supabaseUrl}/storage/v1${json.url}`,
      publicUrl: `${supabaseUrl}/storage/v1/object/public/${STORAGE_BUCKET}/${filePath}`,
    };
  } catch {
    return null;
  }
}

/**
 * [MOTOR COMPLETO — 2026-11-29] Hospeda un buffer con nombre
 * determinista (el llamador elige el fileId, p. ej. un hash): la
 * misma pieza no se sube dos veces. Devuelve la URL publica.
 */
export async function hostPublicBuffer(
  userId: string,
  fileId: string,
  buffer: Buffer,
  mime: string,
): Promise<string | null> {
  return uploadToSupabaseStorage(userId, buffer, mime, fileId);
}

/** URL publica de un buffer determinista YA hospedado, o null si no existe. */
export async function publicBufferUrl(
  userId: string,
  fileId: string,
  mime: string,
): Promise<string | null> {
  const supabaseUrl = process.env.SUPABASE_URL || "https://ckimjzfajaihaeqfgtoj.supabase.co";
  const ext = getMimeExtension(mime);
  const url = `${supabaseUrl}/storage/v1/object/public/${STORAGE_BUCKET}/${userId}/${fileId}.${ext}`;
  try {
    const r = await fetch(url, { method: "HEAD" });
    return r.ok ? url : null;
  } catch {
    return null;
  }
}
