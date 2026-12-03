/**
 * [CASA PRODUCTORA — CATALOGO DE SERVICIOS, 2026-12-03]
 *
 * El catalogo unico de la casa productora: todo lo que PubliVende
 * vende como empresa de publicidad, integrado en un solo lugar.
 * Los servicios de «plan» ya viven en los planes de siempre (la
 * difusion y el Vendedor IA); los de «orden» se solicitan aqui y la
 * casa los produce — con su motor propio o con las herramientas de
 * la casa — y el cliente sigue su orden en su panel.
 *
 * precio null = «a cotizar»: la casa acuerda el precio con el
 * cliente y lo registra en la orden. Ningun precio se inventa.
 *
 * PRECIOS FIJADOS CON EL MERCADO REAL (investigacion de Lu,
 * 2026-12-03, precios publicados en Mexico): sitio web de negocio
 * con freelancer/estudio $2,900-$5,500 el de una a cinco paginas
 * (agencias desde $7,990); manejo de redes: freelance $3,000-$8,000
 * al mes y agencia basica desde $3,500; alta/arranque de servicios
 * $2,900-$3,500; agente/sistema con IA implementado por agencia
 * $8,000-$36,000 (desde $12,900 publicado). Los de la casa quedan
 * dentro del rango real, del lado accesible para el negocio local,
 * porque el motor de Publivende es propio y automatico.
 *
 * COSTOS DE INFRAESTRUCTURA (regla de Luis, 2026-12-03): en el
 * servicio de sitio web, el hospedaje (Vercel/Supabase) y el dominio
 * del cliente corren POR CUENTA DEL CLIENTE, en sus propias
 * cuentas: el precio de la casa es la produccion y la entrega, y
 * el catalogo lo declara en la tarjeta del servicio.
 */

export interface ServicioCasa {
  id: string;
  nombre: string;
  descripcion: string;
  incluye: string[];
  modalidad: "plan" | "orden";
  precio: number | null;
  unidad: "unico" | "mes";
  /** true = el precio es «desde» (el alcance final se acuerda). */
  desde?: boolean;
  /** Nota declarada en la tarjeta (costos que corren por el cliente). */
  nota?: string;
}

export const SERVICIOS_CASA: ServicioCasa[] = [
  {
    id: "difusion",
    nombre: "Difusión en la Red PubliVende",
    descripcion:
      "Pegas el link de tu página o perfil y la IA lo difunde en Facebook, Instagram, TikTok y YouTube, sin que conectes tus cuentas.",
    incluye: ["Análisis del contenido con IA", "Textos escritos para tu giro", "Publicación en las 4 redes", "Reporte de resultados"],
    modalidad: "plan",
    precio: 0,
    unidad: "mes",
  },
  {
    id: "sitio-web",
    nombre: "Sitio web para tu negocio",
    descripcion:
      "La casa produce el sitio web profesional de tu negocio: tu información, tus productos o servicios y tu botón de WhatsApp, listo para compartir.",
    incluye: ["Diseño profesional de tu sitio", "Tu información y tus productos o servicios", "Botón de WhatsApp para tus clientes", "Entrega con tu enlace listo"],
    modalidad: "orden",
    precio: 4999,
    unidad: "unico",
    nota: "El hospedaje (Vercel y Supabase) y tu dominio propio quedan en tus cuentas: esos costos los pagas tú directo a cada proveedor.",
  },
  {
    id: "manejo-redes",
    nombre: "Manejo integral de tus redes",
    descripcion:
      "La casa opera tu publicidad cada mes: calendario de contenido, textos e imágenes con IA, difusión diaria y tu reporte de resultados.",
    incluye: ["Calendario mensual de contenido", "Textos e imágenes creados con IA", "Difusión diaria en la Red", "Reporte mensual de resultados"],
    modalidad: "orden",
    precio: 2999,
    unidad: "mes",
  },
  {
    id: "alta-redes",
    nombre: "Alta asistida de tus redes sociales",
    descripcion:
      "Nuestro equipo crea y configura las cuentas de tu negocio (Facebook, Instagram, TikTok y YouTube), listas para difundir.",
    incluye: ["Creación de tus cuentas de negocio", "Configuración completa de cada red", "Imagen de perfil y portada", "Entrega de tus accesos"],
    modalidad: "orden",
    precio: 999,
    unidad: "unico",
  },
  {
    id: "vendedor-ia",
    nombre: "Vendedor IA en WhatsApp 24/7",
    descripcion:
      "Un vendedor con IA atiende a tus clientes en WhatsApp a toda hora y cada interesado queda atribuido a su publicación.",
    incluye: ["Atención 24/7 a tus clientes", "Atribución de cada lead a su publicación", "Respuestas con la información de tu negocio"],
    modalidad: "plan",
    precio: 999,
    unidad: "mes",
  },
  {
    id: "sistema-ia",
    nombre: "Sistema con IA a la medida",
    descripcion:
      "¿Pierdes tiempo en tareas repetidas? La casa te construye un programa con IA que las hace por ti: tomar pedidos, agendar citas, cotizar o llevar tu control — hecho para tu negocio, no genérico.",
    incluye: ["Analizamos cómo trabaja tu negocio", "Te proponemos qué automatizar y su precio cerrado", "Construimos tu sistema y te lo entregamos funcionando", "Acompañamiento en el arranque"],
    modalidad: "orden",
    precio: 12900,
    unidad: "unico",
    desde: true,
  },
];

export function servicioPorId(id: string): ServicioCasa | undefined {
  return SERVICIOS_CASA.find((s) => s.id === id);
}
