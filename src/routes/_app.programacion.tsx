import { createFileRoute } from "@tanstack/react-router";
import { useCallback, useEffect, useState } from "react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { CalendarClock, CheckCircle2, AlertTriangle, Loader2, RefreshCw, XCircle, Home } from "lucide-react";
import { toast } from "sonner";
import { getSessionToken, isProductionModeClient } from "@/lib/production/session";
import { tableroFn, cancelPlannedPostFn } from "@/lib/api/planner.functions";
import type { Tablero, TableroItem } from "@/server/planner/tablero";

export const Route = createFileRoute("/_app/programacion")({ component: Programacion });

/**
 * [TABLERO DE PROGRAMACION — 2026-12-03]
 * Monitoreo de lo programado: lo que esta por salir (con sus
 * reintentos y vencidos a la vista), lo que ya salio y lo que
 * fallo con su causa. El usuario ve lo suyo; el admin ve todo.
 * Se refresca solo cada minuto.
 */

function fechaCorta(iso: string | null): string {
  if (!iso) return "—";
  return new Intl.DateTimeFormat("es-MX", {
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(iso));
}

function relativo(iso: string | null): string {
  if (!iso) return "";
  const ms = new Date(iso).getTime() - Date.now();
  const abs = Math.abs(ms);
  const min = Math.round(abs / 60_000);
  const paso = ms < 0;
  if (min < 1) return paso ? "recién vencido" : "ahora mismo";
  if (min < 60) return paso ? `vencido hace ${min} min` : `en ${min} min`;
  const h = Math.round(min / 60);
  if (h < 24) return paso ? `vencido hace ${h} h` : `en ${h} h`;
  const d = Math.round(h / 24);
  return paso ? `vencido hace ${d} d` : `en ${d} d`;
}

function Fila({ item, onCancel, cancelando }: { item: TableroItem; onCancel?: (id: string) => void; cancelando?: boolean }) {
  const vencido = item.estado === "programado" && item.fechaProgramada && new Date(item.fechaProgramada).getTime() < Date.now();
  return (
    <div className="flex gap-3 py-3 border-b border-border last:border-0">
      {item.mediaUrl ? (
        <img src={item.mediaUrl} alt="" className="w-12 h-12 rounded-md object-cover shrink-0" />
      ) : (
        <div className="w-12 h-12 rounded-md bg-muted shrink-0 flex items-center justify-center">
          <CalendarClock className="w-5 h-5 text-muted-foreground" />
        </div>
      )}
      <div className="min-w-0 flex-1">
        <p className="text-sm text-foreground line-clamp-2 [overflow-wrap:anywhere]">{item.copy}</p>
        <div className="flex flex-wrap items-center gap-1.5 mt-1.5">
          <Badge variant="secondary" className="text-[11px]">{item.dueno}</Badge>
          {item.esCasa && (
            <Badge variant="outline" className="text-[11px]">
              <Home className="w-3 h-3 mr-1" /> Casa{item.esAuto ? " · automático" : ""}
            </Badge>
          )}
          {item.nicho && <Badge variant="outline" className="text-[11px]">{item.nicho}</Badge>}
          {item.redes.map((r) => (
            <Badge key={r} variant="outline" className="text-[11px]">{r}</Badge>
          ))}
        </div>
        {item.estado === "programado" && (
          <p className={`text-xs mt-1.5 ${vencido ? "text-destructive font-medium" : "text-muted-foreground"}`}>
            Sale: {fechaCorta(item.fechaProgramada)} · {relativo(item.fechaProgramada)}
            {item.reintentos > 0 && (
              <> · reintento {item.reintentos} — próximo intento {fechaCorta(item.proximoIntento)}</>
            )}
          </p>
        )}
        {item.estado === "publicado" && (
          <p className="text-xs mt-1.5 text-muted-foreground">Publicado: {fechaCorta(item.fechaPublicacion)}</p>
        )}
        {item.estado === "error" && (
          <p className="text-xs mt-1.5 text-destructive [overflow-wrap:anywhere]">
            {item.error ?? "Error sin detalle guardado"}
            {item.reintentos > 0 && <> · tras {item.reintentos} reintento(s)</>}
          </p>
        )}
      </div>
      {item.estado === "programado" && item.mio && onCancel && (
        <Button variant="ghost" size="sm" className="shrink-0 text-muted-foreground" disabled={cancelando} onClick={() => onCancel(item.id)}>
          <XCircle className="w-4 h-4 mr-1" /> Cancelar
        </Button>
      )}
    </div>
  );
}

function Programacion() {
  const [tablero, setTablero] = useState<Tablero | null>(null);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [cancelandoId, setCancelandoId] = useState<string | null>(null);
  const [cliente, setCliente] = useState<string>("todos");

  const cargar = useCallback(async () => {
    const token = getSessionToken();
    if (!isProductionModeClient() || !token) {
      setError("El tablero necesita el modo producción con tu sesión iniciada.");
      setCargando(false);
      return;
    }
    try {
      const res = await tableroFn({ data: { token } });
      if (res.ok) {
        setTablero(res.tablero);
        setError(null);
      } else {
        setError(res.error);
      }
    } catch {
      setError("No se pudo leer el tablero. Reintenta en un momento.");
    }
    setCargando(false);
  }, []);

  useEffect(() => {
    cargar();
    const t = setInterval(cargar, 60_000);
    return () => clearInterval(t);
  }, [cargar]);

  const cancelar = useCallback(
    async (id: string) => {
      const token = getSessionToken();
      if (!token) return;
      setCancelandoId(id);
      try {
        const res = await cancelPlannedPostFn({ data: { token, postId: id } });
        if (res.ok) {
          toast.success("Publicación cancelada: no saldrá.");
          await cargar();
        } else {
          toast.error(res.error ?? "No se pudo cancelar");
        }
      } catch {
        toast.error("No se pudo cancelar. Reintenta.");
      }
      setCancelandoId(null);
    },
    [cargar],
  );

  // [POR CLIENTE — 2026-12-03] En vista de administrador el tablero se
  // filtra por cliente con una lista desplegable: cada cliente con su
  // programa, sin revolver las publicaciones de todos en un solo apartado.
  const clientes = tablero
    ? [...new Set([...tablero.porSalir, ...tablero.errores, ...tablero.publicados].map((i) => i.dueno).filter((d): d is string => !!d))].sort()
    : [];
  const delCliente = (items: TableroItem[]) =>
    cliente === "todos" ? items : items.filter((i) => i.dueno === cliente);
  const porSalir = tablero ? delCliente(tablero.porSalir) : [];
  const conErrores = tablero ? delCliente(tablero.errores) : [];
  const publicados = tablero ? delCliente(tablero.publicados) : [];

  return (
    <div className="mx-auto max-w-4xl px-4 py-6 space-y-5">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-foreground flex items-center gap-2">
            <CalendarClock className="w-5 h-5 text-primary" /> Programación
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            Todo lo que está por publicarse, lo que ya salió y lo que falló — con su causa. Nada se borra:
            aquí queda el registro y se refresca solo cada minuto.
          </p>
          {tablero?.esAdmin && (
            <Badge className="mt-2">Vista de administrador: ves las publicaciones de todas las cuentas y de la casa</Badge>
          )}
        </div>
        <Button variant="outline" size="sm" onClick={cargar} disabled={cargando} className="shrink-0">
          <RefreshCw className={`w-4 h-4 mr-1 ${cargando ? "animate-spin" : ""}`} /> Actualizar
        </Button>
      </div>

      {cargando && !tablero && (
        <Card className="p-8 flex items-center justify-center gap-2 text-muted-foreground">
          <Loader2 className="w-5 h-5 animate-spin" /> Leyendo la programación…
        </Card>
      )}
      {error && (
        <Card className="p-4 flex items-center gap-2 text-destructive text-sm">
          <AlertTriangle className="w-4 h-4 shrink-0" /> {error}
        </Card>
      )}

      {tablero && (
        <>
          {tablero.esAdmin && clientes.length > 1 && (
            <div className="flex items-center gap-2">
              <label htmlFor="filtro-cliente" className="text-sm font-medium text-foreground">Cliente:</label>
              <select
                id="filtro-cliente"
                value={cliente}
                onChange={(e) => setCliente(e.target.value)}
                className="h-9 rounded-md border bg-background px-2 text-sm"
              >
                <option value="todos">Todos los clientes</option>
                {clientes.map((c) => (
                  <option key={c} value={c}>{c}</option>
                ))}
              </select>
            </div>
          )}
          <Card className="p-4">
            <h2 className="font-semibold text-foreground flex items-center gap-2">
              <CalendarClock className="w-4 h-4 text-primary" /> Por salir ({porSalir.length})
            </h2>
            {porSalir.length === 0 ? (
              <p className="text-sm text-muted-foreground mt-2">Nada programado por salir. Lo que programes en la Cabina aparecerá aquí con su hora.</p>
            ) : (
              <div className="mt-1">
                {porSalir.map((item) => (
                  <Fila key={item.id} item={item} onCancel={cancelar} cancelando={cancelandoId === item.id} />
                ))}
              </div>
            )}
          </Card>

          <Card className="p-4">
            <h2 className="font-semibold text-foreground flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-destructive" /> Con errores ({conErrores.length})
            </h2>
            {conErrores.length === 0 ? (
              <p className="text-sm text-muted-foreground mt-2">Ninguna publicación en error. Si una falla tras sus reintentos, aquí saldrá con la causa.</p>
            ) : (
              <div className="mt-1">
                {conErrores.map((item) => (
                  <Fila key={item.id} item={item} />
                ))}
              </div>
            )}
          </Card>

          <Card className="p-4">
            <h2 className="font-semibold text-foreground flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-primary" /> Publicados — últimos 7 días ({publicados.length})
            </h2>
            {publicados.length === 0 ? (
              <p className="text-sm text-muted-foreground mt-2">Aún nada publicado en los últimos 7 días por esta vía. El detalle de alcance está en Métricas.</p>
            ) : (
              <div className="mt-1">
                {publicados.map((item) => (
                  <Fila key={item.id} item={item} />
                ))}
              </div>
            )}
          </Card>
        </>
      )}
    </div>
  );
}
