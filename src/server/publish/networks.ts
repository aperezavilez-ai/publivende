import type { Red, PublishSurfaceResult } from "@/lib/mock/types";

export interface PublishToNetworkInput {
  red: Red;
  accessToken: string;
  pageId?: string;
  copy: string;
  mediaUrl?: string;
  mediaType?: "imagen" | "video";
  trackingSlug: string;
  appUrl: string;
  /** Sustituye el link rastreable `/p/<slug>` (contenido propio de las cuentas oficiales). */
  linkUrl?: string;
  /** Usuarios de Instagram que aparecen como colaboradores (la publicación sale también en su perfil). */
  collaborators?: string[];
}

function trackingUrl(input: PublishToNetworkInput): string {
  return input.linkUrl ?? `${input.appUrl}/p/${input.trackingSlug}`;
}

/**
 * Confirmación de estado antes de declarar éxito (Real v1).
 * Ninguna red se marca publicada sin que la plataforma lo confirme:
 * TikTok debe llegar a PUBLISH_COMPLETE e Instagram a FINISHED.
 * La espera es parametrizable por entorno para no colgar el serverless
 * (presupuesto total por defecto < ~60 s por red).
 */
const POLL_INTERVAL_MS = Math.max(0, Number(process.env.PUBLISH_POLL_INTERVAL_MS ?? 5000));
const TIKTOK_POLL_ATTEMPTS = Math.max(1, Number(process.env.TIKTOK_POLL_ATTEMPTS ?? 10));
const IG_POLL_ATTEMPTS = Math.max(1, Number(process.env.IG_POLL_ATTEMPTS ?? 12));
const IG_POLL_INTERVAL_MS = Math.max(0, Number(process.env.IG_POLL_INTERVAL_MS ?? 4000));

function sleep(ms: number): Promise<void> {
  return ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve();
}

/** Espera a que un contenedor de Instagram quede FINISHED antes de media_publish. */
export async function waitForInstagramContainer(
  creationId: string,
  accessToken: string,
): Promise<{ ok: boolean; status?: string; error?: string }> {
  let lastStatus: string | undefined;
  for (let attempt = 0; attempt < IG_POLL_ATTEMPTS; attempt++) {
    if (attempt > 0) await sleep(IG_POLL_INTERVAL_MS);
    try {
      const res = await fetch(
        `https://graph.facebook.com/v21.0/${creationId}?fields=status_code&access_token=${encodeURIComponent(accessToken)}`,
      );
      const json = (await res.json()) as { status_code?: string; error?: { message?: string } };
      lastStatus = json.status_code ?? lastStatus;
      if (json.status_code === "FINISHED") return { ok: true, status: json.status_code };
      if (json.status_code === "ERROR" || json.status_code === "EXPIRED") {
        return {
          ok: false,
          status: json.status_code,
          error: json.error?.message ?? `El contenedor de Instagram quedó en estado ${json.status_code}`,
        };
      }
      // IN_PROGRESS (o sin estado): seguir esperando dentro del presupuesto.
    } catch {
      // Error transitorio de red al consultar: seguir dentro del presupuesto.
    }
  }
  return {
    ok: false,
    status: lastStatus,
    error: `Instagram no terminó de procesar el contenido (último estado: ${lastStatus ?? "desconocido"})`,
  };
}

/** Publica un contenedor de Instagram SOLO tras confirmar FINISHED. */
async function publishInstagramContainer(
  igUserId: string,
  creationId: string,
  accessToken: string,
): Promise<{ id?: string; error?: string }> {
  const ready = await waitForInstagramContainer(creationId, accessToken);
  if (!ready.ok) return { error: ready.error ?? "El contenido de Instagram no quedó listo" };

  const pubRes = await fetch(`https://graph.facebook.com/v21.0/${igUserId}/media_publish`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ creation_id: creationId, access_token: accessToken }),
  });
  const pubJson = (await pubRes.json()) as { id?: string; error?: { message?: string } };
  if (!pubJson.id) return { error: pubJson.error?.message ?? "Error publicando en Instagram" };
  return { id: pubJson.id };
}

/** Espera la confirmación final de TikTok: ok solo con PUBLISH_COMPLETE. */
export async function waitForTikTokPublish(
  publishId: string,
  accessToken: string,
): Promise<{ ok: boolean; status?: string; error?: string }> {
  let lastStatus: string | undefined;
  for (let attempt = 0; attempt < TIKTOK_POLL_ATTEMPTS; attempt++) {
    if (attempt > 0) await sleep(POLL_INTERVAL_MS);
    try {
      const res = await fetch("https://open.tiktokapis.com/v2/post/publish/status/fetch/", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ publish_id: publishId }),
      });
      const json = (await res.json()) as {
        data?: { status?: string; fail_reason?: string };
        error?: { code?: string; message?: string };
      };
      lastStatus = json.data?.status ?? lastStatus;
      if (json.data?.status === "PUBLISH_COMPLETE") return { ok: true, status: json.data.status };
      if (json.data?.status === "FAILED") {
        // [TIKTOK CODIGO — 2026-12-01] Si TikTok mata el post al
        // procesarlo, su fail_reason y su codigo quedan en el error.
        const codigo = json.error?.code ? ` [codigo TikTok: ${json.error.code}]` : "";
        return {
          ok: false,
          status: json.data.status,
          error: `${json.data.fail_reason ?? json.error?.message ?? "TikTok reportó FAILED"}${codigo}`,
        };
      }
      // PROCESSING_DOWNLOAD / PROCESSING_UPLOAD / SEND_TO_USER_INBOX: seguir esperando.
    } catch {
      // Error transitorio de red al consultar: seguir dentro del presupuesto.
    }
  }
  return {
    ok: false,
    status: lastStatus,
    error: `TikTok sigue procesando (publish_id ${publishId})`,
  };
}

/**
 * [TIKTOK BANDEJA — 2026-12-01] Espera la confirmación de la vía
 * Upload (bandeja): el éxito NO es PUBLISH_COMPLETE sino
 * SEND_TO_USER_INBOX — el video quedó como borrador en la app
 * de TikTok de la cuenta, listo para publicarse con un toque.
 */
export async function esperarBandejaTikTok(
  publishId: string,
  accessToken: string,
): Promise<{ ok: boolean; status?: string; error?: string }> {
  let lastStatus: string | undefined;
  for (let attempt = 0; attempt < TIKTOK_POLL_ATTEMPTS; attempt++) {
    if (attempt > 0) await sleep(POLL_INTERVAL_MS);
    try {
      const res = await fetch("https://open.tiktokapis.com/v2/post/publish/status/fetch/", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ publish_id: publishId }),
      });
      const json = (await res.json()) as {
        data?: { status?: string; fail_reason?: string };
        error?: { code?: string; message?: string };
      };
      lastStatus = json.data?.status ?? lastStatus;
      if (json.data?.status === "SEND_TO_USER_INBOX" || json.data?.status === "PUBLISH_COMPLETE") {
        return { ok: true, status: json.data.status };
      }
      if (json.data?.status === "FAILED") {
        const codigo = json.error?.code ? ` [codigo TikTok: ${json.error.code}]` : "";
        return {
          ok: false,
          status: json.data.status,
          error: `${json.data.fail_reason ?? json.error?.message ?? "TikTok reportó FAILED"}${codigo}`,
        };
      }
    } catch {
      // Error transitorio de red al consultar: seguir dentro del presupuesto.
    }
  }
  return {
    ok: false,
    status: lastStatus,
    error: `TikTok sigue procesando el borrador (publish_id ${publishId})`,
  };
}

async function createInstagramContainer(
  igUserId: string,
  body: Record<string, unknown>,
  collaborators?: string[],
): Promise<{ id?: string; error?: { message?: string } }> {
  const send = async (payload: Record<string, unknown>) => {
    const res = await fetch(`https://graph.facebook.com/v21.0/${igUserId}/media`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    return (await res.json()) as { id?: string; error?: { message?: string } };
  };
  if (collaborators?.length) {
    const withCollab = await send({ ...body, collaborators: collaborators.slice(0, 3) });
    if (withCollab.id) return withCollab;
  }
  return send(body);
}

async function publishFacebookFeed(input: PublishToNetworkInput): Promise<PublishSurfaceResult> {
  const pageId = input.pageId;
  if (!pageId) {
    return { red: "facebook", surface: "feed", ok: false, error: "Falta Page ID de Facebook" };
  }

  const isLocal = input.appUrl.includes("localhost") || input.appUrl.includes("127.0.0.1");
  const postUrl = isLocal ? "" : trackingUrl(input);
  const caption = postUrl && !input.copy.includes(postUrl) ? `${input.copy}\n\n${postUrl}` : input.copy;

  // [MODELO LINK — 2026-11-29] Si el post difunde un link y no hay video
  // propio, Facebook publica el LINK como tarjeta nativa (message +
  // link): se ve la portada y el titulo del original y el clic abre la
  // publicacion en su pagina, igual que compartir un link por WhatsApp.
  // Si Meta lo rechaza y hay portada, se cae a la foto con el link en el
  // texto (la rama de abajo).
  // [CAIDA DECLARADA — 2026-11-30] Esa caida ya NO es silenciosa: el
  // rechazo de Meta se guarda en errorLink y, si la foto sale, el
  // resultado lleva aviso con la causa; el veredicto lo declara y el
  // registro guarda la fila feed_link rechazada. Antes el error se
  // botaba y la foto se reportaba como exito limpio.
  let errorLink: string | null = null;
  if (input.linkUrl && input.mediaType !== "video") {
    const res = await fetch(`https://graph.facebook.com/v21.0/${pageId}/feed`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: caption, link: input.linkUrl, access_token: input.accessToken }),
    });
    const json = (await res.json()) as { id?: string; error?: { message?: string } };
    if (res.ok && json.id) {
      return { red: "facebook", surface: "feed_link", channel_name: "Feed de página", external_id: json.id, ok: true };
    }
    errorLink = json.error?.message ?? `HTTP ${res.status}`;
    if (!input.mediaUrl?.startsWith("http")) {
      return { red: "facebook", surface: "feed_link", ok: false, error: errorLink };
    }
  }

  if (input.mediaUrl?.startsWith("http") && input.mediaType === "video") {
    const res = await fetch(`https://graph.facebook.com/v21.0/${pageId}/videos`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        file_url: input.mediaUrl,
        description: caption,
        access_token: input.accessToken,
      }),
    });
    const json = (await res.json()) as { id?: string; error?: { message?: string } };
    if (!res.ok || !json.id) {
      return { red: "facebook", surface: "feed_video", ok: false, error: json.error?.message ?? `HTTP ${res.status}` };
    }
    return { red: "facebook", surface: "feed_video", channel_name: "Feed de página", external_id: json.id, ok: true };
  }

  if (input.mediaUrl?.startsWith("http") && input.mediaType !== "video") {
    const res = await fetch(`https://graph.facebook.com/v21.0/${pageId}/photos`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: input.mediaUrl, caption, access_token: input.accessToken }),
    });
    const json = (await res.json()) as { id?: string; post_id?: string; error?: { message?: string } };
    const id = json.post_id ?? json.id;
    if (!res.ok || !id) {
      const msg = json.error?.message?.includes("Invalid parameter")
        ? "Facebook requiere publicar en una Fan Page con permisos de administración, no en un perfil personal."
        : json.error?.message ?? `HTTP ${res.status}`;
      return {
        red: "facebook",
        surface: "feed",
        ok: false,
        error: errorLink ? `${msg} — y la tarjeta del link también fue rechazada: ${errorLink}` : msg,
      };
    }
    return {
      red: "facebook",
      surface: "feed",
      channel_name: "Feed de página",
      external_id: id,
      ok: true,
      ...(errorLink
        ? {
            aviso: `Facebook rechazó la tarjeta del link (${errorLink}) y salió como foto con el link en el texto.`,
          }
        : {}),
    };
  }

  // Publicación de solo texto en Feed de Facebook
  const body: Record<string, string> = { message: caption, access_token: input.accessToken };

  const res = await fetch(`https://graph.facebook.com/v21.0/${pageId}/feed`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const json = (await res.json()) as { id?: string; error?: { message?: string } };
  if (!res.ok || !json.id) {
    const msg = json.error?.message?.includes("Invalid parameter")
      ? "Facebook requiere publicar en una Fan Page con permisos de administración, no en un perfil personal."
      : json.error?.message ?? `HTTP ${res.status}`;
    return { red: "facebook", surface: "feed", ok: false, error: msg };
  }
  return { red: "facebook", surface: "feed", channel_name: "Feed de página", external_id: json.id, ok: true };
}

async function publishInstagramFeed(input: PublishToNetworkInput): Promise<PublishSurfaceResult> {
  const igUserId = input.pageId;
  if (!igUserId) return { red: "instagram", surface: "feed", ok: false, error: "Falta Instagram Business Account ID" };
  if (!input.mediaUrl?.startsWith("http")) {
    return { red: "instagram", surface: "feed", ok: false, error: "Instagram requiere URL pública de imagen" };
  }

  const createJson = await createInstagramContainer(
    igUserId,
    {
      image_url: input.mediaUrl,
      caption: `${input.copy}\n\n${trackingUrl(input)}`,
      access_token: input.accessToken,
    },
    input.collaborators,
  );
  if (!createJson.id) {
    return { red: "instagram", surface: "feed", ok: false, error: createJson.error?.message ?? "Error creando media IG" };
  }

  const published = await publishInstagramContainer(igUserId, createJson.id, input.accessToken);
  if (!published.id) {
    return { red: "instagram", surface: "feed", ok: false, error: published.error ?? "Error publicando en IG" };
  }
  return { red: "instagram", surface: "feed", channel_name: "Feed Instagram", external_id: published.id, ok: true };
}

async function publishInstagramReel(input: PublishToNetworkInput): Promise<PublishSurfaceResult> {
  const igUserId = input.pageId;
  if (!igUserId) return { red: "instagram", surface: "reel", ok: false, error: "Falta Instagram Business Account ID" };
  if (!input.mediaUrl?.startsWith("http") || input.mediaType !== "video") {
    return { red: "instagram", surface: "reel", ok: false, error: "Reels requiere video con URL pública" };
  }

  const createJson = await createInstagramContainer(
    igUserId,
    {
      media_type: "REELS",
      video_url: input.mediaUrl,
      caption: `${input.copy}\n\n${trackingUrl(input)}`,
      access_token: input.accessToken,
    },
    input.collaborators,
  );
  if (!createJson.id) {
    return { red: "instagram", surface: "reel", ok: false, error: createJson.error?.message ?? "Error creando Reel" };
  }

  const published = await publishInstagramContainer(igUserId, createJson.id, input.accessToken);
  if (!published.id) {
    return { red: "instagram", surface: "reel", ok: false, error: published.error ?? "Error publicando Reel" };
  }
  return { red: "instagram", surface: "reel", channel_name: "Reels", external_id: published.id, ok: true };
}

async function publishYouTube(input: PublishToNetworkInput): Promise<PublishSurfaceResult> {
  if (!input.mediaUrl?.startsWith("http")) {
    return { red: "youtube", surface: "video", ok: false, error: "YouTube requiere video con URL pública" };
  }

  const title = input.mediaType === "video"
    ? `${input.copy.slice(0, 80)} #Shorts`.slice(0, 100)
    : input.copy.slice(0, 100) || "PubliVende";

  const metadata = {
    snippet: {
      title,
      description: `${input.copy}\n\n${trackingUrl(input)}`,
      tags: ["PubliVende", "LATAM", "Shorts"],
      categoryId: "22",
    },
    status: { privacyStatus: "public", selfDeclaredMadeForKids: false },
  };

  const initRes = await fetch(
    "https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status",
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${input.accessToken}`,
        "Content-Type": "application/json",
        "X-Upload-Content-Type": "video/mp4",
      },
      body: JSON.stringify(metadata),
      signal: AbortSignal.timeout(60_000),
    },
  );

  if (!initRes.ok) {
    const err = await initRes.text();
    return { red: "youtube", surface: "shorts", ok: false, error: err.slice(0, 200) };
  }

  const uploadUrl = initRes.headers.get("location");
  if (!uploadUrl) return { red: "youtube", surface: "shorts", ok: false, error: "YouTube no devolvió URL de upload" };

  const mediaRes = await fetch(input.mediaUrl, { signal: AbortSignal.timeout(60_000) }).catch(() => null);
  if (!mediaRes?.ok) return { red: "youtube", surface: "shorts", ok: false, error: "No se pudo descargar el video" };
  const blob = await mediaRes.blob();

  // [SUBIDA QUE SE DECLARA — 2026-12-04] La subida iba sin tiempo
  // limite y la respuesta se leia con .json() directo: si la
  // transferencia se cortaba a la mitad, la funcion moria sin
  // devolver resultado, YouTube no dejaba fila en el registro y en
  // Studio quedaba la subida zombie con «Procesamiento
  // interrumpido» (medido en vivo el 2026-12-04). Ahora la subida
  // tiene limite, la respuesta se lee como texto y se interpreta
  // con red, y todo corte DEVUELVE su causa.
  let uploadJson: { id?: string; error?: { message?: string } } = {};
  let uploadStatus = 0;
  try {
    const uploadRes = await fetch(uploadUrl, {
      method: "PUT",
      headers: { "Content-Type": blob.type || "video/mp4" },
      body: blob,
      signal: AbortSignal.timeout(240_000),
    });
    uploadStatus = uploadRes.status;
    const uploadText = await uploadRes.text();
    try {
      uploadJson = JSON.parse(uploadText) as typeof uploadJson;
    } catch {
      /* respuesta no JSON de YouTube: se declara por el HTTP */
    }
  } catch (e) {
    return {
      red: "youtube",
      surface: "shorts",
      ok: false,
      error: `La subida a YouTube se corto: ${e instanceof Error ? e.message : "error de red"}`,
    };
  }
  if (!uploadJson.id) {
    return { red: "youtube", surface: "shorts", ok: false, error: uploadJson.error?.message ?? `YouTube no confirmo la subida (HTTP ${uploadStatus})` };
  }
  return {
    red: "youtube",
    surface: "shorts",
    channel_name: "YouTube Shorts",
    external_id: uploadJson.id,
    ok: true,
  };
}

async function publishTikTok(input: PublishToNetworkInput): Promise<PublishSurfaceResult> {
  if (!input.mediaUrl?.startsWith("http")) {
    return { red: "tiktok", surface: "fyp", ok: false, error: "TikTok requiere video con URL pública" };
  }

  // [TIKTOK DESDE CERO — 2026-12-01] Reescrito completo tras la
  // auditoría de la ruta entera. Lo que la documentación oficial
  // de TikTok dice y el código viejo no veía: la regla para apps
  // SIN AUDITAR tiene DOS mitades — el post debe ir en SELF_ONLY
  // **y la CUENTA debe ser privada al momento de publicar**. La
  // cuenta oficial @publivende es PÚBLICA, así que el init de
  // Direct Post cae con
  // «unaudited_client_can_only_post_to_private_accounts» aunque
  // el nivel sea SELF_ONLY (medido en vivo el 2026-12-01: el
  // reintento en privado cayó con el mismo código). La escalera
  // de esta función, sin callejones:
  //   1. Direct Post al mejor nivel que creator_info permita.
  //   2. Si la puerta es la auditoría, Direct Post en SELF_ONLY.
  //   3. Si la puerta sigue cerrada, la vía Upload (BANDEJA):
  //      TikTok la declara fuera de la auditoría de Direct Post;
  //      el video queda como borrador en la app de la cuenta y
  //      se publica con un toque, ya en público.
  // Cada escalón deja su error con el código de TikTok; el
  // fracaso total compone los tres. Lo público automático llega
  // solo cuando TikTok apruebe la auditoría (Fase 2).
  //
  // [TIKTOK POR BYTES — 2026-11-30] PULL_FROM_URL murió en vivo:
  // TikTok exige que el dominio del video esté verificado como
  // propio en la app, y el video vive en el dominio de Supabase,
  // que no se puede verificar. Se sube el ARCHIVO por bytes
  // (FILE_UPLOAD): ningún dominio de por medio.
  const mediaRes = await fetch(input.mediaUrl);
  if (!mediaRes.ok) {
    return {
      red: "tiktok",
      surface: "fyp",
      ok: false,
      error: `No se pudo descargar el video para TikTok (${mediaRes.status})`,
    };
  }
  const buf = Buffer.from(await mediaRes.arrayBuffer());
  const size = buf.length;
  if (size === 0) {
    return { red: "tiktok", surface: "fyp", ok: false, error: "El video para TikTok llego vacio" };
  }
  // Troceo válido para TikTok: cada trozo entre 5 y 64 MB; un
  // video menor a 5 MB va entero en un solo trozo de su tamaño.
  const MAX_CHUNK = 64 * 1024 * 1024;
  const totalChunks = Math.max(1, Math.ceil(size / MAX_CHUNK));
  const chunkSize = Math.ceil(size / totalChunks);
  const sourceInfo = {
    source: "FILE_UPLOAD",
    video_size: size,
    chunk_size: chunkSize,
    total_chunk_count: totalChunks,
  };

  // creator_info: qué niveles permite ESTA cuenta con ESTA app
  // y qué interacciones trae desactivadas (se respetan tal cual:
  // pedir encendido lo que la cuenta trae apagado es un rechazo).
  let nivelesPermitidos: string[] = [];
  let cuentaTikTok = "";
  let cuentaFlags = { duet: false, stitch: false, comment: false };
  let creatorInfoError = "";
  try {
    const ciRes = await fetch("https://open.tiktokapis.com/v2/post/publish/creator_info/query/", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${input.accessToken}`,
        "Content-Type": "application/json; charset=UTF-8",
      },
      body: "{}",
    });
    const ciJson = (await ciRes.json()) as {
      data?: {
        creator_username?: string;
        privacy_level_options?: string[];
        duet_disabled?: boolean;
        stitch_disabled?: boolean;
        comment_disabled?: boolean;
      };
      error?: { code?: string; message?: string };
    };
    cuentaTikTok = ciJson.data?.creator_username ?? "";
    nivelesPermitidos = ciJson.data?.privacy_level_options ?? [];
    cuentaFlags = {
      duet: ciJson.data?.duet_disabled === true,
      stitch: ciJson.data?.stitch_disabled === true,
      comment: ciJson.data?.comment_disabled === true,
    };
    if (ciJson.error?.code && ciJson.error.code !== "ok") {
      creatorInfoError = `${ciJson.error.code}: ${ciJson.error.message ?? ""}`.trim();
    }
  } catch {
    /* sin creator_info se cae a los niveles por defecto */
  }
  const esSandbox = (process.env.TIKTOK_CLIENT_KEY ?? "").startsWith("sb");
  const nivelElegido = nivelesPermitidos.includes("PUBLIC_TO_EVERYONE")
    ? "PUBLIC_TO_EVERYONE"
    : nivelesPermitidos.includes("SELF_ONLY")
      ? "SELF_ONLY"
      : (nivelesPermitidos[0] ?? (esSandbox ? "SELF_ONLY" : "PUBLIC_TO_EVERYONE"));

  const subirBytes = async (uploadUrl: string): Promise<string | null> => {
    for (let i = 0; i < totalChunks; i++) {
      const start = i * chunkSize;
      const end = Math.min(size, start + chunkSize) - 1;
      const upRes = await fetch(uploadUrl, {
        method: "PUT",
        headers: {
          "Content-Type": "video/mp4",
          "Content-Length": String(end - start + 1),
          "Content-Range": `bytes ${start}-${end}/${size}`,
        },
        body: buf.subarray(start, end + 1),
      });
      if (!(upRes.status === 200 || upRes.status === 201 || upRes.status === 206)) {
        return `TikTok rechazo el trozo ${i + 1} de ${totalChunks} (${upRes.status})`;
      }
    }
    return null;
  };

  type InitJson = {
    data?: { publish_id?: string; upload_url?: string };
    error?: { code?: string; message?: string };
  };
  const CODIGO_SIN_AUDITAR = "unaudited_client_can_only_post_to_private_accounts";

  // ——— Escalones 1 y 2: Direct Post ———
  const intentarDirecto = async (nivel: string): Promise<InitJson> => {
    const res = await fetch("https://open.tiktokapis.com/v2/post/publish/video/init/", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${input.accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        post_info: {
          title: input.copy.slice(0, 150),
          privacy_level: nivel,
          disable_duet: cuentaFlags.duet,
          disable_comment: cuentaFlags.comment,
          disable_stitch: cuentaFlags.stitch,
        },
        source_info: sourceInfo,
      }),
    });
    return (await res.json()) as InitJson;
  };

  const nivelesAProbar =
    nivelElegido === "SELF_ONLY" ? ["SELF_ONLY"] : [nivelElegido, "SELF_ONLY"];
  let directo: InitJson | null = null;
  let nivelUsado = "";
  let errorDirecto = "";
  for (const nivel of nivelesAProbar) {
    const intento = await intentarDirecto(nivel);
    if (intento.data?.publish_id && intento.data?.upload_url) {
      directo = intento;
      nivelUsado = nivel;
      break;
    }
    const cod = intento.error?.code ? ` [codigo TikTok: ${intento.error.code}]` : "";
    errorDirecto += `${errorDirecto ? "; " : ""}directo en ${nivel}: ${intento.error?.message ?? "sin respuesta de TikTok"}${cod}`;
    // Solo se sigue bajando la escalera cuando la puerta es la
    // auditoría; cualquier otro rechazo de Direct Post es final.
    if (intento.error?.code !== CODIGO_SIN_AUDITAR) break;
  }

  if (directo?.data?.publish_id && directo.data?.upload_url) {
    const errSubida = await subirBytes(directo.data.upload_url);
    if (errSubida) return { red: "tiktok", surface: "fyp", ok: false, error: errSubida };
    // El publish_id solo prueba que TikTok aceptó el envío, NO
    // que publicó: éxito únicamente con PUBLISH_COMPLETE.
    const confirmed = await waitForTikTokPublish(directo.data.publish_id, input.accessToken);
    if (!confirmed.ok) {
      return {
        red: "tiktok",
        surface: "fyp",
        channel_name: "For You Page",
        external_id: directo.data.publish_id,
        ok: false,
        error:
          nivelUsado !== "PUBLIC_TO_EVERYONE"
            ? `${confirmed.error ?? "TikTok no confirmó la publicación"} (el post iba en privado: app sin auditar)`
            : (confirmed.error ?? "TikTok no confirmó la publicación"),
      };
    }
    return {
      red: "tiktok",
      surface: "fyp",
      channel_name:
        nivelUsado === "PUBLIC_TO_EVERYONE"
          ? "For You Page"
          : "For You Page (privado: app de TikTok aun sin auditar)",
      external_id: directo.data.publish_id,
      ok: true,
    };
  }

  // ——— Escalón 3: la bandeja (Upload API) ———
  const flagsTxt = `dueto ${cuentaFlags.duet ? "off" : "on"}, stitch ${cuentaFlags.stitch ? "off" : "on"}, comentarios ${cuentaFlags.comment ? "off" : "on"}`;
  const ciTxt = creatorInfoError ? `; creator_info fallo: ${creatorInfoError}` : "";
  const contexto = `(cuenta del token: ${cuentaTikTok ? `@${cuentaTikTok}` : "sin identificar"}; TikTok permite a esta cuenta: ${nivelesPermitidos.join(", ") || "sin dato"}; ajustes de la cuenta: ${flagsTxt}${ciTxt})`;
  let bandeja: InitJson | null = null;
  let errorBandeja = "";
  try {
    const bRes = await fetch("https://open.tiktokapis.com/v2/post/publish/inbox/video/init/", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${input.accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ source_info: sourceInfo }),
    });
    const bJson = (await bRes.json()) as InitJson;
    if (bJson.data?.publish_id && bJson.data?.upload_url) {
      bandeja = bJson;
    } else {
      const cod = bJson.error?.code ? ` [codigo TikTok: ${bJson.error.code}]` : "";
      errorBandeja = `bandeja: ${bJson.error?.message ?? "sin respuesta de TikTok"}${cod}`;
    }
  } catch (e) {
    errorBandeja = `bandeja: sin respuesta de TikTok (${e instanceof Error ? e.message : "error de red"})`;
  }

  if (!bandeja?.data?.publish_id || !bandeja.data?.upload_url) {
    return {
      red: "tiktok",
      surface: "fyp",
      ok: false,
      error: `TikTok no acepto el video por ninguna via — ${errorDirecto}; ${errorBandeja} ${contexto}`,
    };
  }
  const errSubidaB = await subirBytes(bandeja.data.upload_url);
  if (errSubidaB) return { red: "tiktok", surface: "fyp", ok: false, error: errSubidaB };
  const enBandeja = await esperarBandejaTikTok(bandeja.data.publish_id, input.accessToken);
  if (!enBandeja.ok) {
    return {
      red: "tiktok",
      surface: "fyp",
      channel_name: "Bandeja de TikTok",
      external_id: bandeja.data.publish_id,
      ok: false,
      error: enBandeja.error ?? "TikTok no confirmó el borrador",
    };
  }
  return {
    red: "tiktok",
    surface: "fyp",
    channel_name: "Bandeja de TikTok (borrador en la app: un toque para publicarlo)",
    external_id: bandeja.data.publish_id,
    ok: true,
  };
}

/** Publica en todas las superficies disponibles para una red. */
export async function publishToNetworkMulti(input: PublishToNetworkInput): Promise<PublishSurfaceResult[]> {
  const results: PublishSurfaceResult[] = [];

  // [COMPUERTA QUE REGISTRA — 2026-12-04] Esta es la puerta unica
  // de publicacion: si un publicador se corta a media publicacion
  // (una subida que muere esperando a la red), la excepcion ya NO
  // se traga el resultado: se convierte en superficie fallida con
  // su causa, para que el registro (post_distributions) siempre
  // tenga la fila de la red — medido en vivo el 2026-12-04:
  // YouTube se corto a media subida y no dejo ni fila.
  try {
    switch (input.red) {
      case "facebook":
        results.push(await publishFacebookFeed(input));
        break;
      case "instagram":
        if (input.mediaType === "video") {
          results.push(await publishInstagramReel(input));
        } else {
          results.push(await publishInstagramFeed(input));
        }
        break;
      case "youtube":
        results.push(await publishYouTube(input));
        break;
      case "tiktok":
        results.push(await publishTikTok(input));
        break;
      default:
        results.push({ red: input.red, surface: "feed", ok: false, error: "Red no soportada" });
    }
  } catch (e) {
    const surface =
      input.red === "youtube"
        ? "shorts"
        : input.red === "tiktok"
          ? "fyp"
          : input.red === "instagram" && input.mediaType === "video"
            ? "reel"
            : "feed";
    results.push({
      red: input.red,
      surface,
      ok: false,
      error: `La red ${input.red} se corto a media publicacion: ${e instanceof Error ? e.message : "error desconocido"}`,
    });
  }

  return results;
}

/** Compat: primera superficie exitosa como externalId principal. */
export async function publishToNetwork(input: PublishToNetworkInput): Promise<{
  red: Red;
  ok: boolean;
  externalId?: string;
  error?: string;
  surfaces: PublishSurfaceResult[];
}> {
  const surfaces = await publishToNetworkMulti(input);
  const okSurface = surfaces.find((s) => s.ok);
  const first = surfaces[0];
  return {
    red: input.red,
    ok: !!okSurface,
    externalId: okSurface?.external_id,
    error: okSurface ? undefined : first?.error ?? "Error al publicar",
    surfaces,
  };
}
