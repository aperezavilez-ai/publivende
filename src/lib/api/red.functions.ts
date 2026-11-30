import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { desc, eq, inArray } from "drizzle-orm";

import { isProductionMode, isRealAIEnabled } from "@/server/config";
import { verifySessionToken } from "@/server/auth/crypto";
import { findUserById } from "@/server/auth/users";
import { getDb, schema } from "@/server/db";
import { resolveAppBaseUrl } from "@/lib/app-url";
import { generateHubPostOpenAI } from "@/server/ai/openai";
import { publishToNetworkMulti } from "@/server/publish/networks";
import {
  deleteHubChannel,
  getFreshHubToken,
  listHubChannels,
  updateHubChannel,
  upsertHubChannel,
  type DbHubChannel,
} from "@/server/red/channels";
import { decryptSecretLenient } from "@/server/crypto/vault";
import { probeNetworkHealth } from "@/server/red/health";
import {
  boostQuota,
  createBoostRequest,
  getBoostForPost,
  publishBoost,
  rejectBoost,
  reviewBoost,
  type DbBoost,
} from "@/server/red/boost";
import type { DbPost, DbUser } from "@/server/db/schema";
import { BOOST_MIN_SCORE, redAcceptsMedia } from "@/lib/red/limits";

async function requireUser(token: string) {
  const session = await verifySessionToken(token);
  if (!session) throw new Error("Sesión inválida");
  const user = await findUserById(session.userId);
  if (!user) throw new Error("Sesión inválida");
  return user;
}

async function requireAdmin(token: string) {
  const user = await requireUser(token);
  if (!user.isAdmin) throw new Error("Solo administradores");
  return user;
}

function errorMessage(err: unknown) {
  return err instanceof Error ? err.message : "Error inesperado";
}

function boostToClient(b: DbBoost) {
  return {
    id: b.id,
    post_id: b.postId,
    estado: b.estado,
    nicho: b.nicho,
    ia_score: b.iaScore,
    ia_motivo: b.iaMotivo,
    ia_fuente: b.iaFuente,
    copy_red: b.copyRed,
    canales: b.canales,
    resultados: (b.resultados ?? []).map((r: { red: string; channel_name?: string; ok: boolean; error?: string | null; external_id?: string | null }) => ({
      red: r.red,
      channel_name: r.channel_name ?? "",
      ok: r.ok,
      error: r.error ?? null,
      external_id: r.external_id ?? null,
    })),
    motivo_rechazo: b.motivoRechazo,
    created_at: b.createdAt.toISOString(),
    publicado_at: b.publicadoAt?.toISOString() ?? null,
  };
}

function channelToClient(c: DbHubChannel) {
  return {
    id: c.id,
    red: c.red,
    nombre: c.nombre,
    avatar: c.avatar,
    nichos: c.nichos,
    activo: c.activo,
    estado_conexion: c.estadoConexion,
    error: c.error,
  };
}

/* ---------- Usuario ---------- */

export const getBoostStatus = createServerFn({ method: "POST" })
  .inputValidator(z.object({ token: z.string(), postId: z.string().uuid() }))
  .handler(async ({ data }) => {
    if (!isProductionMode()) return { ok: false as const, error: "Requiere producción" };
    try {
      const user = await requireUser(data.token);
      const boost = await getBoostForPost(data.postId);
      if (boost && boost.userId !== user.id) return { ok: false as const, error: "Publicación no encontrada" };
      const quota = await boostQuota(user);
      return { ok: true as const, boost: boost ? boostToClient(boost) : null, quota };
    } catch (err) {
      return { ok: false as const, error: errorMessage(err) };
    }
  });

/** Cuota de compartidas del propio usuario (misma fuente que usa la pantalla
 *  de Red vía getBoostStatus): la usan el dashboard y Configuración para
 *  mostrar compartidas usadas vs límite del plan. */
export const getMyBoostQuota = createServerFn({ method: "POST" })
  .inputValidator(z.object({ token: z.string() }))
  .handler(async ({ data }) => {
    if (!isProductionMode()) return { ok: false as const, error: "Requiere producción" };
    try {
      const user = await requireUser(data.token);
      const quota = await boostQuota(user);
      return { ok: true as const, quota };
    } catch (err) {
      return { ok: false as const, error: errorMessage(err) };
    }
  });

export const requestBoost = createServerFn({ method: "POST" })
  .inputValidator(z.object({ token: z.string(), postId: z.string().uuid(), acepto: z.literal(true) }))
  .handler(async ({ data }) => {
    if (!isProductionMode()) return { ok: false as const, error: "Requiere producción" };
    try {
      const user = await requireUser(data.token);
      const post = (await getDb().select().from(schema.posts).where(eq(schema.posts.id, data.postId)).limit(1))[0];
      if (!post || post.userId !== user.id) return { ok: false as const, error: "Publicación no encontrada" };
      if (post.estado !== "publicado") {
        return { ok: false as const, error: "Primero comparte el contenido desde tu panel; después puedes pedir su impulso en la Red." };
      }
      if (await getBoostForPost(post.id)) {
        return { ok: false as const, error: "Esta publicación ya tiene una solicitud de impulso." };
      }
      const quota = await boostQuota(user);
      if (quota.limite !== null && quota.usados >= quota.limite) {
        // [PLANES VERDAD — 2026-11-26] El mensaje habla de «compartidas» y
        // respeta la ventana real: la gratuita es de por vida; las de planes
        // pagos son del mes.
        return {
          ok: false as const,
          error:
            (user.plan ?? "free") === "free"
              ? "Usaste tu compartida gratuita. Sube de plan para tener más compartidas."
              : `Usaste tus ${quota.limite} compartidas de este mes. Sube de plan para tener más.`,
        };
      }
      const boost = await createBoostRequest(user.id, post.id);
      return { ok: true as const, boost: boostToClient(boost) };
    } catch (err) {
      return { ok: false as const, error: errorMessage(err) };
    }
  });

/** Mapa público de la red: cuentas oficiales ACTIVAS (sin tokens) para que
 *  el usuario vea a dónde puede repostearse su contenido según su nicho. */
export const getRedDistribution = createServerFn({ method: "POST" })
  .inputValidator(z.object({ token: z.string() }))
  .handler(async ({ data }) => {
    if (!isProductionMode()) return { ok: false as const, error: "Requiere producción" };
    try {
      await requireUser(data.token);
      const channels = await listHubChannels();
      return {
        ok: true as const,
        channels: channels
          .filter((c) => c.activo)
          .map((c) => ({ red: c.red, nombre: c.nombre, nichos: c.nichos })),
      };
    } catch (err) {
      return { ok: false as const, error: errorMessage(err) };
    }
  });

/* ---------- Administrador ---------- */

export const redAdminOverview = createServerFn({ method: "POST" })
  .inputValidator(z.object({ token: z.string() }))
  .handler(async ({ data }) => {
    if (!isProductionMode()) return { ok: false as const, error: "Requiere producción" };
    try {
      await requireAdmin(data.token);
      const db = getDb();
      const channels = await listHubChannels();
      const boosts = await db
        .select()
        .from(schema.boostRequests)
        .orderBy(desc(schema.boostRequests.createdAt))
        .limit(150);

      const postIds = [...new Set(boosts.map((b: DbBoost) => b.postId))] as string[];
      const userIds = [...new Set(boosts.map((b: DbBoost) => b.userId))] as string[];
      const posts = postIds.length
        ? await db.select().from(schema.posts).where(inArray(schema.posts.id, postIds as readonly string[]))
        : [];
      const users = userIds.length
        ? (await db
            .select({
              id: schema.users.id,
              nombre: schema.users.nombre,
              nombreNegocio: schema.users.nombreNegocio,
              email: schema.users.email,
              plan: schema.users.plan,
            })
            .from(schema.users)
            .where(inArray(schema.users.id, userIds as string[]))) as { id: string; nombre: string; nombreNegocio: string; email: string; plan: string }[]
        : [];

      const queue = boosts.map((b: DbBoost) => {
        const post = posts.find((p: DbPost) => p.id === b.postId);
        const user = users.find((u: DbUser) => u.id === b.userId);
        return {
          ...boostToClient(b),
          post: post
            ? { copy: post.copy, media_url: post.mediaUrl, tipo: post.tipo, tracking_slug: post.trackingSlug }
            : null,
          usuario: user
            ? { negocio: user.nombreNegocio || user.nombre, email: user.email, plan: user.plan }
            : null,
        };
      });

      const demanda = new Map<string, { nicho: string; solicitudes: number; publicadas: number }>();
      for (const b of boosts) {
        const key = b.nicho || "sin clasificar";
        const row = demanda.get(key) ?? { nicho: key, solicitudes: 0, publicadas: 0 };
        row.solicitudes += 1;
        if (b.estado === "publicado") row.publicadas += 1;
        demanda.set(key, row);
      }

      return {
        ok: true as const,
        ia_activa: isRealAIEnabled(),
        min_score: BOOST_MIN_SCORE,
        channels: channels.map(channelToClient),
        queue,
        demanda: [...demanda.values()].sort((a, b) => b.solicitudes - a.solicitudes),
      };
    } catch (err) {
      return { ok: false as const, error: errorMessage(err) };
    }
  });

export const redUpdateChannel = createServerFn({ method: "POST" })
  .inputValidator(
    z.object({
      token: z.string(),
      id: z.string().uuid(),
      nichos: z.array(z.string().max(60)).max(20).optional(),
      activo: z.boolean().optional(),
    }),
  )
  .handler(async ({ data }) => {
    if (!isProductionMode()) return { ok: false as const, error: "Requiere producción" };
    try {
      await requireAdmin(data.token);
      await updateHubChannel(data.id, { nichos: data.nichos, activo: data.activo });
      return { ok: true as const };
    } catch (err) {
      return { ok: false as const, error: errorMessage(err) };
    }
  });

export const redDeleteChannel = createServerFn({ method: "POST" })
  .inputValidator(z.object({ token: z.string(), id: z.string().uuid() }))
  .handler(async ({ data }) => {
    if (!isProductionMode()) return { ok: false as const, error: "Requiere producción" };
    try {
      await requireAdmin(data.token);
      await deleteHubChannel(data.id);
      return { ok: true as const };
    } catch (err) {
      return { ok: false as const, error: errorMessage(err) };
    }
  });

export const redSyncAdminAccountsToHub = createServerFn({ method: "POST" })
  .inputValidator(z.object({ token: z.string() }))
  .handler(async ({ data }) => {
    if (!isProductionMode()) return { ok: false as const, error: "Requiere producción" };
    try {
      const admin = await requireAdmin(data.token);
      const db = getDb();
      const accounts = await db
        .select()
        .from(schema.oauthAccounts)
        .where(eq(schema.oauthAccounts.userId, admin.id));

      if (accounts.length === 0) {
        return { ok: false as const, error: "No se encontraron cuentas vinculadas en tu perfil de administrador para sincronizar." };
      }

      const synced: string[] = [];
      for (const acc of accounts) {
        if (!acc.accessToken || acc.estadoConexion !== "conectada") continue;
        const decryptedToken = decryptSecretLenient(acc.accessToken);
        if (!decryptedToken) continue;

        if (acc.oauthProvider === "meta") {
          // 1. Probar primero directamente sobre la página (/me) con el Page Access Token
          try {
            const pageId = acc.externalAccountId || "me";
            const meRes = await fetch(
              `https://graph.facebook.com/v21.0/${pageId}?fields=id,name,picture,instagram_business_account{id,username}&access_token=${decryptedToken}`,
            );
            const meJson = (await meRes.json()) as {
              id?: string;
              name?: string;
              picture?: { data?: { url?: string } };
              instagram_business_account?: { id: string; username: string };
            };
            if (meJson.id && meJson.name) {
              await upsertHubChannel({
                red: "facebook",
                externalAccountId: meJson.id,
                nombre: meJson.name,
                avatar: meJson.picture?.data?.url,
                accessToken: decryptedToken,
                oauthProvider: "meta",
              });
              synced.push(`Facebook: ${meJson.name}`);

              const ig = meJson.instagram_business_account;
              if (ig?.username) {
                await upsertHubChannel({
                  red: "instagram",
                  externalAccountId: ig.id,
                  nombre: `@${ig.username}`,
                  avatar: meJson.picture?.data?.url,
                  accessToken: decryptedToken,
                  oauthProvider: "meta",
                });
                synced.push(`Instagram: @${ig.username}`);
              }
            }
          } catch {
            // fallback
          }

          // 2. Probar /me/accounts por si el token fuera User Access Token
          try {
            const pagesRes = await fetch(
              `https://graph.facebook.com/v21.0/me/accounts?fields=id,name,access_token,picture,instagram_business_account{id,username}&access_token=${decryptedToken}`,
            );
            const pagesJson = (await pagesRes.json()) as {
              data?: Array<{
                id: string;
                name: string;
                access_token: string;
                picture?: { data?: { url?: string } };
                instagram_business_account?: { id: string; username: string };
              }>;
            };
            const pages = pagesJson.data ?? [];
            for (const p of pages) {
              await upsertHubChannel({
                red: "facebook",
                externalAccountId: p.id,
                nombre: p.name,
                avatar: p.picture?.data?.url,
                accessToken: p.access_token,
                oauthProvider: "meta",
              });
              synced.push(`Facebook: ${p.name}`);

              const ig = p.instagram_business_account;
              if (ig?.username) {
                await upsertHubChannel({
                  red: "instagram",
                  externalAccountId: ig.id,
                  nombre: `@${ig.username}`,
                  avatar: p.picture?.data?.url,
                  accessToken: p.access_token,
                  oauthProvider: "meta",
                });
                synced.push(`Instagram: @${ig.username}`);
              }
            }
          } catch {
            // fallback if me/accounts is not accessible with current token
          }
        }

        // [CANAL OFICIAL UNICO — 2026-11-29] Para Meta este paso NO
        // corre: reescribia la fila de la pagina con el token de la
        // CUENTA, y Meta rechazaba publicar como pagina
        // («impersonating a user's page»). Las paginas de Meta ya
        // quedaron escritas arriba con SU token de pagina (pasos 1
        // y 2). Google y TikTok si usan este paso generico.
        if (acc.externalAccountId && acc.oauthProvider !== "meta") {
          await upsertHubChannel({
            red: acc.red,
            externalAccountId: acc.externalAccountId,
            nombre: acc.nombreCuenta,
            avatar: acc.avatar ?? undefined,
            accessToken: decryptedToken,
            refreshToken: acc.refreshToken ? decryptSecretLenient(acc.refreshToken) ?? undefined : undefined,
            tokenExpiresAt: acc.tokenExpiresAt ?? undefined,
            oauthProvider: acc.oauthProvider as "meta" | "google" | "tiktok",
          });
          synced.push(`${acc.red}: ${acc.nombreCuenta}`);
        }
      }

      return { ok: true as const, synced: [...new Set(synced)] };
    } catch (err) {
      return { ok: false as const, error: errorMessage(err) };
    }
  });

export const redReviewBoost = createServerFn({ method: "POST" })
  .inputValidator(z.object({ token: z.string(), id: z.string().uuid() }))
  .handler(async ({ data }) => {
    if (!isProductionMode()) return { ok: false as const, error: "Requiere producción" };
    try {
      await requireAdmin(data.token);
      return { ok: true as const, boost: boostToClient(await reviewBoost(data.id)) };
    } catch (err) {
      return { ok: false as const, error: errorMessage(err) };
    }
  });

export const redApproveBoost = createServerFn({ method: "POST" })
  .inputValidator(
    z.object({
      token: z.string(),
      id: z.string().uuid(),
      copy: z.string().min(1).max(2200).optional(),
      canales: z.array(z.string().uuid()).optional(),
    }),
  )
  .handler(async ({ data }) => {
    if (!isProductionMode()) return { ok: false as const, error: "Requiere producción" };
    try {
      await requireAdmin(data.token);
      const boost = await publishBoost(data.id, { copy: data.copy, canales: data.canales });
      return { ok: true as const, boost: boostToClient(boost) };
    } catch (err) {
      return { ok: false as const, error: errorMessage(err) };
    }
  });

export const redRejectBoost = createServerFn({ method: "POST" })
  .inputValidator(z.object({ token: z.string(), id: z.string().uuid(), motivo: z.string().min(3).max(400) }))
  .handler(async ({ data }) => {
    if (!isProductionMode()) return { ok: false as const, error: "Requiere producción" };
    try {
      await requireAdmin(data.token);
      await rejectBoost(data.id, data.motivo);
      return { ok: true as const };
    } catch (err) {
      return { ok: false as const, error: errorMessage(err) };
    }
  });

export const redGenerateHubPost = createServerFn({ method: "POST" })
  .inputValidator(z.object({ token: z.string(), channelId: z.string().uuid(), tema: z.string().max(300).optional() }))
  .handler(async ({ data }) => {
    if (!isProductionMode()) return { ok: false as const, error: "Requiere producción" };
    try {
      await requireAdmin(data.token);
      if (!isRealAIEnabled()) return { ok: false as const, error: "El motor de IA no está disponible en este momento." };
      const channel = (await listHubChannels()).find((c) => c.id === data.channelId);
      if (!channel) return { ok: false as const, error: "Cuenta no encontrada" };
      const copy = await generateHubPostOpenAI({
        cuenta: channel.nombre,
        red: channel.red,
        nichos: channel.nichos,
        tema: data.tema,
      });
      return { ok: true as const, copy };
    } catch (err) {
      return { ok: false as const, error: errorMessage(err) };
    }
  });

export const redPublishHubPost = createServerFn({ method: "POST" })
  .inputValidator(
    z.object({
      token: z.string(),
      channelId: z.string().uuid(),
      copy: z.string().min(1).max(2200),
      mediaUrl: z.string().url().optional(),
      mediaType: z.enum(["imagen", "video"]).default("imagen"),
    }),
  )
  .handler(async ({ data }) => {
    if (!isProductionMode()) return { ok: false as const, error: "Requiere producción" };
    try {
      await requireAdmin(data.token);
      const channel = (await listHubChannels()).find((c) => c.id === data.channelId);
      if (!channel) return { ok: false as const, error: "Cuenta no encontrada" };
      const media = data.mediaUrl ? data.mediaType : "texto";
      if (!redAcceptsMedia(channel.red, media)) {
        return { ok: false as const, error: channel.red === "instagram" ? "Instagram necesita imagen o video" : "Esta red necesita video" };
      }
      const token = await getFreshHubToken(channel);
      if (!token) return { ok: false as const, error: "La cuenta perdió el acceso; reconéctala" };
      const appUrl = resolveAppBaseUrl();
      const surfaces = await publishToNetworkMulti({
        red: channel.red,
        accessToken: token,
        pageId: channel.externalAccountId,
        copy: data.copy,
        mediaUrl: data.mediaUrl,
        mediaType: data.mediaType,
        trackingSlug: "",
        appUrl,
        linkUrl: appUrl,
      });
      const ok = surfaces.find((s) => s.ok);
      return ok
        ? { ok: true as const, external_id: ok.external_id ?? null }
        : { ok: false as const, error: surfaces[0]?.error ?? "No se pudo publicar" };
    } catch (err) {
      return { ok: false as const, error: errorMessage(err) };
    }
  });

/**
 * [SALUD DE LA RED — 2026-11-30] Sonda real de los tokens de las
 * cuentas oficiales (la misma prioridad que usa el publicador),
 * visible solo al administrador en Red PubliVende.
 */
export const redChannelHealthFn = createServerFn({ method: "POST" })
  .inputValidator(z.object({ token: z.string() }))
  .handler(async ({ data }) => {
    try {
      await requireAdmin(data.token);
      const salud = await probeNetworkHealth();
      return { ok: true as const, checkedAt: salud.checkedAt, canales: salud.canales };
    } catch (err) {
      return { ok: false as const, error: errorMessage(err) };
    }
  });
