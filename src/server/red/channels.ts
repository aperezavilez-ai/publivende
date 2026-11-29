import { and, eq, inArray, ne } from "drizzle-orm";
import { encryptSecret, decryptSecretLenient } from "@/server/crypto/vault";

import { getDb, schema } from "@/server/db";
import type { hubChannels } from "@/server/db/schema";
import { refreshGoogle, refreshTikTok, RefreshRejected } from "@/server/auth/token-refresh";
import { normalizeNicho } from "@/lib/red/limits";
import { NICHO_CATALOG, toCanonicalNicho } from "@/services/import/inferNiche";
import type { Red } from "@/lib/mock/types";

export type DbHubChannel = typeof hubChannels.$inferSelect;

export interface HubChannelInput {
  red: Red;
  externalAccountId: string;
  nombre: string;
  avatar?: string;
  accessToken: string;
  refreshToken?: string;
  tokenExpiresAt?: Date;
  oauthProvider: "meta" | "google" | "tiktok";
}

/** Alta o reconexión de una cuenta oficial; conserva nichos y estado activo si ya existía. */
export async function upsertHubChannel(input: HubChannelInput): Promise<DbHubChannel> {
  const db = getDb();
  const existing = await db
    .select()
    .from(schema.hubChannels)
    .where(and(eq(schema.hubChannels.red, input.red), eq(schema.hubChannels.externalAccountId, input.externalAccountId)))
    .limit(1);

  const values = {
    nombre: input.nombre,
    avatar: input.avatar ?? null,
    accessToken: encryptSecret(input.accessToken),
    refreshToken: input.refreshToken ? encryptSecret(input.refreshToken) : (existing[0]?.refreshToken ?? null),
    tokenExpiresAt: input.tokenExpiresAt ?? null,
    oauthProvider: input.oauthProvider,
    estadoConexion: "conectada",
    activo: existing[0]?.activo ?? true,
    error: null,
    updatedAt: new Date(),
  };

  if (existing[0]) {
    const rows = await db
      .update(schema.hubChannels)
      .set(values)
      .where(eq(schema.hubChannels.id, existing[0].id))
      .returning();
    return rows[0]!;
  }

  // [CANAL OFICIAL UNICO — 2026-11-29] Un canal NUEVO nace inactivo:
  // conectar o sincronizar trae TODAS las paginas que el admin
  // administra y ninguna debe quedar publicando por accidente (asi
  // «EditCore AI» quedo como primer canal activo de Facebook y Meta
  // rechazaba cada publicacion). El canal oficial se activa a mano
  // en Red PubliVende, y activar uno apaga los demas de su red.
  const rows = await db
    .insert(schema.hubChannels)
    .values({ ...values, red: input.red, externalAccountId: input.externalAccountId, activo: false })
    .returning();
  return rows[0]!;
}

export async function listHubChannels(): Promise<DbHubChannel[]> {
  const rows = await getDb().select().from(schema.hubChannels).orderBy(schema.hubChannels.createdAt);
  return rows.map((r) => ({
    ...r,
    accessToken: r.accessToken ? decryptSecretLenient(r.accessToken) : r.accessToken,
    refreshToken: r.refreshToken ? decryptSecretLenient(r.refreshToken) : r.refreshToken,
  }));
}

/**
 * [REGISTRO UNICO — 2026-11-29] Las cuentas oficiales conectadas por
 * OAuth viven en oauthAccounts (del administrador que las conecto),
 * mientras el hub guarda las suyas en hubChannels: dos registros que
 * se desincronizaban (TikTok/YouTube conectados y la Cabina diciendo
 * «sin conectar» hasta correr una sincronizacion manual). Esto expone
 * las cuentas oficiales OAuth para que Cabina y publicador lean LA
 * MISMA verdad que Conectar redes, sin clics intermedios.
 */
export interface OfficialOAuthChannel {
  red: Red;
  nombre: string;
  userId: string;
}

export async function listOfficialOAuthChannels(): Promise<OfficialOAuthChannel[]> {
  const db = getDb();
  const admins = await db
    .select({ id: schema.users.id })
    .from(schema.users)
    .where(eq(schema.users.isAdmin, true));
  if (!admins.length) return [];
  const rows = await db
    .select()
    .from(schema.oauthAccounts)
    .where(
      and(
        inArray(
          schema.oauthAccounts.userId,
          admins.map((a) => a.id),
        ),
        eq(schema.oauthAccounts.estadoConexion, "conectada"),
      ),
    );
  const seen = new Set<string>();
  const out: OfficialOAuthChannel[] = [];
  for (const r of rows) {
    if (seen.has(r.red) || !r.accessToken) continue;
    seen.add(r.red);
    out.push({ red: r.red, nombre: r.nombreCuenta, userId: r.userId });
  }
  return out;
}

export async function updateHubChannel(id: string, patch: { nichos?: string[]; activo?: boolean }) {
  const nichos = patch.nichos
    ? [...new Set(patch.nichos.map(normalizeNicho).filter(Boolean))]
    : undefined;
  const db = getDb();
  // [CANAL OFICIAL UNICO — 2026-11-29] Activar un canal apaga los
  // demas de su red: una red tiene UN solo canal oficial activo, y
  // el publicador toma ese, sin ambiguedad.
  if (patch.activo === true) {
    const [row] = await db
      .select({ red: schema.hubChannels.red })
      .from(schema.hubChannels)
      .where(eq(schema.hubChannels.id, id))
      .limit(1);
    if (row) {
      await db
        .update(schema.hubChannels)
        .set({ activo: false, updatedAt: new Date() })
        .where(and(eq(schema.hubChannels.red, row.red), ne(schema.hubChannels.id, id)));
    }
  }
  await db
    .update(schema.hubChannels)
    .set({ ...(nichos ? { nichos } : {}), ...(patch.activo === undefined ? {} : { activo: patch.activo }), updatedAt: new Date() })
    .where(eq(schema.hubChannels.id, id));
}

export async function deleteHubChannel(id: string) {
  await getDb().delete(schema.hubChannels).where(eq(schema.hubChannels.id, id));
}

const REFRESH_MARGIN_MS = 5 * 60 * 1000;

/** Token vigente de la cuenta oficial; renueva Google/TikTok si está por vencer. */
export async function getFreshHubToken(channel: DbHubChannel): Promise<string | null> {
  if (channel.estadoConexion !== "conectada") return null;
  const accessToken = channel.accessToken ? decryptSecretLenient(channel.accessToken) : channel.accessToken;
  const refreshToken = channel.refreshToken ? decryptSecretLenient(channel.refreshToken) : channel.refreshToken;
  if (!channel.tokenExpiresAt || channel.tokenExpiresAt.getTime() - Date.now() > REFRESH_MARGIN_MS) {
    return accessToken;
  }
  if (!refreshToken || channel.oauthProvider === "meta") {
    await markHubExpired(channel.id, "El acceso expiró. Vuelve a conectar la cuenta.");
    return null;
  }
  try {
    const fresh =
      channel.oauthProvider === "google"
        ? await refreshGoogle(refreshToken)
        : await refreshTikTok(refreshToken);
    await getDb()
      .update(schema.hubChannels)
      .set({
        accessToken: encryptSecret(fresh.accessToken),
        refreshToken: encryptSecret(fresh.refreshToken ?? refreshToken),
        tokenExpiresAt: fresh.expiresAt ?? null,
        updatedAt: new Date(),
      })
      .where(eq(schema.hubChannels.id, channel.id));
    return fresh.accessToken;
  } catch (err) {
    if (err instanceof RefreshRejected) await markHubExpired(channel.id, err.message);
    return null;
  }
}

async function markHubExpired(id: string, reason: string) {
  await getDb()
    .update(schema.hubChannels)
    .set({ estadoConexion: "expirada", error: reason, updatedAt: new Date() })
    .where(eq(schema.hubChannels.id, id));
}

/**
 * [UNIFICACIÓN DE NICHOS — 2026-11-26] Cuentas activas que aceptan el nicho
 * del post, ya en taxonomía canónica (ids de market_niches). Una cuenta casa
 * si alguno de sus nichos (texto libre, separados por coma):
 *  - canoniza al mismo id («comida» o «restaurantes» → gastronomia;
 *    «llantas» → automotriz; también acepta claves viejas e ids nuevos), o
 *  - contiene/es una keyword o palabra del nombre de ese nicho en el catálogo.
 * Las cuentas SIN nichos aceptan todo y van después de las específicas,
 * como siempre. Primero las específicas, luego las generales.
 */
export function channelsForNicho(channels: DbHubChannel[], nicho: string): DbHubChannel[] {
  const target = toCanonicalNicho(nicho);
  const entry = NICHO_CATALOG.find((n) => n.id === target);
  const terms = new Set<string>();
  if (entry) {
    for (const kw of entry.keywords) terms.add(normalizeNicho(kw));
    for (const w of normalizeNicho(entry.nombre).split(" ")) if (w.length > 2) terms.add(w);
    terms.add(normalizeNicho(entry.id.replace(/_/g, " ")));
  }
  const entriesOf = (c: DbHubChannel) =>
    c.nichos.flatMap((n) => n.split(",")).map((s) => s.trim()).filter(Boolean);
  const matches = (c: DbHubChannel) =>
    entriesOf(c).some((raw) => {
      if (toCanonicalNicho(raw) === target) return true;
      const e = normalizeNicho(raw);
      if (!e) return false;
      for (const t of terms) {
        if (t.length > 2 && (e === t || e.includes(t) || t.includes(e))) return true;
      }
      return false;
    });
  const active = channels.filter((c) => c.activo && c.estadoConexion === "conectada");
  const specific = active.filter(matches);
  const general = active.filter((c) => entriesOf(c).length === 0);
  return [...specific, ...general.filter((g) => !specific.includes(g))];
}
