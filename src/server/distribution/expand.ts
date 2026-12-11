import { eq } from "drizzle-orm";
import type { Red, PublishSurfaceResult } from "@/lib/mock/types";
import { resolveAppBaseUrl } from "@/lib/app-url";
import { getDb, schema } from "@/server/db";
import { getFreshOAuthAccount } from "@/server/auth/token-refresh";
import { publishToNetworkMulti } from "@/server/publish/networks";
import { ensurePublicMediaUrl } from "@/server/publish/host-media";
import { videoDesdeImagen } from "@/server/publish/image-video";
import { listHubChannels, getFreshHubToken, listOfficialOAuthChannels } from "@/server/red/channels";
import { esUrlDeVideo } from "@/services/import/detectPlatform";
import type { NichoKey } from "@/services/import/inferNiche";

export interface ExpandDistributionInput {
  userId: string;
  postId: string;
  redes: Red[];
  copy: string;
  copyPorRed?: Partial<Record<Red, string>>;
  mediaUrl: string;
  mediaType: "imagen" | "video" | "texto";
  /** [MODELO LINK — 2026-11-29] Link a la publicacion original que se
   * difunde (post.source_url): viaja en cada post oficial y en Facebook
   * se publica como tarjeta de link nativa. */
  linkUrl?: string;
  trackingSlug: string;
  nicho?: NichoKey;
  nichoLabel?: string;
  canalesDistribucion?: unknown[];
}

export interface ExpandDistributionResult {
  surfaces: PublishSurfaceResult[];
}

async function recordDistribution(
  userId: string,
  postId: string,
  channelType: string,
  channelName: string,
  channelId: string | undefined,
  externalId: string | undefined,
  status: string,
  error?: string,
) {
  const db = getDb();
  await db.insert(schema.postDistributions).values({
    userId,
    postId,
    channelType,
    channelId,
    channelName,
    externalId,
    status,
    error,
  });
}

export async function expandDistribution(input: ExpandDistributionInput): Promise<ExpandDistributionResult> {
  const appUrl = resolveAppBaseUrl();

  const publicMedia = input.mediaUrl
    ? await ensurePublicMediaUrl(input.userId, input.mediaUrl)
    : "";

  const surfaces: PublishSurfaceResult[] = [];
  const hubChannels = await listHubChannels().catch(() => []);

  // [MOTOR COMPLETO — 2026-11-29] TikTok y YouTube solo aceptan
  // archivo de video: si la fuente es una FOTO, el motor genera
  // el video desde esa foto UNA vez y esas redes lo reciben
  // ajustado a su formato; Facebook e Instagram reciben la foto
  // tal cual, con su texto. Si la generacion falla, esas dos
  // redes reportan su error real y las demas publican igual.
  // [REGLA DE FIDELIDAD — 2026-12-10, orden de Luis] Si el link
  // ES un video de plataforma (YouTube, TikTok, un reel), la
  // plataforma no entrega el archivo — solo su portada — y
  // Publivende NO fabrica un video en lugar del real: eso era
  // el ajuste del 2026-12-05 y queda retirado. El post se
  // respeta como lo que es: Facebook e Instagram salen con la
  // portada como tarjeta y el link original en el texto, y
  // TikTok/YouTube quedan en espera declarada del archivo real
  // (si el cliente lo adjunta en la Cabina, la fuente ya es
  // video real y llega intacto a las cuatro redes).
  const esVideoPagina =
    input.mediaType === "imagen" && !!input.linkUrl && esUrlDeVideo(input.linkUrl);
  const necesitaVideoDeImagen =
    input.mediaType === "imagen" &&
    !esVideoPagina &&
    input.redes.some((r) => r === "tiktok" || r === "youtube");
  let videoDeImagen: string | null = null;
  let errorVideoDeImagen: string | null = null;
  if (necesitaVideoDeImagen) {
    try {
      videoDeImagen = await videoDesdeImagen(input.userId, publicMedia || input.mediaUrl);
    } catch (e) {
      errorVideoDeImagen =
        e instanceof Error ? e.message : "No se pudo generar el video desde la imagen.";
    }
  }
  const mediaDeRed = (red: Red): { mediaUrl: string; mediaType: "imagen" | "video" } =>
    (red === "tiktok" || red === "youtube") && input.mediaType === "imagen" && !esVideoPagina
      ? { mediaUrl: videoDeImagen ?? "", mediaType: "video" }
      : {
          mediaUrl: publicMedia || input.mediaUrl,
          mediaType: input.mediaType === "video" ? "video" : "imagen",
        };

  // 1. Distribución en Redes Seleccionadas (Canales Oficiales PubliVende + Sincronización Personal)
  // [PUBLICACION EN PARALELO — 2026-12-01] Las redes son
  // independientes (cuentas y APIs distintas): se publican A LA VEZ
  // y el total pasa a ser la red mas lenta, no la suma de todas
  // (medido en vivo: ~2 min en fila para un link con imagen).
  // Cada red junta SUS superficies y el resultado se reensambla por
  // indice, en el mismo orden de siempre. La logica interna de cada
  // red no cambia: canal oficial del hub primero, cuenta oficial
  // OAuth si no hay hub, y cada resultado se registra al momento.
  let oficialesCache: Awaited<ReturnType<typeof listOfficialOAuthChannels>> | null = null;
  const oficialesDeLaRed = async () => {
    if (!oficialesCache) {
      oficialesCache = await listOfficialOAuthChannels().catch(() => []);
    }
    return oficialesCache;
  };

  const publicarRed = async (red: Red): Promise<PublishSurfaceResult[]> => {
    const mias: PublishSurfaceResult[] = [];
    let redPublished = false;
    const md = mediaDeRed(red);

    // [REGLA DE FIDELIDAD — 2026-12-10] Un video de plataforma no
    // se sustituye con un video fabricado de su portada: TikTok y
    // YouTube quedan en espera del archivo real, declarado en el
    // registro con su causa (no es un fallo del motor: es la
    // regla). Facebook e Instagram si salen, con la portada.
    if ((red === "tiktok" || red === "youtube") && esVideoPagina) {
      const err =
        "Es un video de plataforma: la plataforma no entrega el archivo y Publivende no fabrica un video en su lugar. Esta red queda en espera del video real (adjuntalo con el clip en la Cabina).";
      mias.push({ red, surface: "video", ok: false, error: err, channel_name: "Red PubliVende" });
      await recordDistribution(
        input.userId,
        input.postId,
        `motor:${red}:video`,
        "Red PubliVende",
        undefined,
        undefined,
        "failed",
        err,
      );
      return mias;
    }

    // [MOTOR COMPLETO] Sin video generado no hay nada que mandar
    // a TikTok/YouTube: su fallo queda registrado con la causa.
    if ((red === "tiktok" || red === "youtube") && input.mediaType === "imagen" && !videoDeImagen) {
      const err = errorVideoDeImagen ?? "No se pudo generar el video desde la imagen.";
      mias.push({ red, surface: "video", ok: false, error: err, channel_name: "Red PubliVende" });
      await recordDistribution(
        input.userId,
        input.postId,
        `motor:${red}:video`,
        "Red PubliVende",
        undefined,
        undefined,
        "failed",
        err,
      );
      return mias;
    }

    // A. Canal Oficial PubliVende (Red Principal de Difusión)
    const hub = hubChannels.find((c) => c.red === red && c.activo && c.estadoConexion === "conectada");
    if (hub) {
      const hubToken = await getFreshHubToken(hub);
      if (hubToken) {
        const copy = input.copyPorRed?.[red] ?? input.copy;
        const hubResults = await publishToNetworkMulti({
          red,
          accessToken: hubToken,
          pageId: hub.externalAccountId,
          copy,
          mediaUrl: md.mediaUrl,
          mediaType: md.mediaType,
          linkUrl: input.linkUrl,
          trackingSlug: input.trackingSlug,
          appUrl,
        });

        for (const s of hubResults) {
          // [CAIDA DECLARADA — 2026-11-30] El nombre que trae la red
          // (p. ej. «privado» de TikTok) ya no se pisa: se combina
          // con el del canal, porque pisarlo escondia declaraciones.
          const surfaceResult: PublishSurfaceResult = {
            ...s,
            channel_name: s.channel_name
              ? `${s.channel_name} · Red PubliVende (${hub.nombre})`
              : `Red PubliVende (${hub.nombre})`,
          };
          mias.push(surfaceResult);
          await recordDistribution(
            input.userId,
            input.postId,
            `hub:${red}:${s.surface}`,
            `Red PubliVende (${hub.nombre})`,
            hub.id,
            s.external_id,
            s.ok ? "published" : "failed",
            s.error,
          );
          // La degradacion declarada tambien queda en el registro:
          // la superficie intentada y rechazada, con su causa.
          if (s.aviso) {
            await recordDistribution(
              input.userId,
              input.postId,
              `hub:${red}:feed_link`,
              `Red PubliVende (${hub.nombre})`,
              hub.id,
              undefined,
              "failed",
              s.aviso,
            );
          }
          if (s.ok) redPublished = true;
        }
      }
    }

    // A2. [REGISTRO UNICO] Sin canal del hub para esta red: la cuenta
    // oficial OAuth del administrador ES la superficie oficial (la
    // misma que Conectar redes muestra conectada).
    if (!hub) {
      const oficiales = await oficialesDeLaRed();
      const off = oficiales.find((o) => o.red === red);
      if (off) {
        const acc = await getFreshOAuthAccount(off.userId, red);
        if (acc?.accessToken) {
          const copy = input.copyPorRed?.[red] ?? input.copy;
          const offResults = await publishToNetworkMulti({
            red,
            accessToken: acc.accessToken,
            pageId: acc.externalAccountId ?? undefined,
            copy,
            mediaUrl: md.mediaUrl,
            mediaType: md.mediaType,
            linkUrl: input.linkUrl,
            trackingSlug: input.trackingSlug,
            appUrl,
          });
          for (const s of offResults) {
            mias.push({
              ...s,
              channel_name: s.channel_name
                ? `${s.channel_name} · Red PubliVende (${acc.nombreCuenta})`
                : `Red PubliVende (${acc.nombreCuenta})`,
            });
            await recordDistribution(
              input.userId,
              input.postId,
              `hub:${red}:${s.surface}`,
              `Red PubliVende (${acc.nombreCuenta})`,
              undefined,
              s.external_id,
              s.ok ? "published" : "failed",
              s.error,
            );
            if (s.aviso) {
              await recordDistribution(
                input.userId,
                input.postId,
                `hub:${red}:feed_link`,
                `Red PubliVende (${acc.nombreCuenta})`,
                undefined,
                undefined,
                "failed",
                s.aviso,
              );
            }
            if (s.ok) redPublished = true;
          }
        }
      }
    }

    // [SIN SUPERFICIE PERSONAL - 2026-11-29] La difusion sale SOLO por
    // los canales oficiales (A/A2). La sincronizacion personal era un
    // resto del modelo viejo (el cliente conectaba sus cuentas) y
    // generaba fallos fantasma: intentaba publicar con el token
    // personal contra una pagina y Meta lo rechazaba por permisos,
    // ensuciando el veredicto aunque la oficial saliera bien. Orden de
    // Luis: el cliente NUNCA conecta sus cuentas.
    void redPublished;
    return mias;
  };

  const porRed = await Promise.all(input.redes.map((red) => publicarRed(red)));
  for (const lista of porRed) surfaces.push(...lista);
  // 2. canalesDistribucion es solo la ETIQUETA del plan (qué redes eligió el
  // usuario); NO es una publicación. Ninguna superficie se marca publicada
  // sin una llamada real a la red con external_id devuelto por la red.
  // (Antes este bloque fabricaba superficies ok:true con IDs inventados
  // «brain_comm_…» sin llamar a ninguna red, y el post quedaba «publicado»
  // aunque todas las redes reales hubieran fallado.)

  // 3. Si no hubo ningún canal activo
  if (surfaces.filter((s) => s.ok).length === 0) {
    for (const red of input.redes) {
      surfaces.push({
        red,
        surface: "feed",
        ok: false,
        error: `La Red Oficial PubliVende no tiene canal conectado para ${red} en este momento`,
      });
    }
  }

  const db = getDb();
  const externalIds: Partial<Record<Red, string>> = {};
  for (const s of surfaces) {
    if (s.ok && s.external_id && !externalIds[s.red]) {
      externalIds[s.red] = s.external_id;
    }
  }

  await db
    .update(schema.posts)
    .set({
      publishSurfaces: surfaces,
      externalIds,
      totalCanales: surfaces.filter((s) => s.ok).length,
    })
    .where(eq(schema.posts.id, input.postId));

  return { surfaces };
}
