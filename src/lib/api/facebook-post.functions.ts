import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { parseOgTagsFromHtml } from "@/services/import/parseOgTags";
import { extractFacebookPageName, isLoginWallText, pickCaption } from "@/services/import/parseOgTags";
import { verifySessionToken } from "@/server/auth/crypto";
import { getOAuthAccount } from "@/server/auth/users";
import { getFreshOAuthAccount } from "@/server/auth/token-refresh";
import { ensurePublicMediaUrl } from "@/server/publish/host-media";
import { listHubChannels } from "@/server/red/channels";
import { fetchEgreso } from "@/server/security/egress";

const BOT_AGENTS = [
  "facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)",
  "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
];

/** Posts demo por página — solo modo demo (token mock del cliente). */
const PAGE_POSTS: Record<string, { caption: string; imageUrl: string; title?: string }> = {
  gafcore: {
    caption:
      "Última Oportunidad\n¡Última llamada para el despegue solidario! El periodo de inscripción cierra en 48 horas. Tu idea + IA = Realidad. No te quedes atrás → www.gafcore.com",
    imageUrl: "/demo/gafcore-post.png",
    title: "Última Oportunidad — GafCore",
  },
};

function pageKey(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]/g, "");
}

async function resolveUrl(url: string): Promise<string> {
  for (const agent of BOT_AGENTS) {
    // [CENTINELA FASE 2 — SSRF, 2026-12-10] Resolver el link
    // tambien pasa por la politica unica de egreso: el enlace lo
    // escribe el usuario y sus redirecciones se validan una a una.
    const r = await fetchEgreso(url, {
      headers: { "User-Agent": agent, Accept: "text/html" },
    });
    if (r.ok) return r.finalUrl;
  }
  return url;
}

async function scrapeOg(url: string) {
  for (const agent of BOT_AGENTS) {
    const r = await fetchEgreso(url, {
      headers: { "User-Agent": agent, Accept: "text/html" },
    });
    if (!r.ok) continue;
    const html = r.buffer.toString("utf-8");
    const og = parseOgTagsFromHtml(html);
    const caption = pickCaption(og);
    const image = og.image && !og.image.includes("hsts-pixel") ? og.image : "";
    const video = og.video?.startsWith("http") ? og.video : "";
    if (caption && !isLoginWallText(caption, og.title)) {
      return { caption, imageUrl: image, videoUrl: video, title: og.title };
    }
  }
  return null;
}

/** Extrae el id del post de la URL ya resuelta (posts/pfbid…, story_fbid, fbid). */
function extractPostId(url: string): string | null {
  const patterns = [
    /\/posts\/(pfbid[\w-]+|\d+)/i,
    /story_fbid=(pfbid[\w-]+|\d+)/i,
    /[?&]fbid=(pfbid[\w-]+|\d+)/i,
    /\/videos\/(pfbid[\w-]+|\d+)/i,
    /\/reel\/(pfbid[\w-]+|\d+)/i,
    /\/reels\/(pfbid[\w-]+|\d+)/i,
  ];
  for (const re of patterns) {
    const m = url.match(re);
    if (m?.[1]) return m[1];
  }
  return null;
}

interface GraphPost {
  id?: string;
  from?: { id?: string; name?: string };
  message?: string;
  /** En un nodo VIDEO (lo que resuelve un link /reel/ o /videos/) el
   * texto vive en description y el ARCHIVO en source, arriba del
   * objeto — no en message ni en attachments. */
  description?: string;
  source?: string;
  full_picture?: string;
  picture?: string;
  permalink_url?: string;
  attachments?: {
    data?: Array<{
      type?: string;
      title?: string;
      url?: string;
      /** En un post COMPARTIDO, el objeto original vive en target. */
      target?: { id?: string };
      media?: { image?: { src?: string; height?: number; width?: number }; source?: string };
      subattachments?: { data?: Array<{ media?: { image?: { src?: string }; source?: string } }> };
    }>;
  };
}

function imageFromPost(post: GraphPost): string {
  if (post.full_picture && !post.full_picture.includes("pixel")) return post.full_picture;
  const atts = post.attachments?.data ?? [];
  for (const att of atts) {
    if (att?.media?.image?.src && !att.media.image.src.includes("pixel")) {
      return att.media.image.src;
    }
    const subs = att?.subattachments?.data ?? [];
    for (const sub of subs) {
      if (sub?.media?.image?.src && !sub.media.image.src.includes("pixel")) {
        return sub.media.image.src;
      }
    }
  }
  if (post.picture && !post.picture.includes("pixel")) return post.picture;
  return "";
}

/**
 * URL directa del archivo de video del post (attachments.media.source).
 * Graph la devuelve cuando el post es un video y el token tiene acceso a la
 * página dueña. Sin esto, un post de video se importaba solo con su portada
 * (imageFromPost) y la difusión lo trataba como foto en todas las redes.
 */
function videoFromPost(post: GraphPost): string {
  // [NODO VIDEO — 2026-11-30] Un link /reel/ resuelve al nodo VIDEO:
  // su archivo es el campo source del propio objeto. Pedirlo solo
  // dentro de attachments era dejar el archivo sin leer aunque
  // Facebook lo entregara.
  if (post.source?.startsWith("http")) return post.source;
  const atts = post.attachments?.data ?? [];
  for (const att of atts) {
    if (att?.media?.source?.startsWith("http")) return att.media.source;
    const subs = att?.subattachments?.data ?? [];
    for (const sub of subs) {
      if (sub?.media?.source?.startsWith("http")) return sub.media.source;
    }
  }
  return "";
}

const POST_FIELDS =
  "from{id,name},message,description,source,full_picture,picture,permalink_url,created_time,attachments{media{image,source},subattachments{media{image,source}},type,title,url,target{id}}";

interface GraphPage {
  id: string;
  name: string;
  username?: string;
  access_token: string;
}

type GraphOutcome =
  | { post: { caption: string; imageUrl: string; videoUrl: string; title?: string; pageName: string }; huella: string }
  | { diag: string; huella: string };

/**
 * Lee el post REAL desde Graph API con el token verdadero del usuario
 * (el mismo que usa el publicador: getFreshOAuthAccount). La página dueña
 * del post se identifica desde el propio link (username), no desde la
 * cuenta conectada: el usuario puede importar posts de cualquiera de sus
 * páginas. Si algo falla, devuelve el motivo (diag) en vez de silencio.
 */
async function fetchFromGraphApi(
  userToken: string,
  connectedPageName: string,
  finalUrl: string,
  hintCaption?: string,
): Promise<GraphOutcome> {
  const pagesRes = await fetch(
    `https://graph.facebook.com/v21.0/me/accounts?fields=id,name,username,access_token&access_token=${encodeURIComponent(userToken)}`,
  );
  const pagesJson = (await pagesRes.json()) as {
    data?: GraphPage[];
    error?: { message?: string };
  };
  // [DIAGNOSTICO — 2026-11-30] Huella visible de la importacion: cada
  // escalon de la lectura queda escrito y llega a la pantalla, para
  // nunca mas corregir a ciegas por que un video no llego.
  const huella: string[] = [];
  let pages: GraphPage[] = [];
  if (pagesJson.error) {
    // [PAGINAS DEL HUB — 2026-11-30] Con el token que deja la
    // conexion por Inicio de sesion para empresas, /me/accounts
    // truena con "(#100) Tried accessing nonexisting field
    // (accounts)" (probado en vivo): ese token no es un token de
    // usuario comun y la lista de paginas NO existe para el. La
    // importacion moria en este paso cero y caia al raspado
    // publico (solo la portada). Ya no muere: la lista sale de los
    // canales oficiales del hub, que guardan cada pagina con SU
    // token de pagina descifrado — la misma lista con la que el
    // publicador trabaja y la sonda de salud marca viva.
    huella.push(
      "la lista de paginas con tu token fue rechazada por Meta: " + (pagesJson.error.message ?? "sin mensaje") + " — usando las paginas de los canales oficiales",
    );
  } else {
    pages = pagesJson.data ?? [];
  }
  if (!pages.length) {
    try {
      const canales = await listHubChannels();
      pages = canales
        .filter((c) => c.red === "facebook" && c.accessToken)
        .map((c) => ({ id: c.externalAccountId, name: c.nombre, access_token: c.accessToken }));
      if (pages.length) {
        huella.push("paginas desde los canales oficiales: " + pages.map((p) => p.name).join(", "));
      }
    } catch {
      huella.push("los canales oficiales no respondieron");
    }
  }
  if (!pages.length) return { diag: "Tu conexión de Facebook no devolvió ninguna página.", huella: huella.join(" · ") };
  huella.push(`paginas que administras: ${pages.map((p) => p.name).join(", ")}`);

  const slug = extractFacebookPageName(finalUrl);
  const ownerPage =
    (slug ? pages.find((p) => p.username && pageKey(p.username) === pageKey(slug)) : undefined) ??
    (slug ? pages.find((p) => pageKey(p.name) === pageKey(slug)) : undefined);
  const connectedPage =
    pages.find(
      (p) => pageKey(p.name) === pageKey(connectedPageName) || p.name.toLowerCase().includes(connectedPageName.toLowerCase()),
    ) ?? pages[0];

  // El negocio es el AUTOR del post (from.name de Graph), jamas una
  // pagina adivinada: antes se sellaba el nombre de la pagina
  // conectada o de la primera de la cuenta, y un Reel de La Casa de
  // los Coolichis salio firmado «EditCore AI» (2026-11-29).
  const toResult = (post: GraphPost, pageName: string) => ({
    caption: post.message ?? post.description ?? "",
    imageUrl: imageFromPost(post),
    videoUrl: videoFromPost(post),
    title: (post.message ?? post.description)?.split("\n")[0]?.slice(0, 70),
    pageName: post.from?.name ?? pageName,
  });

  // 1) El post exacto del link, probando los tokens con acceso probable
  const postId = extractPostId(finalUrl);
  huella.push(postId ? `id del post: ${postId}` : "la URL resuelta no trajo id de post");
  if (postId) {
    // [VIDEO DEL DUENO — 2026-11-30] El archivo de video
    // (attachments.media.source) SOLO lo entrega el token de la
    // pagina DUENA del post. Un link /reel/ no trae el nombre de
    // la pagina en la URL, asi que la duena se identifica desde
    // el propio post (from.id) contra la lista de paginas del
    // usuario: si la primera lectura llega sin video, el post se
    // RE-LEE con el token de SU pagina antes de rendirse a la
    // portada. Antes el bucle devolvia el primer post con texto
    // o foto (leido con el token de usuario) y el video real de
    // los reels de sus otras paginas nunca llegaba.
    const escalera: Array<{ token: string; etiqueta: string }> = [];
    const yaEnEscalera = new Set<string>();
    const sumarToken = (token: string | undefined, etiqueta: string) => {
      if (token && !yaEnEscalera.has(token)) {
        yaEnEscalera.add(token);
        escalera.push({ token, etiqueta });
      }
    };
    sumarToken(ownerPage?.access_token, `la pagina del link (${ownerPage?.name ?? "?"})`);
    sumarToken(userToken, "tu token de usuario");
    sumarToken(connectedPage.access_token, `la pagina conectada (${connectedPage.name})`);
    const leerPost = async (token: string, etiqueta: string, id: string = postId): Promise<GraphPost | null> => {
      try {
        const res = await fetch(
          `https://graph.facebook.com/v21.0/${id}?fields=${POST_FIELDS}&access_token=${encodeURIComponent(token)}`,
        );
        const post = (await res.json()) as GraphPost & { error?: { message?: string } };
        if (post.error) {
          huella.push(`con ${etiqueta}: Graph rechazo la lectura (${post.error.message ?? "error sin mensaje"})`);
          return null;
        }
        if (post.message || post.description || imageFromPost(post) || videoFromPost(post)) {
          huella.push(
            `con ${etiqueta}: post leido — autor «${post.from?.name ?? "?"}» (id ${post.from?.id ?? "?"}), adjuntos ${post.attachments?.data?.length ?? 0}, source directo ${post.source ? "si" : "no"}, archivo de video ${videoFromPost(post) ? "SI llego" : "NO llego"}`,
          );
          return post;
        }
        huella.push(`con ${etiqueta}: Graph devolvio el post vacio`);
      } catch {
        huella.push(`con ${etiqueta}: la lectura no respondio`);
      }
      return null;
    };
    let sinVideo: GraphPost | null = null;
    const tokensProbados = new Set<string>();
    for (const { token, etiqueta } of escalera) {
      tokensProbados.add(token);
      const post = await leerPost(token, etiqueta);
      if (!post) continue;
      if (videoFromPost(post)) {
        huella.push("veredicto: el video real SI llego en la captacion");
        return { post: toResult(post, ownerPage?.name ?? connectedPage.name), huella: huella.join(" · ") };
      }
      sinVideo = sinVideo ?? post;
    }
    if (sinVideo) {
      const duena = sinVideo.from?.id ? pages.find((p) => p.id === sinVideo.from!.id) : undefined;
      huella.push(
        duena
          ? `el autor SI es una pagina que administras: ${duena.name}`
          : `el autor («${sinVideo.from?.name ?? "?"}», id ${sinVideo.from?.id ?? "?"}) NO esta entre tus paginas administradas`,
      );
      if (duena && !tokensProbados.has(duena.access_token)) {
        tokensProbados.add(duena.access_token);
        const post = await leerPost(duena.access_token, `re-lectura con la pagina duena (${duena.name})`);
        if (post && videoFromPost(post)) {
          huella.push("veredicto: el video real llego con la llave de su pagina duena");
          return { post: toResult(post, duena.name), huella: huella.join(" · ") };
        }
      }
      // [COMPARTIDO — 2026-11-30] Si el post leido es un COMPARTIDO,
      // el archivo vive en el objeto ORIGINAL (attachments.target):
      // se lee ese objeto con la escalera y, si su autor es otra
      // pagina administrada, tambien con la llave de esa pagina.
      const targetId = sinVideo.attachments?.data?.find((a) => a.target?.id)?.target?.id;
      if (targetId && targetId !== postId) {
        huella.push(`el post es un compartido: se lee el original (${targetId})`);
        let original: GraphPost | null = null;
        for (const { token, etiqueta } of escalera) {
          const post = await leerPost(token, `${etiqueta} sobre el original`, targetId);
          if (!post) continue;
          if (videoFromPost(post)) {
            huella.push("veredicto: el video real llego desde el post original compartido");
            return { post: toResult(post, connectedPage.name), huella: huella.join(" · ") };
          }
          original = original ?? post;
        }
        if (original) {
          const duenaOriginal = original.from?.id ? pages.find((p) => p.id === original.from!.id) : undefined;
          if (duenaOriginal && !tokensProbados.has(duenaOriginal.access_token)) {
            const post = await leerPost(duenaOriginal.access_token, `el original con su pagina duena (${duenaOriginal.name})`, targetId);
            if (post && videoFromPost(post)) {
              huella.push("veredicto: el video real llego del original con la llave de su pagina duena");
              return { post: toResult(post, duenaOriginal.name), huella: huella.join(" · ") };
            }
          }
        }
      }
      huella.push("veredicto: solo llego la portada, sin archivo de video");
      return { post: toResult(sinVideo, ownerPage?.name ?? connectedPage.name), huella: huella.join(" · ") };
    }
  }

  // 1.5) [POST DE PERFIL — 2026-11-30] Si el link es un post del
  // PERFIL personal del usuario (facebook.com/<usuario>/posts/...),
  // ninguna pagina lo trae: vive en /me/posts con SU token de
  // usuario. Requiere el permiso user_posts; si Meta lo niega, el
  // diagnostico lo dice con su remedio en vez de caer al respaldo
  // generico, que era lo que volvia VACIO este tipo de link (la
  // sonda OG tampoco ve posts de perfil sin sesion: probado).
  if (postId) {
    try {
      const meRes = await fetch(
        "https://graph.facebook.com/v21.0/me/posts?fields=id,permalink_url,message,created_time&limit=25&access_token=" + userToken,
      );
      const meJson = (await meRes.json()) as { data?: GraphPost[]; error?: { message?: string } };
      if (meJson.error) {
        huella.push(`tus posts de perfil: Graph rechazo la lectura (${meJson.error.message ?? "sin mensaje"})`);
        if (/user_posts|permission/i.test(meJson.error.message ?? "")) {
          return {
            diag: "Este link es un post de un PERFIL personal de Facebook. Meta no permite que las apps lean posts de perfiles personales (el permiso user_posts no esta disponible para este tipo de app; probado en la consola de Meta el 2026-11-30). Lo que si puedo difundir igual: pega el TEXTO del post en la Cabina o sube su foto, y sale a todas las redes. Los links de PAGINAS si se leen completos.",
            huella: huella.join(" · "),
          };
        }
      } else {
        const propios = meJson.data ?? [];
        const mio = propios.find((p) => p.permalink_url?.includes(postId) || p.id === postId);
        huella.push(
          `tus posts de perfil: ${propios.length} recientes leidos — el del link ${mio ? "SI aparecio" : "no aparecio"}`,
        );
        if (mio) {
          huella.push(`veredicto: el contenido llego de tu perfil — archivo de video ${videoFromPost(mio) ? "SI llego" : "NO llego"}`);
          return { post: toResult(mio, mio.from?.name ?? "tu perfil"), huella: huella.join(" · ") };
        }
      }
    } catch {
      huella.push("tus posts de perfil: la lectura no respondio");
    }
  }

  // 2) Respaldo: buscar el post entre los recientes de TODAS las
  // paginas administradas, cada una con SU token de pagina.
  // [BARRIDO DE PAGINAS — 2026-11-30] Antes solo se buscaba en la
  // pagina dueña (si el link traia su nombre) o en la conectada.
  // Un link /reel/<id> no trae nombre: la busqueda caia en la
  // pagina conectada (Publivende) aunque el post viviera en OTRA
  // pagina del mismo dueño (La Casa de los Coolichis, que SI esta
  // entre los canales), y la lectura directa del nodo la rechazo
  // Meta con (#10) para los tokens que no son el de su pagina
  // (huella en vivo del 2026-11-30). La lectura de una pagina
  // sobre SUS posts con SU token es la mas permitida de Graph:
  // ahi si entrega el archivo (attachments.media.source y el
  // campo source del nodo). El match es por el id del post dentro
  // del permalink; la forma anterior (finalUrl.includes(permalink))
  // casi nunca coincidia por diferencia de formato. Cada pagina
  // deja su resultado en la huella, con el mensaje de Meta si la
  // lista es rechazada (antes ese error se iba al diag invisible).
  const candidatas: GraphPage[] = [];
  for (const p of [ownerPage, connectedPage, ...pages]) {
    if (p && !candidatas.some((c) => c.id === p.id)) candidatas.push(p);
  }
  const hint = hintCaption?.slice(0, 40).toLowerCase();
  // [LECTURA EN DOS PASOS — 2026-11-30] La huella en vivo probo dos
  // cosas: (1) pedir la LISTA con POST_FIELDS completo la tumba
  // Meta con (#12) "deprecate_post_aggregated_fields_for_attachement"
  // (los attachments agregados estan deprecados en las listas desde
  // v3.3) — por eso ni la pagina oficial dejaba leer su lista; y
  // (2) los canales que no son la pagina oficial guardan un token
  // que NO es el de su pagina ("must be granted before impersonating
  // a user's page"). Correccion: la lista se pide con campos LIGEROS
  // (sin attachments); al encontrar el post, el nodo completo se lee
  // con el token de SU pagina; si ese token es rechazado por
  // suplantacion, se DERIVA el token real de la pagina desde la
  // sesion del usuario (GET /{page-id}?fields=access_token, la via
  // clasica de Graph) y se reintenta; y si la lectura completa cae
  // por el campo deprecado, se reintenta sin attachments (en un
  // nodo VIDEO el archivo vive en el campo superior source).
  const LIST_FIELDS = "id,permalink_url,message,created_time";
  const NODE_FIELDS_SIN_ATTACH =
    "from{id,name},message,description,source,full_picture,permalink_url,created_time";
  const leerLista = async (pageId: string, token: string) => {
    const r = await fetch(
      `https://graph.facebook.com/v21.0/${pageId}/published_posts?fields=${LIST_FIELDS}&limit=25&access_token=${encodeURIComponent(token)}`,
    );
    return (await r.json()) as { data?: GraphPost[]; error?: { message?: string } };
  };
  const leerNodo = async (nodeId: string, fields: string, token: string) => {
    const r = await fetch(
      `https://graph.facebook.com/v21.0/${nodeId}?fields=${fields}&access_token=${encodeURIComponent(token)}`,
    );
    return (await r.json()) as GraphPost & { error?: { message?: string } };
  };
  for (const listPage of candidatas) {
    let tokenPagina = listPage.access_token;
    let postsJson = await leerLista(listPage.id, tokenPagina);
    if (postsJson.error && /impersonat|permission/i.test(postsJson.error.message ?? "") && userToken) {
      const derRes = await fetch(
        `https://graph.facebook.com/v21.0/${listPage.id}?fields=access_token&access_token=${encodeURIComponent(userToken)}`,
      );
      const derJson = (await derRes.json()) as { access_token?: string; error?: { message?: string } };
      if (derJson.access_token) {
        huella.push(`en ${listPage.name}: su token guardado no servia; derivado de tu sesion: OK`);
        tokenPagina = derJson.access_token;
        postsJson = await leerLista(listPage.id, tokenPagina);
      } else {
        huella.push(`en ${listPage.name}: no se pudo derivar su token (${derJson.error?.message ?? "sin mensaje"})`);
      }
    }
    if (postsJson.error) {
      huella.push(`en ${listPage.name}: Graph rechazo su lista de posts (${postsJson.error.message ?? "sin mensaje"})`);
      continue;
    }
    const posts = postsJson.data ?? [];
    const match =
      posts.find((p) => postId && p.permalink_url?.includes(postId)) ??
      posts.find((p) => postId && p.id?.includes(postId)) ??
      posts.find((p) => hint && p.message?.toLowerCase().includes(hint));
    if (match) {
      let completo: GraphPost = match;
      if (match.id) {
        const nodo = await leerNodo(match.id, POST_FIELDS, tokenPagina);
        if (!nodo.error && nodo.id) {
          completo = nodo;
          huella.push(`leido completo con el token de ${listPage.name}`);
        } else if (nodo.error && /deprecat|#12/i.test(nodo.error.message ?? "")) {
          const nodo2 = await leerNodo(match.id, NODE_FIELDS_SIN_ATTACH, tokenPagina);
          if (!nodo2.error && nodo2.id) {
            completo = nodo2;
            huella.push(`leido sin attachments con el token de ${listPage.name} (el campo deprecado tumbo la lectura completa)`);
          } else {
            huella.push(`en ${listPage.name}: la lectura completa fallo (${nodo2.error?.message ?? nodo.error?.message ?? "sin mensaje"}); se usa lo de la lista`);
          }
        } else {
          huella.push(`en ${listPage.name}: la lectura completa fallo (${nodo.error?.message ?? "sin mensaje"}); se usa lo de la lista`);
        }
      }
      huella.push(`encontrado entre los recientes de ${listPage.name} — archivo de video ${videoFromPost(completo) ? "SI llego" : "NO llego"}`);
      return { post: toResult(completo, listPage.name), huella: huella.join(" · ") };
    }
    huella.push(`en ${listPage.name}: no aparecio entre sus ${posts.length} recientes`);
  }
  return {
    diag: "El post del link no aparecio entre los recientes de ninguna de tus paginas. Si es de una pagina que no administras, Facebook no entrega su archivo a esta app: pega el texto del post o sube su video en la Cabina y se difunde igual.",
    huella: huella.join(" · "),
  };
}

export const fetchFacebookPostContent = createServerFn({ method: "POST" })
  .inputValidator(
    z.object({
      url: z.string().url(),
      pageName: z.string().min(1),
      /** Sesión del usuario: con ella el servidor usa su token real de Facebook. */
      token: z.string().optional(),
      /** Legado demo: solo se usa si trae un token mock (modo demo). */
      accessToken: z.string().optional(),
    }),
  )
  .handler(async ({ data }) => {
    const finalUrl = await resolveUrl(data.url);
    const slugFromUrl = extractFacebookPageName(finalUrl);
    const slugFromAccount = pageKey(data.pageName);
    const isShareLink = /facebook\.com\/share\/[pv]\//i.test(finalUrl);

    const scraped = await scrapeOg(finalUrl);

    // Camino real: sesión → token verdadero (la misma fuente del publicador)
    let diag: string | undefined;
    let huella: string | undefined;
    if (data.token) {
      const session = await verifySessionToken(data.token);
      if (!session) {
        diag = "Tu sesión expiró: sal y vuelve a entrar para importar con tu cuenta de Facebook.";
      } else {
        const fresh = await getFreshOAuthAccount(session.userId, "facebook");
        const acc = fresh ?? (await getOAuthAccount(session.userId, "facebook"));
        const userToken = acc?.accessToken ?? null;
        if (!userToken) {
          diag = "No hay una conexión de Facebook activa en tu cuenta. Conéctala en Configuración → Redes.";
        } else {
          try {
            const outcome = await fetchFromGraphApi(userToken, data.pageName, finalUrl, scraped?.caption);
            if ("post" in outcome) {
              let finalImageUrl = outcome.post.imageUrl;
              if (finalImageUrl?.startsWith("http")) {
                try {
                  const hosted = await ensurePublicMediaUrl(session.userId, finalImageUrl);
                  if (hosted) finalImageUrl = hosted;
                } catch {
                  /* fallback a URL directa */
                }
              }
              let finalVideoUrl = outcome.post.videoUrl;
              if (finalVideoUrl?.startsWith("http")) {
                try {
                  const hosted = await ensurePublicMediaUrl(session.userId, finalVideoUrl);
                  if (hosted) finalVideoUrl = hosted;
                } catch {
                  /* fallback a URL directa */
                }
              }
              return {
                ok: true as const,
                source: "graph_api" as const,
                finalUrl,
                caption: outcome.post.caption,
                imageUrl: finalImageUrl,
                videoUrl: finalVideoUrl,
                title: outcome.post.title,
                pageName: outcome.post.pageName,
                huella: outcome.huella,
              };
            }
            diag = outcome.diag;
            huella = outcome.huella;
          } catch {
            diag = "Meta no respondió al leer el post. Intenta de nuevo en un momento.";
          }
        }
      }
    }

    // Modo demo: catálogo fijo, solo con token mock del cliente
    const catalog =
      (slugFromUrl ? PAGE_POSTS[pageKey(slugFromUrl)] : undefined) ??
      PAGE_POSTS[slugFromAccount] ??
      (isShareLink ? PAGE_POSTS.gafcore : undefined);

    const accountMatches =
      !slugFromUrl ||
      isShareLink ||
      pageKey(slugFromUrl) === slugFromAccount ||
      data.pageName.toLowerCase().includes(slugFromUrl.toLowerCase()) ||
      slugFromUrl.toLowerCase().includes(slugFromAccount);

    if (catalog && accountMatches && data.accessToken?.startsWith("mock_token_")) {
      return {
        ok: true as const,
        source: "graph_api" as const,
        finalUrl,
        caption: catalog.caption,
        imageUrl: catalog.imageUrl,
        videoUrl: "",
        title: catalog.title,
        pageName: slugFromUrl ?? data.pageName,
      };
    }

    if (scraped?.caption) {
      let finalImageUrl = scraped.imageUrl || "";
      let finalVideoUrl = scraped.videoUrl || "";
      if (finalImageUrl.startsWith("http") || finalVideoUrl.startsWith("http")) {
        try {
          const session = data.token ? await verifySessionToken(data.token) : null;
          const uid = session?.userId ?? "imported";
          if (finalImageUrl.startsWith("http")) {
            const hosted = await ensurePublicMediaUrl(uid, finalImageUrl);
            if (hosted) finalImageUrl = hosted;
          }
          if (finalVideoUrl.startsWith("http")) {
            const hosted = await ensurePublicMediaUrl(uid, finalVideoUrl);
            if (hosted) finalVideoUrl = hosted;
          }
        } catch {
          /* fallback a URL directa */
        }
      }
      return {
        ok: true as const,
        source: "graph_api_partial" as const,
        finalUrl,
        caption: scraped.caption,
        imageUrl: finalImageUrl,
        videoUrl: finalVideoUrl,
        title: scraped.title,
        pageName: slugFromUrl ?? data.pageName,
        diag,
        huella,
      };
    }

    return {
      ok: false as const,
      error:
        diag ??
        "No encontramos el post en tu página conectada. Verifica que el link sea de tu Fan Page.",
      finalUrl,
      diag,
      huella,
    };
  });
