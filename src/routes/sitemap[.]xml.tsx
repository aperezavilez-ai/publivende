import { createFileRoute } from "@tanstack/react-router";
import { desc, eq } from "drizzle-orm";
import { isProductionMode } from "@/server/config";
import { getDb, schema } from "@/server/db";

/**
 * [SITEMAP DINAMICO — FASE 5 / CASA PRODUCTORA ETAPA 1, 2026-12-03]
 * Reemplaza al sitemap.xml estatico (que traia solo 3 URLs): lista las
 * paginas fijas y TODAS las paginas publicas /p/<slug> de posts ya
 * publicados, para que Google las descubra y las posicione. Ante
 * cualquier fallo devuelve al menos las paginas fijas.
 */

const FIJAS: Array<{ loc: string; changefreq: string; priority: string }> = [
  { loc: "https://publivende.mx/", changefreq: "weekly", priority: "1.0" },
  { loc: "https://publivende.mx/terminos", changefreq: "monthly", priority: "0.3" },
  { loc: "https://publivende.mx/privacidad", changefreq: "monthly", priority: "0.3" },
];

function urlXml(loc: string, changefreq: string, priority: string, lastmod?: string): string {
  return (
    `  <url>\n    <loc>${loc}</loc>\n` +
    (lastmod ? `    <lastmod>${lastmod}</lastmod>\n` : "") +
    `    <changefreq>${changefreq}</changefreq>\n    <priority>${priority}</priority>\n  </url>`
  );
}

export const Route = createFileRoute("/sitemap.xml")({
  component: () => (
    <div className="p-8 text-center text-muted-foreground">Sitemap de PubliVende</div>
  ),
  server: {
    handlers: {
      GET: async () => {
        const urls = FIJAS.map((f) => urlXml(f.loc, f.changefreq, f.priority));
        if (isProductionMode()) {
          try {
            const db = getDb();
            const posts = await db
              .select({
                slug: schema.posts.trackingSlug,
                fecha: schema.posts.fechaPublicacion,
                creado: schema.posts.createdAt,
              })
              .from(schema.posts)
              .where(eq(schema.posts.estado, "publicado"))
              .orderBy(desc(schema.posts.fechaPublicacion))
              .limit(1000);
            for (const p of posts) {
              if (!p.slug) continue;
              const fecha = p.fecha ?? p.creado;
              urls.push(
                urlXml(
                  `https://publivende.mx/p/${p.slug}`,
                  "monthly",
                  "0.6",
                  fecha ? new Date(fecha).toISOString().slice(0, 10) : undefined,
                ),
              );
            }
          } catch (err) {
            console.error("[sitemap] no se pudieron listar las /p/", err);
          }
        }
        const xml =
          `<?xml version="1.0" encoding="UTF-8"?>\n` +
          `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n` +
          urls.join("\n") +
          `\n</urlset>\n`;
        return new Response(xml, {
          headers: { "Content-Type": "application/xml; charset=utf-8" },
        });
      },
    },
  },
});
