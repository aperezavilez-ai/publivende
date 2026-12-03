import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { isProductionMode } from "@/server/config";
import { getDb, schema } from "@/server/db";

/**
 * [PAGINA PUBLICA COMPLETA — FASE 5 / CASA PRODUCTORA ETAPA 1, 2026-12-03]
 * La pagina /p/<slug> es la semilla del sitio web de cada cliente:
 * - getTrackingPostMeta alimenta el <head> (titulo, descripcion y OG
 *   propios por publicacion) SIN registrar clic: los rastreadores de
 *   Google y de las redes la leen sin ensuciar la metrica.
 * - resolveTrackingPost ademas resuelve el numero API de WhatsApp de
 *   PubliVende: el boton de la pagina apunta ahi, porque solo en ese
 *   numero el webhook atribuye el lead a la publicacion y al negocio.
 *   Si el numero API no esta conectado, la pagina cae al celular del
 *   dueno, declarado en el resultado (wa_destino).
 */

const slugValidator = z.object({ slug: z.string().min(1).max(64) });

function extracto(texto: string, max = 160): string {
  const limpio = texto.replace(/\s+/g, " ").trim();
  return limpio.length > max ? `${limpio.slice(0, max - 1)}…` : limpio;
}

function esImagen(url: string | null | undefined): boolean {
  return !!url && /\.(jpe?g|png|webp|gif)(\?|#|$)/i.test(url);
}

/** Numero API de WhatsApp de la plataforma (solo digitos) o null. */
async function numeroApiPublivende(): Promise<string | null> {
  try {
    const db = getDb();
    const plataformaId = process.env.WHATSAPP_DEFAULT_USER_ID || null;
    const duenos = plataformaId
      ? [plataformaId]
      : (
          await db
            .select({ id: schema.users.id })
            .from(schema.users)
            .where(eq(schema.users.isAdmin, true))
            .limit(1)
        ).map((u) => u.id);
    if (!duenos.length) return null;
    const [cuenta] = await db
      .select({ displayPhoneNumber: schema.whatsappAccounts.displayPhoneNumber })
      .from(schema.whatsappAccounts)
      .where(
        and(
          eq(schema.whatsappAccounts.userId, duenos[0]),
          eq(schema.whatsappAccounts.estadoConexion, "conectada"),
        ),
      )
      .limit(1);
    const digitos = (cuenta?.displayPhoneNumber ?? "").replace(/\D/g, "");
    return digitos.length >= 10 ? digitos : null;
  } catch {
    return null;
  }
}

/** Meta de la publicacion para el <head> de /p/<slug>. NO registra clic. */
export const getTrackingPostMeta = createServerFn({ method: "POST" })
  .inputValidator(slugValidator)
  .handler(async ({ data }) => {
    if (!isProductionMode()) return { ok: false as const };
    const db = getDb();
    const [post] = await db
      .select()
      .from(schema.posts)
      .where(eq(schema.posts.trackingSlug, data.slug))
      .limit(1);
    if (!post) return { ok: false as const };
    const [owner] = await db
      .select({ nombre: schema.users.nombre, nombreNegocio: schema.users.nombreNegocio })
      .from(schema.users)
      .where(eq(schema.users.id, post.userId))
      .limit(1);
    const negocio = owner?.nombreNegocio || owner?.nombre || "PubliVende";
    return {
      ok: true as const,
      negocio,
      titulo: `${negocio} — ${extracto(post.copy, 70)}`,
      descripcion: extracto(post.copy, 160),
      imagen: esImagen(post.mediaUrl) ? post.mediaUrl : null,
      slug: post.trackingSlug,
    };
  });

/**
 * Real v2 — Tracking público real.
 * Antes /p/<slug> buscaba el post en el localStorage DEL VISITANTE (nunca lo
 * encontraba) y no registraba ningún clic. Ahora la resolución ocurre en el
 * servidor contra la BD y cada visita queda registrada en post_clicks: sin
 * esto no existe el «medible y justificable» del reporte por post.
 */
export const resolveTrackingPost = createServerFn({ method: "POST" })
  .inputValidator(
    z.object({
      slug: z.string().min(1).max(64),
      referer: z.string().max(512).optional(),
      userAgent: z.string().max(512).optional(),
    }),
  )
  .handler(async ({ data }) => {
    if (!isProductionMode()) {
      return { ok: false as const, error: "El seguimiento público requiere modo producción" };
    }
    const db = getDb();
    const [post] = await db
      .select()
      .from(schema.posts)
      .where(eq(schema.posts.trackingSlug, data.slug))
      .limit(1);
    if (!post) return { ok: false as const, error: "Publicación no encontrada" };

    // Registro del clic (la visita a la página pública ES el clic medible).
    try {
      await db.insert(schema.postClicks).values({
        postId: post.id,
        userId: post.userId,
        referer: data.referer ?? null,
        userAgent: data.userAgent ?? null,
      });
    } catch (err) {
      // El clic no debe tumbar la página pública; queda el error en el log.
      console.error("[tracking] no se pudo registrar el clic", err);
    }

    const [owner] = await db
      .select({
        nombre: schema.users.nombre,
        nombreNegocio: schema.users.nombreNegocio,
        celular: schema.users.celular,
        codigoPais: schema.users.codigoPais,
      })
      .from(schema.users)
      .where(eq(schema.users.id, post.userId))
      .limit(1);

    const waApi = await numeroApiPublivende();

    return {
      ok: true as const,
      wa_api: waApi,
      wa_destino: waApi ? ("api" as const) : ("dueno" as const),
      post: {
        id: post.id,
        tipo: post.tipo,
        media_url: post.mediaUrl,
        copy: post.copy,
        source_url: post.sourceUrl ?? undefined,
        redes_destino: post.redesDestino ?? [],
        hashtags_virales: (post.hashtagsVirales as string[] | null) ?? undefined,
        tracking_slug: post.trackingSlug,
        nicho_label: post.nichoLabel ?? undefined,
      },
      owner: owner
        ? {
            nombre_negocio: owner.nombreNegocio || owner.nombre,
            celular: owner.celular,
            codigo_pais: owner.codigoPais,
          }
        : null,
    };
  });
