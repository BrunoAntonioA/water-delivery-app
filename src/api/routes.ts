import { supabase } from '../lib/supabase'
import { ALL_TIME, type DateRange } from '../lib/dateRange'
import { chunks, routeIdsInRange } from './routeRange'
import type {
  Client,
  OrderDetail,
  OrderStatus,
  Route,
  RouteDetail,
} from '../types/db'

// Sólo las columnas que consume la UI (ahorro de egress).
const ORDER_SELECT =
  'order:orders(*, client:clients(id, name, surname, phone), address:addresses(id, address, comuna, observation), items:order_items(id, product_id, quantity, unit_price, prepayment_id, product:products(id, name)))'

export interface RouteInput {
  name: string
  route_date: string
  driver: string
  driver_id: string | null
  notes: string
}

export interface Driver {
  id: string
  full_name: string | null
  email: string | null
  role: 'admin' | 'repartidor'
}

/**
 * Usuarios que pueden ir asignados a una ruta: los repartidores y también los
 * admins (un admin puede hacer reparto). Se listan los repartidores primero.
 */
export async function listDrivers(): Promise<Driver[]> {
  const { data, error } = await supabase
    .from('profiles')
    .select('id, full_name, email, role')
    .in('role', ['repartidor', 'admin'])
    .order('full_name', { ascending: true })
  if (error) throw error
  const rows = (data ?? []) as Driver[]
  return rows.sort((a, b) => {
    if (a.role !== b.role) return a.role === 'repartidor' ? -1 : 1
    return (a.full_name || a.email || '').localeCompare(
      b.full_name || b.email || ''
    )
  })
}

/** Etiqueta para el selector de repartidor (marca a los admins). */
export function driverLabel(d: Driver): string {
  const name = d.full_name || d.email || 'Sin nombre'
  return d.role === 'admin' ? `${name} (admin)` : name
}

export interface RouteSummary extends Route {
  stopCount: number
  orderCount: number // paradas que son pedidos
  deliveredCount: number // pedidos entregados
  paidCount: number // pedidos pagados
  pickupCount: number // paradas que son retiros
  pickupDoneCount: number // retiros recogidos
  notesCount: number // pedidos con nota u observación de entrega
  driverName: string | null
}

type DriverProfile = { full_name: string | null; email: string | null } | null

function driverNameOf(p: DriverProfile, fallback: string | null): string | null {
  return p?.full_name || p?.email || fallback
}

// Embed mínimo para las tarjetas de ruta: sólo lo necesario para los contadores.
const ROUTE_SUMMARY_SELECT =
  '*, stops:route_stops(id, order:orders(status, paid, notes, address:addresses(observation)), pickup:route_pickups(done)), driver_profile:profiles!driver_id(full_name, email)'

type RouteSummaryRow = Route & {
  stops: {
    id: string
    order: {
      status: OrderStatus
      paid: boolean
      notes: string | null
      address: { observation: string | null } | null
    } | null
    pickup: { done: boolean } | null
  }[]
  driver_profile: DriverProfile
}

function toRouteSummary(r: RouteSummaryRow): RouteSummary {
  const { stops, driver_profile, ...route } = r
  const list = stops ?? []
  // Los pedidos y los retiros se cuentan por separado.
  const deliveredCount = list.filter(
    (s) => s.order && s.order.status !== 'ordered'
  ).length
  const paidCount = list.filter((s) => s.order?.paid).length
  // Pedidos con nota u observación de entrega (para avisar en la lista).
  const notesCount = list.filter(
    (s) =>
      (s.order?.notes && s.order.notes.trim()) ||
      (s.order?.address?.observation && s.order.address.observation.trim())
  ).length
  return {
    ...route,
    stopCount: list.length,
    orderCount: list.filter((s) => s.order).length,
    deliveredCount,
    paidCount,
    pickupCount: list.filter((s) => s.pickup).length,
    pickupDoneCount: list.filter((s) => s.pickup?.done).length,
    notesCount,
    driverName: driverNameOf(driver_profile, route.driver),
  }
}

export async function listRoutes(): Promise<RouteSummary[]> {
  const { data, error } = await supabase
    .from('routes')
    .select(ROUTE_SUMMARY_SELECT)
    .order('route_date', { ascending: false })
  if (error) throw error
  return ((data ?? []) as RouteSummaryRow[]).map(toRouteSummary)
}

export interface RoutesPageResult {
  rows: RouteSummary[]
  total: number
}

/**
 * Rutas paginadas y filtradas por fecha EN EL SERVIDOR: sólo se descarga la
 * página visible (con sus paradas), no todas las rutas. Reduce mucho el egress.
 */
export async function listRoutesPage(opts: {
  from?: string
  to?: string
  limit: number
  offset: number
}): Promise<RoutesPageResult> {
  let q = supabase
    .from('routes')
    .select(ROUTE_SUMMARY_SELECT, { count: 'exact' })
    .order('route_date', { ascending: false })
  if (opts.from) q = q.gte('route_date', opts.from)
  if (opts.to) q = q.lte('route_date', opts.to)
  const { data, error, count } = await q.range(
    opts.offset,
    opts.offset + opts.limit - 1
  )
  if (error) throw error
  return {
    rows: ((data ?? []) as RouteSummaryRow[]).map(toRouteSummary),
    total: count ?? 0,
  }
}

/** Opción ligera de ruta ABIERTA para el selector "Agregar a ruta" de Pedidos. */
export interface OpenRouteOption {
  id: string
  name: string | null
  route_date: string
  driverName: string | null
}

/** Rutas abiertas (sin cerrar), sin embeds pesados: sólo para el selector. */
export async function listOpenRoutes(): Promise<OpenRouteOption[]> {
  const { data, error } = await supabase
    .from('routes')
    .select(
      'id, name, route_date, driver, driver_profile:profiles!driver_id(full_name, email)'
    )
    .is('closed_at', null)
    .order('route_date', { ascending: false })
  if (error) throw error
  type Row = {
    id: string
    name: string | null
    route_date: string
    driver: string | null
    driver_profile: DriverProfile
  }
  return ((data ?? []) as unknown as Row[]).map((r) => ({
    id: r.id,
    name: r.name,
    route_date: r.route_date,
    driverName: driverNameOf(r.driver_profile, r.driver),
  }))
}

export async function getRoute(id: string): Promise<RouteDetail> {
  const { data, error } = await supabase
    .from('routes')
    .select(
      `*, stops:route_stops(*, ${ORDER_SELECT}, pickup:route_pickups(*, client:clients(id, name, surname, phone))), loads:route_loads(*), driver_profile:profiles!driver_id(full_name, email)`
    )
    .eq('id', id)
    .single()
  if (error) throw error
  const { driver_profile, ...rest } = data as RouteDetail & {
    driver_profile: DriverProfile
  }
  const route = rest as RouteDetail
  route.driverName = driverNameOf(driver_profile, route.driver)
  // Ordenar las paradas por su posición.
  route.stops = [...route.stops].sort((a, b) => a.position - b.position)
  return route
}

export async function createRoute(input: RouteInput): Promise<string> {
  const { data, error } = await supabase
    .from('routes')
    .insert({
      name: input.name || null,
      route_date: input.route_date,
      driver: input.driver || null,
      driver_id: input.driver_id,
      notes: input.notes || null,
    })
    .select()
    .single()
  if (error) throw error
  return data.id as string
}

export async function updateRoute(
  id: string,
  input: RouteInput
): Promise<void> {
  const { error } = await supabase
    .from('routes')
    .update({
      name: input.name || null,
      route_date: input.route_date,
      driver: input.driver || null,
      driver_id: input.driver_id,
      notes: input.notes || null,
    })
    .eq('id', id)
  if (error) throw error
}

/** Asigna (o quita) el repartidor de una ruta. */
export async function setRouteDriver(
  id: string,
  driverId: string | null
): Promise<void> {
  const { error } = await supabase
    .from('routes')
    .update({ driver_id: driverId })
    .eq('id', id)
  if (error) throw error
}

export async function deleteRoute(id: string): Promise<void> {
  const { error } = await supabase.from('routes').delete().eq('id', id)
  if (error) throw error
}

export interface QuickSaleItem {
  product_id: string
  quantity: number
}

/**
 * Venta rápida: crea un pedido (sólo con un nombre, sin cliente registrado) con
 * los productos indicados y lo agrega a la ruta de inmediato. Usa una función
 * de la base de datos (RPC) para hacerlo en una sola operación segura.
 */
export async function addQuickSale(
  routeId: string,
  customerName: string,
  items: QuickSaleItem[]
): Promise<string> {
  const { data, error } = await supabase.rpc('add_quick_sale', {
    p_route_id: routeId,
    p_customer_name: customerName,
    p_items: items,
  })
  if (error) throw error
  return data as string
}

/** Agrega un pedido al final de la ruta. */
// Agrega el pedido al final de la ruta de forma ATÓMICA (función Postgres
// add_order_to_route): un advisory lock por ruta evita que dos usuarios
// concurrentes obtengan la misma posición.
export async function addOrderToRoute(
  routeId: string,
  orderId: string
): Promise<void> {
  const { error } = await supabase.rpc('add_order_to_route', {
    p_route_id: routeId,
    p_order_id: orderId,
  })
  if (error) throw error
}

export async function removeStop(stopId: string): Promise<void> {
  const { error } = await supabase.from('route_stops').delete().eq('id', stopId)
  if (error) throw error
}

/**
 * Cierra una ruta. Los pendientes (pedidos sin entregar / retiros sin recoger)
 * se mueven a `targetRouteId` si se indica; si no, se desasignan. Los entregados
 * quedan como historial en la ruta cerrada.
 */
export async function closeRoute(
  routeId: string,
  targetRouteId: string | null
): Promise<void> {
  const { error } = await supabase.rpc('close_route', {
    p_route_id: routeId,
    p_target_route_id: targetRouteId,
  })
  if (error) throw error
}

export interface RouteLoadInput {
  supply_id: string
  quantity: number
}

export type RouteLoadKind = 'inicial' | 'adicional' | 'ajuste'

export interface RouteLoadEvent {
  id: string
  route_id: string
  kind: RouteLoadKind
  items: { supply_id: string; quantity: number }[]
  created_at: string
}

/**
 * Historial de cargas de una ruta (más antiguas primero). Tolera que la tabla
 * aún no exista (migración no aplicada): devuelve [] en vez de romper la vista.
 */
export async function listRouteLoadEvents(
  routeId: string
): Promise<RouteLoadEvent[]> {
  const { data, error } = await supabase
    .from('route_load_events')
    .select('id, route_id, kind, items, created_at')
    .eq('route_id', routeId)
    .order('created_at', { ascending: true })
  if (error) {
    console.warn('No se pudo cargar el historial de cargas:', error.message)
    return []
  }
  return (data ?? []) as RouteLoadEvent[]
}

/**
 * Guarda la carga de la ruta (por insumo, reemplaza el total anterior) y marca
 * la carga como confirmada. Si se pasa `event`, además registra esa acción en el
 * historial (`route_load_events`) con lo cargado en ESE momento.
 */
export async function saveRouteLoads(
  routeId: string,
  items: RouteLoadInput[],
  event?: { kind: RouteLoadKind; items: RouteLoadInput[] }
): Promise<void> {
  // Reemplazo de carga + confirmar ruta + registrar historial, todo ATÓMICO
  // (función Postgres save_route_loads): con usuarios concurrentes no queda la
  // carga a medias ni la ruta sin confirmar. El historial es best-effort dentro
  // de la función (si la tabla no existe, no rompe el guardado).
  const eventItems = (event?.items ?? []).filter(
    (it) => it.supply_id && it.quantity > 0
  )
  const { error } = await supabase.rpc('save_route_loads', {
    p_route_id: routeId,
    p_items: items,
    p_event_kind: event?.kind ?? null,
    p_event_items: event && eventItems.length > 0 ? eventItems : null,
  })
  if (error) throw error
}

export interface RouteLoadRow {
  supply_id: string
  quantity: number
  route_date: string
  driver_id: string | null
}

/**
 * Cargas de ruta (carga inicial de insumos), con la fecha y el repartidor de su
 * ruta. Sirve para el "Movimientos de insumos" del Resumen de entregas (columna
 * Carga). Con rango, sólo las de rutas de esas fechas (filtrado en el servidor);
 * el filtro por repartidor se aplica en el cliente.
 */
export async function listRouteLoads(
  range: DateRange = ALL_TIME
): Promise<RouteLoadRow[]> {
  type Row = {
    supply_id: string
    quantity: number
    route:
      | { route_date: string; driver_id: string | null }
      | { route_date: string; driver_id: string | null }[]
      | null
  }
  const hasRange = Boolean(range.from || range.to)
  // Con rango: sólo las rutas de esas fechas (en tandas de ids).
  const idChunks = hasRange ? chunks(await routeIdsInRange(range)) : [null]
  // Se pagina con .range(): Supabase corta en 1000 filas y las cargas superan
  // ese número, así que la columna "Carga" del resumen quedaría corta.
  const PAGE = 1000
  const all: RouteLoadRow[] = []
  for (const ids of idChunks) {
    for (let from = 0; ; from += PAGE) {
      let q = supabase
        .from('route_loads')
        .select('supply_id, quantity, route:routes!inner(route_date, driver_id)')
      if (ids) q = q.in('route_id', ids)
      const { data, error } = await q
        .order('id', { ascending: true })
        .range(from, from + PAGE - 1)
      if (error) throw error
      const batch = ((data ?? []) as unknown as Row[]).map((r) => {
        const route = Array.isArray(r.route) ? r.route[0] : r.route
        return {
          supply_id: r.supply_id,
          quantity: r.quantity,
          route_date: route?.route_date ?? '',
          driver_id: route?.driver_id ?? null,
        }
      })
      all.push(...batch)
      if (batch.length < PAGE) break
    }
  }
  return all
}

// --- Retiros de insumos (pickups): son paradas de la ruta como una venta rápida ---

export interface PickupItemInput {
  supply_id: string
  quantity: number
}

/** Crea un retiro (con nombre, dirección e insumos) como una parada de la ruta. */
export async function addRoutePickup(
  routeId: string,
  customerName: string,
  address: string,
  items: PickupItemInput[],
  clientId: string | null
): Promise<string> {
  const { data, error } = await supabase.rpc('add_route_pickup', {
    p_route_id: routeId,
    p_customer_name: customerName,
    p_address: address,
    p_items: items,
    p_client_id: clientId,
  })
  if (error) throw error
  return data as string
}

/** Edita los datos de un retiro (nombre, dirección, insumos y cliente). */
export async function updateRoutePickup(
  id: string,
  input: {
    customerName: string
    address: string
    items: PickupItemInput[]
    clientId: string | null
  }
): Promise<void> {
  const { data, error } = await supabase
    .from('route_pickups')
    .update({
      customer_name: input.customerName.trim() || null,
      address: input.address.trim() || null,
      items: input.items,
      client_id: input.clientId,
    })
    .eq('id', id)
    .select('id')
  if (error) throw error
  // Igual que al borrar: si el RLS lo impide no hay error, pero no cambia nada.
  if (!data?.length) {
    throw new Error('No se pudo editar el retiro (ya no existe o no tienes permiso).')
  }
}

/** Elimina un retiro DEFINITIVAMENTE (y su parada, por el on delete cascade). */
export async function deleteRoutePickup(id: string): Promise<void> {
  // .select() devuelve lo borrado: si el RLS lo impide, el delete no da error
  // pero no borra nada, y así se detecta en vez de fallar en silencio.
  const { data, error } = await supabase
    .from('route_pickups')
    .delete()
    .eq('id', id)
    .select('id')
  if (error) throw error
  if (!data?.length) {
    throw new Error('No se pudo eliminar el retiro (ya no existe o no tienes permiso).')
  }
}

/**
 * Quita un retiro de su ruta SIN eliminarlo: borra su parada y lo deja
 * PENDIENTE (route_id null, done false) para poder reasignarlo a otra ruta.
 */
export async function unassignRoutePickup(pickupId: string): Promise<void> {
  const { error: stopErr } = await supabase
    .from('route_stops')
    .delete()
    .eq('pickup_id', pickupId)
  if (stopErr) throw stopErr
  const { error } = await supabase
    .from('route_pickups')
    .update({ route_id: null, done: false })
    .eq('id', pickupId)
  if (error) throw error
}

export interface PendingPickup {
  id: string
  customer_name: string | null
  address: string | null
  items: { supply_id: string; quantity: number }[]
  client: Client | null
}

/** Retiros PENDIENTES: los que no están asignados a ninguna ruta (sin parada). */
export async function listPendingPickups(): Promise<PendingPickup[]> {
  const { data: stops, error: stopsErr } = await supabase
    .from('route_stops')
    .select('pickup_id')
    .not('pickup_id', 'is', null)
  if (stopsErr) throw stopsErr
  const assigned = new Set((stops ?? []).map((s) => s.pickup_id as string))

  const { data, error } = await supabase
    .from('route_pickups')
    .select('id, customer_name, address, items, client:clients(*)')
    .order('created_at', { ascending: false })
  if (error) throw error
  type Row = Omit<PendingPickup, 'client'> & {
    client: Client | Client[] | null
  }
  return ((data ?? []) as unknown as Row[])
    .filter((p) => !assigned.has(p.id))
    .map((p) => ({
      ...p,
      client: Array.isArray(p.client) ? (p.client[0] ?? null) : p.client,
    }))
}

/** Asigna un retiro pendiente a una ruta (crea su parada al final). */
export async function addPickupToRoute(
  routeId: string,
  pickupId: string
): Promise<void> {
  const { count, error: countError } = await supabase
    .from('route_stops')
    .select('id', { count: 'exact', head: true })
    .eq('route_id', routeId)
  if (countError) throw countError

  const { error: stopErr } = await supabase.from('route_stops').insert({
    route_id: routeId,
    pickup_id: pickupId,
    position: count ?? 0,
  })
  if (stopErr) throw stopErr

  const { error } = await supabase
    .from('route_pickups')
    .update({ route_id: routeId })
    .eq('id', pickupId)
  if (error) throw error
}

export async function setRoutePickupDone(
  id: string,
  done: boolean
): Promise<void> {
  const { error } = await supabase
    .from('route_pickups')
    .update({ done })
    .eq('id', id)
  if (error) throw error
}

/** Persiste el nuevo orden de las paradas (una actualización por parada). */
export async function reorderStops(
  orderedStopIds: string[]
): Promise<void> {
  const results = await Promise.all(
    orderedStopIds.map((id, index) =>
      supabase.from('route_stops').update({ position: index }).eq('id', id)
    )
  )
  const failed = results.find((r) => r.error)
  if (failed?.error) throw failed.error
}

/** Pedidos que aún no están asignados a ninguna ruta. */
export async function listAssignableOrders(): Promise<OrderDetail[]> {
  // Los ids de pedidos asignables (sin entregar y sin ruta) los calcula el
  // servidor: así no se topa con el límite de 1000 filas que tenía traer todas
  // las paradas + todos los pedidos al navegador (por eso se colaban pedidos ya
  // asignados), y se baja mucho menos egress.
  const { data: idRows, error } = await supabase.rpc('assignable_order_ids')
  if (error) throw error
  const ids = ((idRows ?? []) as { id: string }[]).map((r) => r.id)
  if (ids.length === 0) return []

  const { data, error: e2 } = await supabase
    .from('orders')
    .select(
      '*, client:clients(id, name, surname, phone), address:addresses(id, address, comuna, observation), items:order_items(id, product_id, quantity, unit_price, prepayment_id, product:products(id, name))'
    )
    .in('id', ids)
  if (e2) throw e2

  // `in` no conserva el orden: se reordena según los ids que devolvió la función.
  const byId = new Map((data as OrderDetail[]).map((o) => [o.id, o]))
  return ids.map((id) => byId.get(id)).filter(Boolean) as OrderDetail[]
}
