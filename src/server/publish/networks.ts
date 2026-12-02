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
    },
  );

  if (!initRes.ok) {
    const err = await initRes.text();
    return { red: "youtube", surface: "shorts", ok: false, error: err.slice(0, 200) };
  }

  const uploadUrl = initRes.headers.get("location");
  if (!uploadUrl) return { red: "youtube", surface: "shorts", ok: false, error: "YouTube no devolvió URL de upload" };

  const mediaRes = await fetch(input.mediaUrl);
  if (!mediaRes.ok) return { red: "youtube", surface: "shorts", ok: false, error: "No se pudo descargar el video" };
  const blob = await mediaRes.blob();

  const uploadRes = await fetch(uploadUrl, {
    method: "PUT",
    headers: { "Content-Type": blob.type || "video/mp4" },
    body: blob,
  });
  const uploadJson = (await uploadRes.json()) as { id?: string; error?: { message?: string } };
  if (!uploadJson.id) {
    return { red: "youtube", surface: "shorts", ok: false, error: uploadJson.error?.message ?? "Error subiendo a YouTube" };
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

  // [TIKTOK POR BYTES — 2026-11-30] PULL_FROM_URL murio en vivo:
  // TikTok exige que el dominio del video este verificado como
  // propio en la app, y el video vive en el dominio de Supabase,
  // que no se puede verificar («Please review our URL ownership
  // verification rules», medido el 2026-11-30). Se sube el
  // ARCHIVO por bytes (FILE_UPLOAD): ningun dominio de por medio.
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
  // Troceo valido para TikTok: cada trozo entre 5 y 64 MB; un
  // video de hasta 64 MB puede ir en un solo trozo de su tamano.
  const MAX_CHUNK = 64 * 1024 * 1024;
  const totalChunks = Math.max(1, Math.ceil(size / MAX_CHUNK));
  const chunkSize = Math.ceil(size / totalChunks);

  // [TIKTOK NIVELES — 2026-11-30] Nada de adivinar el nivel por la
  // llave: se le pregunta a TikTok que niveles permite ESTA cuenta
  // con ESTA app (creator_info) y se usa el mayor permitido. A una
  // app sin revision solo le ofrece SELF_ONLY; con Produccion
  // aprobada ofrece PUBLIC_TO_EVERYONE y se vuelve solo a publico.
  // Los niveles ofrecidos quedan escritos en el resultado: si la
  // publicacion falla, el error dice que permitia TikTok.
  let nivelesPermitidos: string[] = [];
  // [TIKTOK CODIGO — 2026-12-01] creator_info tambien dice que
  // interacciones tiene DESACTIVADAS la cuenta (dueto, stitch,
  // comentarios): si la cuenta las trae apagadas y el post pide
  // encenderlas, TikTok rechaza el init. Se leen y se respetan.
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
        privacy_level_options?: string[];
        duet_disabled?: boolean;
        stitch_disabled?: boolean;
        comment_disabled?: boolean;
      };
      error?: { code?: string; message?: string };
    };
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
    /* sin creator_info se cae al criterio por la llave */
  }
  const esSandbox = (process.env.TIKTOK_CLIENT_KEY ?? "").startsWith("sb");
  const nivelElegido = nivelesPermitidos.includes("PUBLIC_TO_EVERYONE")
    ? "PUBLIC_TO_EVERYONE"
    : nivelesPermitidos.includes("SELF_ONLY")
      ? "SELF_ONLY"
      : (nivelesPermitidos[0] ?? (esSandbox ? "SELF_ONLY" : "PUBLIC_TO_EVERYONE"));
  // [TIKTOK NO AUDITADA — 2026-12-01] El codigo que por fin
  // devolvio TikTok en vivo lo dice todo:
  // «unaudited_client_can_only_post_to_private_accounts» — la app
  // aun no pasa la revision de TikTok y solo puede publicar en
  // PRIVADO. Se intenta primero el nivel elegido; si TikTok
  // responde con ese codigo, se reintenta UNA vez en SELF_ONLY y
  // el post SI sale (privado y declarado). Lo publico llega solo
  // cuando TikTok apruebe la revision de Produccion (Fase 2).
  const intentarInit = async (nivel: string) => {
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
          // Lo que la cuenta trae desactivado se publica desactivado:
          // pedirlo encendido contra su ajuste es un rechazo de TikTok.
          disable_duet: cuentaFlags.duet,
          disable_comment: cuentaFlags.comment,
          disable_stitch: cuentaFlags.stitch,
        },
        source_info: {
          source: "FILE_UPLOAD",
          video_size: size,
          chunk_size: chunkSize,
          total_chunk_count: totalChunks,
        },
      }),
    });
    return (await res.json()) as {
      data?: { publish_id?: string; upload_url?: string };
      error?: { code?: string; message?: string };
    };
  };
  let nivelFinal = nivelElegido;
  let initJson = await intentarInit(nivelElegido);
  let reintentoPrivado = false;
  // [TIKTOK NO AUDITADA — 2026-12-01] El resultado del reintento
  // tambien queda escrito en el error: en la primera corrida el
  // reintento cayo y su error se descarto, dejando el veredicto
  // sin forma de saber si el reintento corrio. Nunca mas.
  let reintentoError = "";
  if (
    !initJson.data?.publish_id &&
    initJson.error?.code === "unaudited_client_can_only_post_to_private_accounts" &&
    nivelElegido !== "SELF_ONLY"
  ) {
    const segundo = await intentarInit("SELF_ONLY");
    if (segundo.data?.publish_id) {
      initJson = segundo;
      nivelFinal = "SELF_ONLY";
      reintentoPrivado = true;
    } else {
      const cod2 = segundo.error?.code ? ` [codigo TikTok: ${segundo.error.code}]` : "";
      reintentoError = `; reintento en SELF_ONLY tambien rechazado: ${segundo.error?.message ?? "sin respuesta de TikTok"}${cod2}`;
    }
  }
  const salePrivado = nivelFinal !== "PUBLIC_TO_EVERYONE";
  if (!initJson.data?.publish_id || !initJson.data?.upload_url) {
    // [TIKTOK CODIGO — 2026-12-01] El mensaje generico de TikTok
    // («Please review our integration guidelines») no dice nada;
    // su CODIGO de error si (scope, nivel, cuenta, formato). Antes
    // el codigo se tiraba y cuatro correcciones se hicieron a
    // ciegas: desde hoy el error guardado lo lleva siempre.
    const codigo = initJson.error?.code ? ` [codigo TikTok: ${initJson.error.code}]` : "";
    const flagsTxt = `dueto ${cuentaFlags.duet ? "off" : "on"}, stitch ${cuentaFlags.stitch ? "off" : "on"}, comentarios ${cuentaFlags.comment ? "off" : "on"}`;
    const ciTxt = creatorInfoError ? `; creator_info fallo: ${creatorInfoError}` : "";
    return {
      red: "tiktok",
      surface: "fyp",
      ok: false,
      error: `${initJson.error?.message ?? "TikTok init falló"}${codigo} (TikTok permite a esta cuenta: ${nivelesPermitidos.join(", ") || "sin dato"}; se eligió: ${nivelFinal}; ajustes de la cuenta: ${flagsTxt}${ciTxt}${reintentoError})`,
    };
  }
  for (let i = 0; i < totalChunks; i++) {
    const start = i * chunkSize;
    const end = Math.min(size, start + chunkSize) - 1;
    const upRes = await fetch(initJson.data.upload_url, {
      method: "PUT",
      headers: {
        "Content-Type": "video/mp4",
        "Content-Length": String(end - start + 1),
        "Content-Range": `bytes ${start}-${end}/${size}`,
      },
      body: buf.subarray(start, end + 1),
    });
    if (!(upRes.status === 200 || upRes.status === 201 || upRes.status === 206)) {
      return {
        red: "tiktok",
        surface: "fyp",
        ok: false,
        error: `TikTok rechazo el trozo ${i + 1} de ${totalChunks} (${upRes.status})`,
      };
    }
  }
  // Real v1: el publish_id solo prueba que TikTok aceptó el envío, NO que
  // publicó. Éxito únicamente con la confirmación PUBLISH_COMPLETE.
  const confirmed = await waitForTikTokPublish(initJson.data.publish_id, input.accessToken);
  if (!confirmed.ok) {
    return {
      red: "tiktok",
      surface: "fyp",
      channel_name: "For You Page",
      external_id: initJson.data.publish_id,
      ok: false,
      error: reintentoPrivado
        ? `${confirmed.error ?? "TikTok no confirmó la publicación"} (el post iba en privado: app sin auditar)`
        : (confirmed.error ?? "TikTok no confirmó la publicación"),
    };
  }
  return {
    red: "tiktok",
    surface: "fyp",
    channel_name: reintentoPrivado
      ? "For You Page (privado: app de TikTok aun sin auditar)"
      : salePrivado
        ? "For You Page (privado: TikTok solo permite privado a esta app/cuenta)"
        : "For You Page",
    external_id: initJson.data.publish_id,
    ok: true,
  };
}

/** Publica en todas las superficies disponibles para una red. */
export async function publishToNetworkMulti(input: PublishToNetworkInput): Promise<PublishSurfaceResult[]> {
  const results: PublishSurfaceResult[] = [];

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
