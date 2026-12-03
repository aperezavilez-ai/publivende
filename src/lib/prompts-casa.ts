/**
 * [PROMPTS DE LA CASA — 2026-12-03]
 *
 * Biblioteca de prompts profesionales de la casa productora,
 * organizada por servicio o producto. Cada prompt esta escrito para
 * pegarse tal cual en un IDE creador de proyectos (EditCoreAI,
 * Cursor u otro) y producir un proyecto completo y funcionando.
 * Para sumar prompts: agrega entradas a la categoria que toca.
 */

export interface PromptCasa {
  titulo: string;
  uso: string;
  texto: string;
}

export interface CategoriaPrompts {
  id: string;
  nombre: string;
  prompts: PromptCasa[];
}

export const CATEGORIAS_PROMPTS: CategoriaPrompts[] = [
  {
    id: "sitio-web",
    nombre: "Sitio web para negocio",
    prompts: [
      {
        titulo: "Sitio completo de negocio local",
        uso: "La página principal de cualquier negocio: presenta, convence y manda clientes al WhatsApp.",
        texto:
          "Actúa como un estudio profesional de diseño web. Crea el sitio web completo de un negocio local en español, listo para publicar. Estructura: (1) portada con el nombre del negocio, su promesa en una frase y botón de WhatsApp visible; (2) sección de servicios con precio o descripción de cada uno; (3) galería de fotos del trabajo real; (4) testimonios de clientes; (5) ubicación con mapa, horarios y teléfono; (6) pie con redes sociales. Diseño profesional desde la primera versión: tipografía cuidada, espacios generosos, colores de la marca, perfecto en celular. Cada sección debe poder editarse desde un solo archivo de datos. Entrega el proyecto completo, con instrucciones de publicación, y verifica que todo enlace funcione.",
      },
      {
        titulo: "Sitio para restaurante con menú",
        uso: "Restaurantes y taquerías: menú por categorías, fotos y pedidos por WhatsApp.",
        texto:
          "Actúa como diseñador web especializado en restaurantes. Crea el sitio de un restaurante en español con: portada con foto del platillo estrella y botón «Pedir por WhatsApp»; menú completo organizado por categorías (entradas, platos fuertes, bebidas, postres), cada platillo con foto, descripción y precio, editable desde un archivo de datos; sección «cómo llegar» con mapa y horarios; galería del lugar; y botón flotante de WhatsApp en todo el sitio. El pedido se arma tocando platillos y se envía como mensaje de WhatsApp ya redactado. Diseño cálido y apetitoso, carga rápida en celular. Entrega el proyecto completo y verificado.",
      },
      {
        titulo: "Sitio para clínica o consultorio",
        uso: "Clínicas, dentistas, consultorios: servicios, especialistas y agenda de citas.",
        texto:
          "Actúa como un estudio web del sector salud. Crea el sitio de una clínica en español con: portada que transmite confianza y botón «Agendar cita»; servicios y tratamientos con descripción clara y precio desde; perfil de cada especialista con foto y cédula; formulario de cita (nombre, teléfono, servicio, fecha y hora preferida) que llega por WhatsApp o correo; preguntas frecuentes; ubicación, horarios y seguros aceptados. Tono profesional y humano, nada de promesas médicas exageradas. Diseño limpio, accesible y rápido en celular. Entrega el proyecto completo con los datos en un archivo editable.",
      },
    ],
  },
  {
    id: "tienda",
    nombre: "Tienda en línea",
    prompts: [
      {
        titulo: "Tienda completa con pagos",
        uso: "Vender productos con carrito, pago con tarjeta y OXXO, y panel de pedidos.",
        texto:
          "Actúa como un equipo senior de comercio electrónico. Crea una tienda en línea completa en español: catálogo con categorías, buscador y fichas de producto (fotos, precio, variantes, existencia); carrito y pago con tarjeta y OXXO mediante pasarela (Mercado Pago); correos de confirmación al cliente; panel del dueño para ver pedidos, cambiar su estado (pagado, enviado, entregado) y editar productos sin tocar código. Diseño profesional, rápido y pensado para celular, con botón de WhatsApp para dudas. Entrega el proyecto funcionando de punta a punta, con datos de ejemplo realistas y guía de puesta en marcha.",
      },
      {
        titulo: "Catálogo con pedidos por WhatsApp",
        uso: "Negocios que venden por WhatsApp: catálogo bonito, el pedido llega como mensaje.",
        texto:
          "Actúa como diseñador web comercial. Crea un catálogo digital en español para un negocio que vende por WhatsApp: productos por categoría con foto, nombre y precio, editables desde un archivo de datos; el cliente arma su pedido tocando productos (con cantidades) y al confirmar se abre WhatsApp con el mensaje ya redactado (productos, cantidades y total). Portada con la marca, buscador de productos y botón de compartir el catálogo. Sin pagos en línea ni registro de usuarios: simple, rápido y perfecto en celular. Entrega el proyecto completo y verificado en un teléfono.",
      },
      {
        titulo: "Tienda de ropa con tallas y colores",
        uso: "Boutiques y tiendas de ropa: variantes por talla y color, temporadas y ofertas.",
        texto:
          "Actúa como especialista en tiendas de moda. Crea una tienda en línea en español para una boutique: productos con variantes de talla y color (la foto cambia según la variante), existencias por variante, sección de novedades y de ofertas con precio tachado real; carrito y pago con Mercado Pago; filtros por categoría, talla y precio; panel del dueño para cargar productos y ver pedidos. Diseño elegante, fotos grandes y experiencia impecable en celular. Entrega el proyecto completo, con productos de ejemplo y verificación de que comprar una variante descuenta su existencia.",
      },
    ],
  },
  {
    id: "landing",
    nombre: "Páginas de captación (landing)",
    prompts: [
      {
        titulo: "Landing para captar clientes",
        uso: "Una sola página que convierte visitas en mensajes de WhatsApp o registros.",
        texto:
          "Actúa como un experto en páginas que venden. Crea una landing page en español para captar clientes de un negocio: titular con el beneficio principal en una frase, prueba social (testimonios y números reales), los 3 beneficios clave, qué incluye el servicio, preguntas frecuentes que quitan objeciones, y un solo llamado a la acción repetido con criterio: botón de WhatsApp o formulario corto (nombre y teléfono). Sin menú ni fugas: todo empuja a un contacto. Diseño profesional, carga instantánea y medición de cuántos tocan el botón. Entrega la página completa con textos de ejemplo listos para cambiar.",
      },
      {
        titulo: "Landing de lanzamiento de producto",
        uso: "Presentar un producto nuevo y juntar interesados antes de venderlo.",
        texto:
          "Actúa como un equipo de lanzamiento de productos. Crea la página de lanzamiento de un producto en español: portada con el producto en grande y su frase gancho; el problema que resuelve y cómo lo resuelve; fotos o video del producto en uso; precio y qué incluye; preguntas frecuentes; y registro de interesados (nombre y WhatsApp) con mensaje de confirmación. Incluye contador de unidades o fecha de lanzamiento si aplica. Diseño de nivel publicitario, rápido en celular. Entrega la página completa, con la lista de interesados guardada y exportable.",
      },
      {
        titulo: "Página de evento con registro",
        uso: "Cursos, talleres y eventos: programa, ponentes y registro de asistentes.",
        texto:
          "Actúa como diseñador de páginas de eventos. Crea la página de un evento en español con: nombre, fecha, lugar y a quién va dirigido; programa por horarios; perfil de los ponentes; precio y qué incluye; formulario de registro (nombre, teléfono, correo) que guarda los asistentes y manda confirmación por WhatsApp o correo; botón para agregar al calendario. Diseño atractivo y claro, perfecto en celular. Entrega el proyecto completo con panel sencillo para ver y exportar los registros.",
      },
    ],
  },
  {
    id: "citas",
    nombre: "Sistemas de citas y reservas",
    prompts: [
      {
        titulo: "Agenda para salón o barbería",
        uso: "Citas por servicio y especialista, con recordatorios para que nadie falte.",
        texto:
          "Actúa como un desarrollador de sistemas para negocios de servicios. Crea un sistema de citas en español para un salón o barbería: el cliente elige servicio, especialista, día y hora disponible (los horarios ocupados no se ofrecen); deja nombre y teléfono; recibe confirmación y recordatorio por WhatsApp antes de su cita. El dueño ve su agenda del día y de la semana, puede mover o cancelar citas y bloquear horarios. Servicios, precios y horarios editables desde un panel. Entrega el sistema completo y probado: agenda dos citas al mismo horario y demuestra que el sistema lo impide.",
      },
      {
        titulo: "Reservas para restaurante",
        uso: "Reservar mesa por fecha, hora y número de personas, con confirmación.",
        texto:
          "Actúa como desarrollador de sistemas para restaurantes. Crea un sistema de reservas en español: el cliente elige fecha, hora, número de personas y zona (interior, terraza); deja nombre y teléfono; el sistema verifica cupo por horario y confirma por WhatsApp. El restaurante ve las reservas del día en una lista clara, puede confirmar, mover o cancelar, y ajustar el cupo por horario. Diseño elegante y uso perfecto en celular. Entrega el sistema completo con datos de ejemplo y la prueba de que un horario lleno deja de ofrecerse.",
      },
      {
        titulo: "Citas para consultorio con recordatorios",
        uso: "Pacientes que agendan solos y reciben recordatorio el día anterior.",
        texto:
          "Actúa como desarrollador de sistemas para el sector salud. Crea un sistema de citas en español para un consultorio: el paciente elige motivo, doctor, día y hora libre; deja nombre y teléfono; recibe confirmación inmediata y recordatorio por WhatsApp el día anterior, con opción de reagendar desde el mismo mensaje. El consultorio ve la agenda por doctor, el historial de citas del paciente y puede bloquear días. Nada de datos clínicos: solo agenda. Entrega el sistema completo, seguro con acceso por usuario, y probado de punta a punta.",
      },
    ],
  },
  {
    id: "whatsapp-ia",
    nombre: "Vendedor y atención con IA en WhatsApp",
    prompts: [
      {
        titulo: "Vendedor IA con catálogo",
        uso: "Un vendedor que contesta precios, muestra el catálogo y toma pedidos 24/7.",
        texto:
          "Actúa como un ingeniero de agentes de IA para negocios. Crea un vendedor con IA para WhatsApp en español que: saluda y entiende lo que el cliente busca aunque escriba con faltas; responde precios y detalles SOLO desde el catálogo real del negocio (si no está en el catálogo, lo dice y ofrece avisar al dueño); arma el pedido con cantidades y total; confirma el pedido y lo registra en un panel donde el dueño lo ve al momento; y pasa la conversación a una persona cuando el cliente lo pide o el tema se sale del catálogo. Tono amable y breve, como un buen vendedor. Entrega el sistema completo con un catálogo de ejemplo y conversaciones de prueba.",
      },
      {
        titulo: "Atención al cliente 24/7",
        uso: "Responde las preguntas de siempre: horarios, ubicación, precios, políticas.",
        texto:
          "Actúa como ingeniero de atención al cliente con IA. Crea un asistente de WhatsApp en español que responde al instante las preguntas frecuentes de un negocio (horarios, ubicación, precios base, formas de pago, políticas de cambio o cancelación) usando SOLO la información oficial cargada por el dueño; cuando no sabe algo, lo reconoce, toma el mensaje y avisa al dueño en vez de inventar. Registra cada conversación y marca las que quedaron sin resolver. Panel sencillo para editar las respuestas oficiales. Entrega el sistema completo con la base de preguntas de ejemplo y pruebas de que no inventa respuestas.",
      },
      {
        titulo: "Seguimiento de pedidos por WhatsApp",
        uso: "El cliente pregunta por su pedido y el sistema le dice en qué va.",
        texto:
          "Actúa como desarrollador de sistemas de atención postventa. Crea un sistema en español donde: el negocio registra pedidos con su estado (recibido, en preparación, en camino, entregado); el cliente escribe su número de pedido por WhatsApp y el sistema le contesta el estado actual al momento; y cada cambio de estado avisa solo al cliente. Panel del negocio para actualizar estados en un toque. Entrega el sistema completo con pedidos de ejemplo y la prueba del flujo entero: registro, consulta y aviso de cambio.",
      },
    ],
  },
  {
    id: "pedidos",
    nombre: "Apps de pedidos",
    prompts: [
      {
        titulo: "Pedidos para restaurante con pantalla de cocina",
        uso: "El cliente pide, la cocina lo ve al momento y el repartidor lo entrega.",
        texto:
          "Actúa como un equipo de producto para restaurantes. Crea una app de pedidos en español: el cliente ve el menú con fotos, arma su pedido (cantidades, notas por platillo), elige entrega o pasar por él y deja su dirección y teléfono; el pedido aparece al instante en una pantalla de cocina con sus estados (nuevo, preparando, listo); al marcarlo listo se avisa al cliente por WhatsApp. El dueño edita menú y precios desde un panel y ve las ventas del día. Entrega la app completa y probada con un pedido real de punta a punta.",
      },
      {
        titulo: "Pedidos para tienda de barrio con reparto",
        uso: "Abarrotes y tiendas locales: pedido por lista, reparto por zonas.",
        texto:
          "Actúa como desarrollador de apps para comercio local. Crea una app de pedidos en español para una tienda de barrio: catálogo con buscador rápido (el cliente compra por lista), pedido mínimo por zona de reparto, costo de envío por zona, pago contra entrega o por transferencia; el pedido llega al dueño por WhatsApp y queda registrado en un panel con su estado. Pensada para celulares sencillos: rápida y con letras grandes. Entrega la app completa con productos de ejemplo y zonas configurables.",
      },
      {
        titulo: "Pedidos recurrentes y suscripciones",
        uso: "Agua, tortillas, café, despensa: pedidos que se repiten cada semana.",
        texto:
          "Actúa como desarrollador de sistemas de suscripción local. Crea un sistema en español de pedidos recurrentes: el cliente elige sus productos y cada cuándo los quiere (semanal, quincenal); el sistema genera el pedido de cada ciclo, avisa al cliente por WhatsApp para confirmar o pausar, y el dueño ve la ruta de entregas del día en orden. Panel para clientes, productos y ciclos; registro de pagos contra entrega. Entrega el sistema completo con un ciclo de prueba generado y avisado.",
      },
    ],
  },
  {
    id: "control",
    nombre: "Sistemas de control del negocio",
    prompts: [
      {
        titulo: "Inventario simple que sí se usa",
        uso: "Entradas, salidas y existencias sin hojas de cálculo ni complicaciones.",
        texto:
          "Actúa como desarrollador de sistemas para negocios pequeños. Crea un sistema de inventario en español, simple de verdad: productos con foto, costo y precio; registro de entradas (compras) y salidas (ventas o mermas) en dos toques; existencias al momento y alerta de lo que está por agotarse; historial de movimientos por producto. Acceso con usuario para el dueño y otro para el encargado (que no ve costos). Reporte del día y de la semana. Entrega el sistema completo con productos de ejemplo y la prueba de que una venta descuenta la existencia.",
      },
      {
        titulo: "CRM sencillo: clientes y ventas",
        uso: "Quién te compra, cuánto y cuándo fue la última vez, en un solo lugar.",
        texto:
          "Actúa como desarrollador de sistemas comerciales. Crea un CRM sencillo en español para un negocio local: registro de clientes con sus datos y notas; cada venta queda ligada a su cliente; la ficha del cliente muestra su historial y su total comprado; lista de clientes inactivos (más de 30 días sin comprar) para reactivarlos con un mensaje de WhatsApp ya redactado. Panel claro, buscador rápido y respaldo exportable. Entrega el sistema completo con clientes y ventas de ejemplo.",
      },
      {
        titulo: "Control de caja y gastos",
        uso: "Ingresos, gastos y cuánto quedó hoy, sin esperar al contador.",
        texto:
          "Actúa como desarrollador de sistemas administrativos. Crea un sistema de caja en español para un negocio: registro rápido de ingresos y gastos por categoría (con foto del ticket si se quiere), corte del día con el total y la diferencia contra el efectivo contado, cortes por semana y mes, y gráfica simple de ingresos contra gastos. Acceso por usuario (el encargado registra, el dueño ve todo). Entrega el sistema completo con movimientos de ejemplo y el corte de un día probado.",
      },
    ],
  },
  {
    id: "contenido",
    nombre: "Contenido y redes sociales",
    prompts: [
      {
        titulo: "Calendario mensual de contenido",
        uso: "Un mes de publicaciones pensado para un negocio: temas, textos y horarios.",
        texto:
          "Actúa como el mejor estratega de contenido para negocios locales. Arma el calendario de un mes de publicaciones para el negocio que te describa: 3 a 5 publicaciones por semana repartidas entre enseñar algo útil de su giro, mostrar su trabajo real, vender sin atosigar (ofertas y testimonios) y conectar con su comunidad. Para cada publicación entrega: día y hora recomendados con el porqué, el texto completo listo para copiar, la idea de la foto o video y los hashtags del giro y de su ciudad. Nada de frases vacías: cada texto suena a ese negocio, no a plantilla. Entrega el calendario en una tabla clara por semanas.",
      },
      {
        titulo: "Guiones para reels y TikTok",
        uso: "Guiones cortos con gancho para grabar con el celular esta misma semana.",
        texto:
          "Actúa como guionista de video corto para negocios. Escribe 10 guiones de reels/TikTok para el negocio que te describa, cada uno con: el gancho de los primeros 2 segundos palabra por palabra, el desarrollo en frases cortas para decir a cámara, qué grabar en cada momento (planos sencillos con celular), el texto que va sobre el video y el llamado a la acción final (seguir, comentar o escribir por WhatsApp). Mezcla: 4 que enseñan, 3 que muestran el trabajo, 2 de venta y 1 de humor del giro. Lenguaje natural de su ciudad, cero frases de comercial barato.",
      },
      {
        titulo: "Textos de anuncios que venden",
        uso: "Copys para Facebook e Instagram Ads listos para lanzar la campaña.",
        texto:
          "Actúa como un redactor publicitario senior. Escribe los textos de una campaña de anuncios para el negocio y la oferta que te describa: 5 versiones del texto principal (cada una con un ángulo distinto: el problema, el precio, la prueba social, la urgencia real y la comparación honesta), 5 titulares cortos y la descripción; indica a qué público de su ciudad le habla cada versión y qué foto o video acompaña mejor a cada una. Nada de promesas falsas ni frases prohibidas por las políticas de anuncios. Entrega los textos listos para pegar en el administrador de anuncios.",
      },
    ],
  },
];

export function totalPrompts(): number {
  return CATEGORIAS_PROMPTS.reduce((n, c) => n + c.prompts.length, 0);
}
