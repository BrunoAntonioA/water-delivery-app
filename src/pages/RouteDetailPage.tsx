import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core'
import {
  SortableContext,
  arrayMove,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { createContext, useContext, useEffect, useMemo, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import {
  addOrderToRoute,
  addPickupToRoute,
  addQuickSale,
  addRoutePickup,
  deleteRoutePickup,
  updateRoutePickup,
  getRoute,
  listAssignableOrders,
  listPendingPickups,
  removeStop,
  reorderStops,
  setRoutePickupDone,
  unassignRoutePickup,
  type PendingPickup,
} from '../api/routes'
import { listProducts } from '../api/products'
import { listSupplies } from '../api/supplies'
import { addClientAddress, listClients } from '../api/clients'
import { ClientCombobox } from '../components/ClientCombobox'
import type {
  ClientWithAddresses,
  OrderDetail,
  RouteDetail,
  RouteStopWithOrder,
} from '../types/db'
import { useAuth } from '../lib/auth'
import { useIsMobile } from '../lib/useIsMobile'
import {
  formatDateOnly,
  formatDatePart,
  formatMoney,
  formatTimePart,
} from '../lib/format'
import {
  orderClientName,
  orderPaymentList,
  returnedSuppliesText,
} from '../lib/order'
import { OrderItemsList } from '../components/OrderItems'
import { NoteButton, NoteInline } from '../components/NoteButton'
import { invalidateOrdersAndRoutes } from '../lib/queryInvalidation'
import { Modal } from '../components/Modal'
import { ClearFormButton } from '../components/ClearFormButton'
import { clearDraft, loadDraft, useFormDraft } from '../lib/formDraft'
import { OrderActions } from '../components/OrderActions'
import { PaidBadge, PAYMENT_LABELS, StatusBadge } from '../components/StatusBadge'
import {
  Button,
  CallButton,
  Card,
  CopyButton,
  EmptyState,
  Label,
  MapButton,
  NumberInput,
  Spinner,
  TextInput,
} from '../components/ui'

// Datos/acciones extra para pintar las paradas de tipo "retiro" sin pasar props
// por todas las capas de fila/tarjeta.
const StopExtrasContext = createContext<{
  supplyName: Map<string, string>
  onPickupDone: (pickupId: string, done: boolean) => void
  // true = sólo lectura (p. ej. repartidor en una ruta cerrada): sin acciones.
  readOnly: boolean
}>({ supplyName: new Map(), onPickupDone: () => {}, readOnly: false })

/** Texto de los insumos de un retiro: "3× Bidón 20L, 2× ...". */
// Borradores de "Venta rápida" y "Agregar retiro", uno por ruta (ver
// lib/formDraft). Las claves van siempre en este orden.
interface QuickSaleForm {
  name: string
  items: { product_id: string; quantity: number }[]
}
const EMPTY_QUICK_SALE: QuickSaleForm = {
  name: '',
  items: [{ product_id: '', quantity: 1 }],
}

/** Valor del selector de dirección del retiro para "agregar una dirección nueva". */
const NEW_ADDRESS = '__new__'
/**
 * Al EDITAR un retiro cuya dirección guardada no es ninguna de las del cliente
 * (se escribió a mano o la dirección cambió): se conserva tal cual (`address`).
 */
const KEEP_ADDRESS = '__keep__'

interface PickupForm {
  clientId: string
  name: string
  /** Texto de la dirección cuando NO hay cliente elegido (campo libre). */
  address: string
  /**
   * Con cliente: id de una de sus direcciones, NEW_ADDRESS, KEEP_ADDRESS (la
   * dirección actual del retiro, en `address`) o '' (sin dirección).
   */
  addressId?: string
  newAddress?: string
  newComuna?: string
  items: { supply_id: string; quantity: number }[]
}
const EMPTY_PICKUP: PickupForm = {
  clientId: '',
  name: '',
  address: '',
  addressId: '',
  newAddress: '',
  newComuna: '',
  items: [{ supply_id: '', quantity: 1 }],
}

function addressText(a: { address: string; comuna: string | null }): string {
  return [a.address, a.comuna].filter(Boolean).join(', ')
}

function pickupItemsText(
  pickup: { items: { supply_id: string; quantity: number }[] },
  supplyName: Map<string, string>
): string {
  if (!pickup.items?.length) return '—'
  return pickup.items
    .map((it) => `${it.quantity}× ${supplyName.get(it.supply_id) ?? 'Insumo'}`)
    .join(', ')
}

/**
 * Instrucciones de entrega de un pedido: la NOTA del pedido (order.notes) y la
 * OBSERVACIÓN de la dirección (address.observation). Se muestran juntas en la
 * ruta para que el repartidor las lea sin abrir el pedido.
 */
function orderNoteParts(order: OrderDetail | null): { note: string; obs: string } {
  return {
    note: order?.notes?.trim() || '',
    obs: order?.address?.observation?.trim() || '',
  }
}

function stopAddress(stop: RouteStopWithOrder): string {
  if (stop.pickup) return stop.pickup.address || '—'
  const a = stop.order?.address
  if (!a) return '—'
  return [a.address, a.comuna].filter(Boolean).join(', ')
}

// Un pedido está "pendiente de entrega" si aún está en estado Pedido (o no
// tiene pedido asociado). Ya fue entregado si está Entregado o Pagado.
function isPending(stop: RouteStopWithOrder): boolean {
  if (stop.pickup) return !stop.pickup.done
  return !stop.order || stop.order.status === 'ordered'
}

/** Nombre para mostrar de una parada (cliente o nombre del retiro/venta). */
function stopTitle(stop: RouteStopWithOrder): string {
  if (stop.pickup) return stop.pickup.customer_name || 'Retiro'
  return stop.order ? orderClientName(stop.order) : 'Parada'
}

/**
 * Arma el enlace de Google Maps con varias paradas en orden (ruta con
 * navegación). El origen queda vacío → Maps usa la ubicación actual. La última
 * dirección es el destino; las anteriores, waypoints. Devuelve null si no hay
 * direcciones válidas.
 */
function googleMapsRouteUrl(addresses: string[]): string | null {
  const enc = addresses
    .filter((a) => a && a !== '—')
    .map((a) => encodeURIComponent(a))
  if (enc.length === 0) return null
  const destination = enc[enc.length - 1]
  const waypoints = enc.slice(0, -1).join('|')
  let url = `https://www.google.com/maps/dir/?api=1&travelmode=driving&destination=${destination}`
  if (waypoints) url += `&waypoints=${waypoints}`
  return url
}

export default function RouteDetailPage() {
  const { id = '' } = useParams()
  const qc = useQueryClient()
  const { profile } = useAuth()
  const isRepartidor = profile?.role === 'repartidor'
  const canManage = !isRepartidor // el repartidor sólo reordena y entrega
  const isMobile = useIsMobile()

  const { data: route, isLoading } = useQuery({
    queryKey: ['route', id],
    queryFn: () => getRoute(id),
    enabled: Boolean(id),
  })

  const { data: assignable } = useQuery({
    queryKey: ['assignable-orders'],
    queryFn: listAssignableOrders,
    enabled: canManage,
  })

  const { data: pendingPickups } = useQuery({
    queryKey: ['pending-pickups'],
    queryFn: listPendingPickups,
    enabled: canManage,
  })

  const { data: products } = useQuery({
    queryKey: ['products'],
    queryFn: listProducts,
  })
  const { data: supplies } = useQuery({
    queryKey: ['supplies'],
    queryFn: listSupplies,
  })
  const { data: clients } = useQuery({
    queryKey: ['clients'],
    queryFn: listClients,
  })
  const productMap = useMemo(() => {
    const m = new Map<string, number>()
    products?.forEach((p) => m.set(p.id, p.price))
    return m
  }, [products])
  const supplyName = useMemo(() => {
    const m = new Map<string, string>()
    supplies?.forEach((s) => m.set(s.id, s.name))
    return m
  }, [supplies])

  // Retiro rápido (parada de la ruta: cliente opcional + nombre + dirección + insumos).
  const [pickupOpen, setPickupOpen] = useState(false)
  // Retiro pendiente en edición (null = agregando uno nuevo a esta ruta) y sus
  // datos originales (para detectar cambios y guardar el borrador).
  const [pickupEditId, setPickupEditId] = useState<string | null>(null)
  const [pickupBaseline, setPickupBaseline] = useState<PickupForm>(EMPTY_PICKUP)
  const [pickupClientId, setPickupClientId] = useState('')
  const [pickupName, setPickupName] = useState('')
  const [pickupAddress, setPickupAddress] = useState('')
  const [pickupAddressId, setPickupAddressId] = useState('')
  const [pickupNewAddress, setPickupNewAddress] = useState('')
  const [pickupNewComuna, setPickupNewComuna] = useState('')
  const [pickupItems, setPickupItems] = useState<
    { supply_id: string; quantity: number }[]
  >([{ supply_id: '', quantity: 1 }])
  const pickupClient = pickupClientId
    ? clients?.find((cl) => cl.id === pickupClientId)
    : undefined
  const pickupClientAddresses = pickupClient?.addresses ?? []
  const pickupItemsValid =
    pickupItems.filter((it) => it.supply_id && it.quantity > 0).length > 0
  // "Nueva dirección" exige escribirla (si no, no hay nada que guardar al cliente).
  const pickupValid =
    pickupItemsValid &&
    !(pickupClient && pickupAddressId === NEW_ADDRESS && !pickupNewAddress.trim())

  // Un borrador para "agregar" (por ruta) y otro para "editar" (por retiro).
  const pickupDraftKey = pickupEditId ? 'retiro-editar' : `retiro:${id}`
  useFormDraft(
    pickupDraftKey,
    pickupOpen ? (pickupEditId ?? 'new') : null,
    {
      clientId: pickupClientId,
      name: pickupName,
      address: pickupAddress,
      addressId: pickupAddressId,
      newAddress: pickupNewAddress,
      newComuna: pickupNewComuna,
      items: pickupItems,
    } satisfies PickupForm,
    pickupBaseline
  )

  function fillPickupForm(f: PickupForm) {
    setPickupClientId(f.clientId)
    setPickupName(f.name)
    setPickupAddress(f.address)
    setPickupAddressId(f.addressId ?? '')
    setPickupNewAddress(f.newAddress ?? '')
    setPickupNewComuna(f.newComuna ?? '')
    setPickupItems(f.items)
  }

  // Al abrir se restaura el borrador si se cerró sin guardar (lib/formDraft).
  function openPickup() {
    addPickupMutation.reset()
    setPickupEditId(null)
    setPickupBaseline(EMPTY_PICKUP)
    fillPickupForm(loadDraft<PickupForm>(`retiro:${id}`, 'new') ?? EMPTY_PICKUP)
    setPickupOpen(true)
  }

  // Editar un retiro pendiente: el formulario reemplaza a la lista de
  // pendientes y, al guardar o cancelar, se vuelve a ella.
  function openEditPickup(p: PendingPickup) {
    const clientId = p.client?.id ?? ''
    const clientAddresses =
      clients?.find((cl) => cl.id === clientId)?.addresses ?? []
    const address = p.address ?? ''
    const match = clientAddresses.find((a) => addressText(a) === address.trim())
    const original: PickupForm = {
      clientId,
      name: p.customer_name ?? '',
      address,
      addressId: !clientId
        ? ''
        : match
          ? match.id
          : address.trim()
            ? KEEP_ADDRESS
            : '',
      newAddress: '',
      newComuna: '',
      items: p.items?.length
        ? p.items.map((it) => ({ supply_id: it.supply_id, quantity: it.quantity }))
        : [{ supply_id: '', quantity: 1 }],
    }
    addPickupMutation.reset()
    setPickupEditId(p.id)
    setPickupBaseline(original)
    fillPickupForm(loadDraft<PickupForm>('retiro-editar', p.id) ?? original)
    setPendingPickupsOpen(false)
    setPickupOpen(true)
  }

  function closePickup() {
    setPickupOpen(false)
    if (pickupEditId) setPendingPickupsOpen(true)
  }

  // Al elegir un cliente, prellenamos el nombre y preseleccionamos su primera
  // dirección (o "Nueva dirección" si no tiene ninguna).
  function choosePickupClient(clientId: string) {
    setPickupClientId(clientId)
    setPickupNewAddress('')
    setPickupNewComuna('')
    const c = clients?.find((cl) => cl.id === clientId)
    if (c) {
      setPickupName(`${c.name} ${c.surname}`.trim())
      setPickupAddressId(c.addresses?.[0]?.id ?? NEW_ADDRESS)
    } else {
      setPickupAddressId('')
    }
  }

  // Copia local de las paradas para reordenar de forma instantánea (optimista).
  const [items, setItems] = useState<RouteStopWithOrder[]>([])
  useEffect(() => {
    if (route?.stops) setItems(route.stops)
  }, [route?.stops])

  const [addOpen, setAddOpen] = useState(false)
  const [pendingPickupsOpen, setPendingPickupsOpen] = useState(false)

  // Navegar en Google Maps: selección de hasta 10 paradas para abrir la ruta.
  const MAX_MAPS_STOPS = 10
  const [mapsOpen, setMapsOpen] = useState(false)
  const [selectedMapStops, setSelectedMapStops] = useState<Set<string>>(
    new Set()
  )
  function openMapsModal() {
    setSelectedMapStops(new Set())
    setMapsOpen(true)
  }
  function toggleMapStop(id: string) {
    setSelectedMapStops((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else if (next.size < MAX_MAPS_STOPS) next.add(id)
      return next
    })
  }

  // Venta rápida (sólo nombre + productos).
  const [quickOpen, setQuickOpen] = useState(false)
  const [quickName, setQuickName] = useState('')
  const [quickItems, setQuickItems] = useState<
    { product_id: string; quantity: number }[]
  >([{ product_id: '', quantity: 1 }])
  const quickTotal = quickItems.reduce(
    (s, it) => s + it.quantity * (productMap.get(it.product_id) ?? 0),
    0
  )
  const quickValid =
    quickItems.filter((it) => it.product_id && it.quantity > 0).length > 0
  const canQuickSave = Boolean(quickName.trim() && quickValid)
  const quickDraftKey = `venta-rapida:${id}`
  const quickDirty = useFormDraft(
    quickDraftKey,
    quickOpen ? 'new' : null,
    { name: quickName, items: quickItems } satisfies QuickSaleForm,
    EMPTY_QUICK_SALE
  )
  function applyQuickSale(f: QuickSaleForm) {
    setQuickName(f.name)
    setQuickItems(f.items)
  }

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    })
  )

  // Cubre el detalle de la ruta Y las vistas de pedidos (un cambio en un pedido
  // de la ruta debe reflejarse también en Pedidos/reportes al entrar).
  const invalidateRoute = () => invalidateOrdersAndRoutes(qc)

  const reorderMutation = useMutation({
    mutationFn: (orderedIds: string[]) => reorderStops(orderedIds),
    onError: () => invalidateRoute(), // revertir al estado real si falla
  })

  const addMutation = useMutation({
    mutationFn: (orderId: string) => addOrderToRoute(id, orderId),
    onSuccess: invalidateRoute,
  })

  const removeMutation = useMutation({
    mutationFn: (stopId: string) => removeStop(stopId),
    onSuccess: invalidateRoute,
  })

  const addPickupMutation = useMutation({
    mutationFn: async () => {
      let address = pickupAddress.trim()
      if (pickupClient) {
        if (pickupAddressId === NEW_ADDRESS) {
          // La dirección nueva queda guardada en la ficha del cliente.
          const created = await addClientAddress(pickupClient.id, {
            address: pickupNewAddress,
            comuna: pickupNewComuna,
          })
          // Se agrega al caché y se deja seleccionada: si el retiro falla y se
          // reintenta, no se vuelve a crear la misma dirección.
          qc.setQueryData<ClientWithAddresses[]>(['clients'], (old) =>
            old?.map((cl) =>
              cl.id === pickupClient.id
                ? { ...cl, addresses: [...(cl.addresses ?? []), created] }
                : cl
            )
          )
          qc.invalidateQueries({ queryKey: ['clients'] })
          setPickupAddressId(created.id)
          setPickupNewAddress('')
          setPickupNewComuna('')
          address = addressText(created)
        } else if (pickupAddressId !== KEEP_ADDRESS) {
          const a = pickupClientAddresses.find((x) => x.id === pickupAddressId)
          address = a ? addressText(a) : ''
        }
      }
      const items = pickupItems
        .filter((it) => it.supply_id && it.quantity > 0)
        .map((it) => ({
          supply_id: it.supply_id,
          quantity: Math.max(1, Math.trunc(it.quantity) || 1),
        }))
      if (pickupEditId) {
        await updateRoutePickup(pickupEditId, {
          customerName: pickupName,
          address,
          items,
          clientId: pickupClientId || null,
        })
        return
      }
      await addRoutePickup(
        id,
        pickupName.trim(),
        address,
        items,
        pickupClientId || null
      )
    },
    onSuccess: () => {
      clearDraft(pickupDraftKey)
      if (pickupEditId) {
        qc.invalidateQueries({ queryKey: ['pending-pickups'] })
        closePickup() // vuelve a la lista de retiros pendientes
      } else {
        invalidateRoute()
        setPickupOpen(false)
      }
    },
  })

  // "Quitar de la ruta" un retiro NO lo elimina: lo deja pendiente para
  // reasignarlo a otra ruta más tarde.
  const removePickupMutation = useMutation({
    mutationFn: (pickupId: string) => unassignRoutePickup(pickupId),
    onSuccess: invalidateRoute,
  })

  // Eliminar DEFINITIVAMENTE un retiro pendiente (desde "Retiros pendientes").
  const deletePickupMutation = useMutation({
    mutationFn: (pickupId: string) => deleteRoutePickup(pickupId),
    onSettled: () => qc.invalidateQueries({ queryKey: ['pending-pickups'] }),
  })

  // Agregar un retiro PENDIENTE (ya existente) a esta ruta.
  const addExistingPickupMutation = useMutation({
    mutationFn: (pickupId: string) => addPickupToRoute(id, pickupId),
    onSuccess: invalidateRoute,
  })

  const pickupDoneMutation = useMutation({
    mutationFn: ({ pickupId, done }: { pickupId: string; done: boolean }) =>
      setRoutePickupDone(pickupId, done),
    onSuccess: invalidateRoute,
  })

  const quickSaleMutation = useMutation({
    mutationFn: () =>
      addQuickSale(
        id,
        quickName.trim(),
        quickItems.filter((it) => it.product_id && it.quantity > 0)
      ),
    onSuccess: async (newOrderId) => {
      clearDraft(quickDraftKey)
      setQuickOpen(false)
      // La venta rápida se agrega al final. Traemos las paradas, reubicamos la
      // nueva al inicio de "Por entregar" y PERSISTIMOS ese orden antes de
      // refrescar, para que la lista la muestre primera al recargar.
      const fresh = await getRoute(id)
      const freshPending = fresh.stops.filter(isPending)
      const freshDone = fresh.stops.filter((s) => !isPending(s))
      const newStop = freshPending.find((s) => s.order?.id === newOrderId)
      if (newStop) {
        const rest = freshPending.filter((s) => s.id !== newStop.id)
        const ordered = [newStop, ...rest, ...freshDone]
        await reorderStops(ordered.map((s) => s.id))
      }
      invalidateRoute()
    },
  })

  // Al abrir se restaura el borrador si se cerró sin guardar (lib/formDraft).
  function openQuick() {
    applyQuickSale(
      loadDraft<QuickSaleForm>(quickDraftKey, 'new') ?? EMPTY_QUICK_SALE
    )
    setQuickOpen(true)
  }

  function updateQuickItem(i: number, patch: Partial<{ product_id: string; quantity: number }>) {
    setQuickItems((list) =>
      list.map((it, idx) => (idx === i ? { ...it, ...patch } : it))
    )
  }

  const pending = items.filter(isPending)
  const done = items.filter((s) => !isPending(s))


  // Al repartidor se le ocultan los pedidos hasta registrar la carga inicial.
  const loadBlocked = isRepartidor && !route?.load_confirmed
  // Ruta cerrada: el repartidor la ve en sólo lectura (sin ninguna acción). El
  // admin sí puede seguir gestionándola.
  const readOnly = isRepartidor && Boolean(route?.closed_at)

  function onDragEnd(event: DragEndEvent) {
    const { active, over } = event
    if (!over || active.id === over.id) return
    const oldIndex = pending.findIndex((s) => s.id === active.id)
    const newIndex = pending.findIndex((s) => s.id === over.id)
    if (oldIndex < 0 || newIndex < 0) return
    const newPending = arrayMove(pending, oldIndex, newIndex)
    // Guardamos el orden completo: primero las pendientes, luego las entregadas.
    // Renumeramos position para que coincida con el orden mostrado.
    const next = [...newPending, ...done].map((s, i) => ({ ...s, position: i }))
    setItems(next)
    // Optimista también en el CACHÉ de la ruta (no sólo en el estado local): así
    // el nuevo orden se persiste en IndexedDB y sobrevive a la recarga que hace
    // el teléfono, sin ninguna consulta extra. Si el guardado falla, onError
    // vuelve a traer el estado real desde la BD.
    qc.setQueryData<RouteDetail>(['route', id], (old) =>
      old ? { ...old, stops: next } : old
    )
    reorderMutation.mutate(next.map((s) => s.id))
  }

  if (isLoading) return <Spinner />
  if (!route)
    return (
      <EmptyState>
        No se encontró la ruta.{' '}
        <Link to="/rutas" className="text-sky-600 hover:underline">
          Volver
        </Link>
      </EmptyState>
    )

  return (
    <div>
      <Link
        to="/rutas"
        className="mb-4 inline-block text-sm text-sky-600 hover:underline"
      >
        ← Volver a rutas
      </Link>

      <div className="mb-6 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">
            {route.name || 'Ruta sin nombre'}
          </h1>
          <p className="flex items-center gap-2 text-sm text-slate-500">
            <span aria-hidden>📅</span>
            <span className="first-letter:uppercase">
              {formatDateOnly(route.route_date)}
            </span>
          </p>
          <p className="flex items-center gap-2 text-sm text-slate-500">
            <span aria-hidden>🚚</span>
            <span>{route.driverName || 'Sin repartidor'}</span>
          </p>
          {route.closed_at && (
            <p className="mt-1 flex items-center gap-2 text-sm font-medium text-slate-600">
              <span className="rounded-full bg-slate-700 px-2 py-0.5 text-xs font-semibold text-white">
                Cerrada
              </span>
            </p>
          )}
          {route.notes && (
            <p className="mt-1 text-sm italic text-slate-500">
              “{route.notes}”
            </p>
          )}
        </div>
        <div className="flex w-full flex-wrap gap-2 sm:w-auto sm:shrink-0">
          {/* Acciones secundarias (blancas) primero; los CTA de color al final. */}
          <Link to={`/rutas/${id}/carga`} className="flex-1 sm:flex-none">
            <Button variant="secondary" className="w-full">
              🛒 Ver carga
            </Button>
          </Link>
          {!loadBlocked && pending.length > 0 && (
            <Button
              variant="secondary"
              onClick={openMapsModal}
              className="flex-1 sm:flex-none"
            >
              🧭 Navegar
            </Button>
          )}
          {!loadBlocked && !readOnly && (
            <Button
              variant="secondary"
              onClick={openPickup}
              className="flex-1 sm:flex-none"
            >
              🔄 Retiro
            </Button>
          )}
          {!loadBlocked &&
            !readOnly &&
            canManage &&
            (pendingPickups?.length ?? 0) > 0 && (
              <Button
                variant="secondary"
                onClick={() => setPendingPickupsOpen(true)}
                className="flex-1 sm:flex-none"
              >
                📋 Retiros pendientes
                <span className="ml-0.5 rounded-full bg-slate-200 px-1.5 py-0.5 text-xs font-semibold text-slate-700">
                  {pendingPickups?.length ?? 0}
                </span>
              </Button>
            )}
          {!loadBlocked && !readOnly && (
            <Button
              variant="success"
              onClick={openQuick}
              className="flex-1 sm:flex-none"
            >
              ⚡ Venta rápida
            </Button>
          )}
          {canManage && (
            <Button
              onClick={() => setAddOpen(true)}
              className="flex-1 sm:flex-none"
            >
              + Agregar pedido
            </Button>
          )}
        </div>
      </div>

      {loadBlocked ? (
        <Card className="flex flex-col items-start gap-3 p-4">
          <p className="text-sm text-slate-600">
            🔒 Registra la carga inicial de la ruta para ver los pedidos.
          </p>
          <Link to={`/rutas/${id}/carga`}>
            <Button>Registrar carga</Button>
          </Link>
        </Card>
      ) : items.length === 0 ? (
        <EmptyState>
          {canManage
            ? 'Esta ruta no tiene pedidos. Agrega el primero con “Agregar pedido”.'
            : 'Esta ruta no tiene pedidos asignados todavía.'}
        </EmptyState>
      ) : (
        <StopExtrasContext.Provider
          value={{
            supplyName,
            onPickupDone: (pickupId, done) =>
              pickupDoneMutation.mutate({ pickupId, done }),
            readOnly,
          }}
        >
        <div className="space-y-8">
          {/* --- Por entregar (arrastrable) --- */}
          <section>
            <h2 className="mb-2 flex items-center gap-2 text-sm font-semibold uppercase tracking-wide text-slate-500">
              <span aria-hidden>📦</span>
              <span>Por entregar</span>
              <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs text-amber-800">
                {pending.length}
              </span>
            </h2>
            {pending.length === 0 ? (
              <EmptyState>¡Todo entregado! No quedan pedidos pendientes.</EmptyState>
            ) : readOnly ? (
              // Ruta cerrada (repartidor): sólo lectura, sin arrastrar.
              isMobile ? (
                <div className="space-y-2">
                  {pending.map((stop, index) => (
                    <StopCardInner
                      key={stop.id}
                      stop={stop}
                      canManage={canManage}
                      onChanged={invalidateRoute}
                      onRemove={() => {}}
                      orderNo={index + 1}
                      leading={
                        <span className="text-lg leading-none text-slate-300">
                          🔒
                        </span>
                      }
                    />
                  ))}
                </div>
              ) : (
                <Card className="overflow-hidden">
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm">
                      <StopsTableHead sortable />
                      <tbody>
                        {pending.map((stop, index) => (
                          <tr
                            key={stop.id}
                            className="border-b border-slate-100 bg-white [&>td]:align-middle"
                          >
                            <td className="px-2 py-2 text-center text-slate-300">
                              🔒
                            </td>
                            <td className="px-2 py-2 font-semibold text-slate-500">
                              {index + 1}
                            </td>
                            <StopCells
                              stop={stop}
                              canManage={canManage}
                              onChanged={invalidateRoute}
                              onRemove={() => {}}
                            />
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </Card>
              )
            ) : (
              <DndContext
                sensors={sensors}
                collisionDetection={closestCenter}
                onDragEnd={onDragEnd}
              >
                <SortableContext
                  items={pending.map((s) => s.id)}
                  strategy={verticalListSortingStrategy}
                >
                  {isMobile ? (
                    <div className="space-y-2">
                      {pending.map((stop, index) => (
                        <SortableStopCard
                          key={stop.id}
                          stop={stop}
                          index={index}
                          canManage={canManage}
                          onChanged={invalidateRoute}
                          onRemove={() =>
                            stop.pickup
                              ? removePickupMutation.mutate(stop.pickup.id)
                              : removeMutation.mutate(stop.id)
                          }
                        />
                      ))}
                    </div>
                  ) : (
                    <Card className="overflow-hidden">
                      <div className="overflow-x-auto">
                        <table className="w-full text-sm">
                          <StopsTableHead sortable />
                          <tbody>
                            {pending.map((stop, index) => (
                              <SortableStopRow
                                key={stop.id}
                                stop={stop}
                                index={index}
                                canManage={canManage}
                                onChanged={invalidateRoute}
                                onRemove={() =>
                            stop.pickup
                              ? removePickupMutation.mutate(stop.pickup.id)
                              : removeMutation.mutate(stop.id)
                          }
                              />
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </Card>
                  )}
                </SortableContext>
              </DndContext>
            )}
            {pending.length > 0 && !readOnly && (
              <p className="mt-2 text-xs text-slate-400">
                Arrastra las tarjetas desde el asa de la izquierda para cambiar
                el orden de entrega.
              </p>
            )}
          </section>

          {/* --- Entregados (estático) --- */}
          {done.length > 0 && (
            <section>
              <h2 className="mb-2 flex items-center gap-2 text-sm font-semibold uppercase tracking-wide text-slate-500">
                <span aria-hidden>✅</span>
                <span>Entregados</span>
                <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-xs text-emerald-800">
                  {done.length}
                </span>
              </h2>
              {isMobile ? (
                <div className="space-y-2">
                  {done.map((stop) => (
                    <StaticStopCard
                      key={stop.id}
                      stop={stop}
                      canManage={canManage}
                      onChanged={invalidateRoute}
                      onRemove={() =>
                            stop.pickup
                              ? removePickupMutation.mutate(stop.pickup.id)
                              : removeMutation.mutate(stop.id)
                          }
                    />
                  ))}
                </div>
              ) : (
                <Card className="overflow-hidden">
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm">
                      <StopsTableHead showReturned />
                      <tbody>
                        {done.map((stop) => (
                          <StaticStopRow
                            key={stop.id}
                            stop={stop}
                            canManage={canManage}
                            onChanged={invalidateRoute}
                            onRemove={() =>
                            stop.pickup
                              ? removePickupMutation.mutate(stop.pickup.id)
                              : removeMutation.mutate(stop.id)
                          }
                          />
                        ))}
                      </tbody>
                    </table>
                  </div>
                </Card>
              )}
            </section>
          )}
        </div>
        </StopExtrasContext.Provider>
      )}

      <Modal
        open={addOpen}
        onClose={() => setAddOpen(false)}
        title="Agregar pedido a la ruta"
        wide
      >
        <AddOrderList
          orders={assignable ?? []}
          onAdd={(orderId) => addMutation.mutate(orderId)}
          isPending={addMutation.isPending}
        />
      </Modal>

      {/* --- Retiros pendientes (retiros sin ruta, para reasignar) --- */}
      <Modal
        open={pendingPickupsOpen}
        onClose={() => setPendingPickupsOpen(false)}
        title="Retiros pendientes"
        wide
      >
        <PendingPickupList
          pickups={pendingPickups ?? []}
          supplyName={supplyName}
          onAdd={(pickupId) => addExistingPickupMutation.mutate(pickupId)}
          onEdit={openEditPickup}
          isPending={addExistingPickupMutation.isPending}
          onDelete={(pickupId) => deletePickupMutation.mutateAsync(pickupId)}
          deleteError={
            deletePickupMutation.isError
              ? {
                  id: deletePickupMutation.variables,
                  message: (deletePickupMutation.error as Error).message,
                }
              : null
          }
        />
      </Modal>

      {/* --- Venta rápida --- */}
      <Modal
        open={quickOpen}
        onClose={() => setQuickOpen(false)}
        title="Venta rápida"
        wide
        headerAction={
          quickDirty && (
            <ClearFormButton
              onClear={() => {
                applyQuickSale(EMPTY_QUICK_SALE)
                clearDraft(quickDraftKey)
              }}
            />
          )
        }
      >
        <form
          onSubmit={(e) => {
            e.preventDefault()
            if (canQuickSave) quickSaleMutation.mutate()
          }}
          className="space-y-4"
        >
          <div>
            <Label>Nombre del cliente *</Label>
            <TextInput
              value={quickName}
              onChange={(e) => setQuickName(e.target.value)}
              placeholder="Ej: Señora del kiosco"
              autoFocus
            />
          </div>

          <div>
            <div className="mb-1 flex items-center justify-between">
              <Label>Productos *</Label>
              <button
                type="button"
                onClick={() =>
                  setQuickItems((l) => [...l, { product_id: '', quantity: 1 }])
                }
                className="text-sm font-medium text-sky-600 hover:text-sky-700"
              >
                + Agregar producto
              </button>
            </div>
            <div className="space-y-2">
              {quickItems.map((it, i) => {
                const price = productMap.get(it.product_id) ?? 0
                return (
                  <div key={i} className="flex items-center gap-2">
                    <select
                      value={it.product_id}
                      onChange={(e) =>
                        updateQuickItem(i, { product_id: e.target.value })
                      }
                      className="min-w-0 flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-sky-500"
                    >
                      <option value="">Producto…</option>
                      {products?.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name} ({formatMoney(p.price)})
                        </option>
                      ))}
                    </select>
                    <div className="w-16 shrink-0">
                      <NumberInput
                        min={1}
                        value={it.quantity}
                        onValueChange={(n) =>
                          updateQuickItem(i, { quantity: n })
                        }
                        className="text-center"
                      />
                    </div>
                    <span className="w-24 shrink-0 text-right text-sm font-medium text-slate-600">
                      {formatMoney(price * it.quantity)}
                    </span>
                    {quickItems.length > 1 && (
                      <button
                        type="button"
                        onClick={() =>
                          setQuickItems((l) => l.filter((_, idx) => idx !== i))
                        }
                        className="shrink-0 rounded-lg px-2 text-slate-400 hover:bg-slate-100 hover:text-red-600"
                        aria-label="Quitar producto"
                      >
                        ✕
                      </button>
                    )}
                  </div>
                )
              })}
            </div>
          </div>

          <div className="flex items-center justify-between border-t border-slate-100 pt-3">
            <span className="text-sm text-slate-500">Total</span>
            <span className="text-xl font-bold text-slate-900">
              {formatMoney(quickTotal)}
            </span>
          </div>

          {quickSaleMutation.isError && (
            <p className="text-sm text-red-600">
              Error: {(quickSaleMutation.error as Error).message}
            </p>
          )}

          <div className="flex justify-end gap-2">
            <Button
              type="button"
              variant="secondary"
              onClick={() => setQuickOpen(false)}
            >
              Cancelar
            </Button>
            <Button
              type="submit"
              variant="success"
              disabled={!canQuickSave || quickSaleMutation.isPending}
            >
              {quickSaleMutation.isPending ? 'Guardando…' : 'Vender y agregar'}
            </Button>
          </div>
        </form>
      </Modal>

      {/* --- Retiro (parada para recoger insumos) --- */}
      <Modal
        open={pickupOpen}
        onClose={closePickup}
        title={pickupEditId ? 'Editar retiro' : 'Agregar retiro'}
      >
        <form
          onSubmit={(e) => {
            e.preventDefault()
            if (pickupValid) addPickupMutation.mutate()
          }}
          className="space-y-4"
        >
          <div>
            <Label>Cliente (opcional)</Label>
            <ClientCombobox
              clients={clients ?? []}
              value={pickupClientId}
              onChange={choosePickupClient}
            />
            <p className="mt-1 text-xs text-slate-400">
              Si hay un cliente involucrado, elígelo y se prellenan nombre y
              dirección.
            </p>
          </div>
          <div>
            <Label>Nombre / referencia</Label>
            <TextInput
              value={pickupName}
              onChange={(e) => setPickupName(e.target.value)}
              placeholder="Ej: Planta Puquén"
            />
          </div>
          {pickupClient ? (
            <div className="space-y-2">
              <div>
                <Label>Dirección del cliente</Label>
                <select
                  value={
                    pickupAddressId === NEW_ADDRESS ||
                    (pickupAddressId === KEEP_ADDRESS && pickupAddress.trim()) ||
                    pickupClientAddresses.some((a) => a.id === pickupAddressId)
                      ? pickupAddressId
                      : ''
                  }
                  onChange={(e) => setPickupAddressId(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:border-sky-500 focus:ring-2 focus:ring-sky-100"
                >
                  <option value="">Sin dirección</option>
                  {pickupEditId &&
                    pickupAddress.trim() &&
                    !pickupClientAddresses.some(
                      (a) => addressText(a) === pickupAddress.trim()
                    ) && (
                      <option value={KEEP_ADDRESS}>
                        Actual: {pickupAddress.trim()}
                      </option>
                    )}
                  {pickupClientAddresses.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.label ? `${a.label} — ` : ''}
                      {addressText(a)}
                    </option>
                  ))}
                  <option value={NEW_ADDRESS}>+ Nueva dirección</option>
                </select>
              </div>
              {pickupAddressId === NEW_ADDRESS && (
                <div className="space-y-2 rounded-lg border border-sky-100 bg-sky-50/50 p-3">
                  <div>
                    <Label>Nueva dirección *</Label>
                    <TextInput
                      value={pickupNewAddress}
                      onChange={(e) => setPickupNewAddress(e.target.value)}
                      placeholder="Calle y número"
                      autoFocus
                    />
                  </div>
                  <div>
                    <Label>Comuna</Label>
                    <TextInput
                      value={pickupNewComuna}
                      onChange={(e) => setPickupNewComuna(e.target.value)}
                      placeholder="Ej: Ñuñoa"
                    />
                  </div>
                  <p className="text-xs text-slate-500">
                    Se guardará también en la ficha del cliente.
                  </p>
                </div>
              )}
            </div>
          ) : (
            <div>
              <Label>Dirección</Label>
              <TextInput
                value={pickupAddress}
                onChange={(e) => setPickupAddress(e.target.value)}
                placeholder="Dónde se retira"
              />
            </div>
          )}

          <div>
            <div className="mb-1 flex items-center justify-between">
              <Label>Insumos a retirar *</Label>
              <button
                type="button"
                onClick={() =>
                  setPickupItems((l) => [...l, { supply_id: '', quantity: 1 }])
                }
                className="text-sm font-medium text-sky-600 hover:text-sky-700"
              >
                + Agregar insumo
              </button>
            </div>
            <div className="space-y-2">
              {pickupItems.map((it, i) => (
                <div key={i} className="flex items-center gap-2">
                  <select
                    value={it.supply_id}
                    onChange={(e) =>
                      setPickupItems((l) =>
                        l.map((x, idx) =>
                          idx === i ? { ...x, supply_id: e.target.value } : x
                        )
                      )
                    }
                    className="min-w-0 flex-1 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:border-sky-500 focus:ring-2 focus:ring-sky-100"
                  >
                    <option value="">Insumo…</option>
                    {supplies?.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                  <div className="w-16 shrink-0">
                    <NumberInput
                      min={1}
                      value={it.quantity}
                      onValueChange={(n) =>
                        setPickupItems((l) =>
                          l.map((x, idx) =>
                            idx === i ? { ...x, quantity: n } : x
                          )
                        )
                      }
                      className="text-center"
                    />
                  </div>
                  {pickupItems.length > 1 && (
                    <button
                      type="button"
                      onClick={() =>
                        setPickupItems((l) => l.filter((_, idx) => idx !== i))
                      }
                      className="shrink-0 rounded-lg px-2 py-2 text-slate-400 hover:bg-slate-100 hover:text-red-600"
                      aria-label="Quitar insumo"
                    >
                      ✕
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>

          {addPickupMutation.isError && (
            <p className="text-sm text-red-600">
              Error: {(addPickupMutation.error as Error).message}
            </p>
          )}

          <div className="sticky bottom-0 -mx-5 -mb-4 mt-2 flex flex-wrap justify-end gap-2 border-t border-slate-100 bg-white px-5 py-3">
            <Button
              type="button"
              variant="secondary"
              onClick={closePickup}
            >
              Cancelar
            </Button>
            <Button
              type="submit"
              disabled={!pickupValid || addPickupMutation.isPending}
            >
              {addPickupMutation.isPending
                ? 'Guardando…'
                : pickupEditId
                  ? 'Guardar cambios'
                  : 'Agregar retiro'}
            </Button>
          </div>
        </form>
      </Modal>

      {/* --- Navegar en Google Maps (elegir hasta 10 paradas) --- */}
      <Modal
        open={mapsOpen}
        onClose={() => setMapsOpen(false)}
        title="Navegar en Google Maps"
        wide
      >
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm text-slate-500">
              Selecciona hasta {MAX_MAPS_STOPS} paradas.{' '}
              <span className="font-semibold text-slate-700">
                {selectedMapStops.size}/{MAX_MAPS_STOPS}
              </span>
            </p>
            <Button
              onClick={() => {
                const stops = pending.filter((s) =>
                  selectedMapStops.has(s.id)
                )
                const url = googleMapsRouteUrl(stops.map(stopAddress))
                if (url) window.open(url, '_blank', 'noopener')
              }}
              disabled={selectedMapStops.size === 0}
            >
              🧭 Abrir en Google Maps
            </Button>
          </div>

          {selectedMapStops.size >= MAX_MAPS_STOPS && (
            <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">
              Llegaste al máximo de {MAX_MAPS_STOPS}. Deselecciona una para
              elegir otra.
            </p>
          )}

          <div className="max-h-96 space-y-2 overflow-y-auto">
            {pending.map((stop, i) => {
              const addr = stopAddress(stop)
              const hasAddr = Boolean(addr) && addr !== '—'
              const checked = selectedMapStops.has(stop.id)
              const disabled =
                !hasAddr ||
                (!checked && selectedMapStops.size >= MAX_MAPS_STOPS)
              return (
                <label
                  key={stop.id}
                  className={`flex items-start gap-3 rounded-lg border px-3 py-2 ${
                    checked
                      ? 'border-sky-300 bg-sky-50'
                      : 'border-slate-200'
                  } ${disabled ? 'cursor-not-allowed opacity-50' : 'cursor-pointer'}`}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={disabled}
                    onChange={() => toggleMapStop(stop.id)}
                    className="mt-0.5 h-4 w-4 rounded border-slate-300 text-sky-600 focus:ring-sky-500"
                  />
                  <div className="min-w-0">
                    <p className="font-medium text-slate-800">
                      <span className="text-slate-400">{i + 1}.</span>{' '}
                      {stopTitle(stop)}
                    </p>
                    <p className="text-sm text-slate-500">
                      {hasAddr ? addr : 'Sin dirección'}
                    </p>
                  </div>
                </label>
              )
            })}
          </div>

          <div className="flex justify-between gap-2 border-t border-slate-100 pt-3">
            <Button
              variant="secondary"
              onClick={() => setSelectedMapStops(new Set())}
              disabled={selectedMapStops.size === 0}
            >
              Limpiar selección
            </Button>
            <Button variant="secondary" onClick={() => setMapsOpen(false)}>
              Volver
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  )
}

function StopsTableHead({
  sortable = false,
  showReturned = false,
}: {
  sortable?: boolean
  showReturned?: boolean
}) {
  return (
    <thead>
      <tr className="border-b border-slate-200 bg-slate-50 text-left text-xs uppercase text-slate-500">
        <th className="w-8 px-2 py-2">{sortable ? '' : '✓'}</th>
        <th className="w-8 px-2 py-2">#</th>
        <th className="px-3 py-2">Cliente</th>
        <th className="w-16 px-2 py-2 text-center">Fecha de creación</th>
        <th className="px-3 py-2">Productos</th>
        <th className="px-3 py-2">Dirección</th>
        <th className="px-3 py-2">Notas</th>
        <th className="px-3 py-2">Teléfono</th>
        <th className="px-3 py-2 text-right">Total</th>
        <th className="px-3 py-2">Estado</th>
        {showReturned && <th className="px-3 py-2">Método</th>}
        {showReturned && <th className="px-3 py-2 text-center">Devueltos</th>}
        <th className="px-3 py-2">Acciones</th>
        <th className="w-10 px-2 py-2"></th>
      </tr>
    </thead>
  )
}

/** Celdas compartidas por las dos tablas (desde Cliente hasta el botón quitar). */
function StopCells({
  stop,
  canManage,
  onChanged,
  onRemove,
  showReturned = false,
}: {
  stop: RouteStopWithOrder
  canManage: boolean
  onChanged: () => void
  onRemove: () => void
  showReturned?: boolean
}) {
  const { supplyName, onPickupDone, readOnly } = useContext(StopExtrasContext)
  const order = stop.order
  const pickup = stop.pickup

  // --- Fila de RETIRO ---
  if (pickup) {
    const address = stopAddress(stop)
    return (
      <>
        <td className="px-3 py-2 font-medium text-slate-800">
          <div className="flex items-center gap-2">
            <span>{pickup.customer_name || 'Retiro'}</span>
            <span className="rounded-full bg-violet-100 px-2 py-0.5 text-xs font-medium text-violet-800">
              Retiro
            </span>
          </div>
        </td>
        <td className="px-2 py-2 text-center text-slate-400">—</td>
        <td className="px-3 py-2 text-slate-600">
          {pickupItemsText(pickup, supplyName)}
        </td>
        <td className="px-3 py-2 text-slate-600">
          <div className="flex items-center gap-1">
            <span className="min-w-0">{address}</span>
            {pickup.address && (
              <>
                <CopyButton value={pickup.address} label="Copiar dirección" />
                <MapButton query={pickup.address} />
              </>
            )}
          </div>
        </td>
        <td className="px-3 py-2 text-center text-slate-300">—</td>
        <td className="px-3 py-2 text-slate-600">
          <div className="flex items-center gap-1">
            <span>{pickup.client?.phone ?? '—'}</span>
            {pickup.client?.phone && (
              <>
                <CallButton phone={pickup.client.phone} />
                <CopyButton
                  value={pickup.client.phone}
                  label="Copiar teléfono"
                />
              </>
            )}
          </div>
        </td>
        <td className="px-3 py-2 text-right text-slate-400">—</td>
        <td className="px-3 py-2">
          <span
            className={`rounded-full px-2 py-0.5 text-xs font-medium ${
              pickup.done
                ? 'bg-emerald-100 text-emerald-800'
                : 'bg-amber-100 text-amber-800'
            }`}
          >
            {pickup.done ? 'Recogido' : 'Por retirar'}
          </span>
        </td>
        {showReturned && <td className="px-3 py-2 text-slate-400">—</td>}
        {showReturned && (
          <td className="px-3 py-2 text-center text-slate-400">—</td>
        )}
        <td className="px-3 py-2">
          {!readOnly && (
            <Button
              variant={pickup.done ? 'secondary' : 'success'}
              onClick={() => onPickupDone(pickup.id, !pickup.done)}
            >
              {pickup.done ? 'Deshacer' : 'Recogido'}
            </Button>
          )}
        </td>
        <td className="px-2 py-2 text-center">
          {canManage && (
            <button
              type="button"
              onClick={onRemove}
              className="rounded-lg px-2 text-slate-400 hover:bg-slate-100 hover:text-red-600"
              aria-label="Quitar de la ruta"
            >
              ✕
            </button>
          )}
        </td>
      </>
    )
  }

  const clientName = order ? orderClientName(order) : 'Pedido'
  const { note, obs } = orderNoteParts(order)
  return (
    <>
      <td className="px-3 py-2 font-medium text-slate-800">{clientName}</td>
      <td className="w-16 whitespace-nowrap px-2 py-2 text-center text-slate-600">
        {order ? (
          <div className="leading-tight">
            <div>{formatDatePart(order.created_at)}</div>
            <div className="text-xs text-slate-400">
              {formatTimePart(order.created_at)}
            </div>
          </div>
        ) : (
          '—'
        )}
      </td>
      <td className="px-3 py-2 text-slate-600">
        {order ? <OrderItemsList items={order.items} /> : '—'}
      </td>
      <td className="px-3 py-2 text-slate-600">
        <div className="flex items-center gap-1">
          <span className="min-w-0">{stopAddress(stop)}</span>
          {order?.address?.address && (
            <>
              <CopyButton
                value={order.address.address}
                label="Copiar dirección"
              />
              <MapButton query={stopAddress(stop)} />
            </>
          )}
        </div>
      </td>
      <td className="px-3 py-2 text-center text-slate-600">
        {note || obs ? (
          <NoteButton note={note} observation={obs} />
        ) : (
          <span className="text-slate-300">—</span>
        )}
      </td>
      <td className="px-3 py-2 text-slate-600">
        <div className="flex items-center gap-1">
          <span>{order?.client?.phone ?? '—'}</span>
          {order?.client?.phone && (
            <>
              <CallButton phone={order.client.phone} />
              <CopyButton value={order.client.phone} label="Copiar teléfono" />
            </>
          )}
        </div>
      </td>
      <td className="px-3 py-2 text-right font-medium text-slate-800">
        {order ? formatMoney(order.total) : '—'}
      </td>
      <td className="px-3 py-2">
        {order && (
          <div className="flex flex-col items-start gap-1">
            <StatusBadge status={order.status} />
            <PaidBadge paid={order.paid} />
          </div>
        )}
      </td>
      {showReturned && (
        <td className="px-3 py-2 text-slate-700">
          {order
            ? orderPaymentList(order)
                .map((p) => PAYMENT_LABELS[p.method])
                .join(' + ') || '—'
            : '—'}
        </td>
      )}
      {showReturned && (
        <td className="px-3 py-2 text-center tabular-nums text-slate-700">
          {order ? returnedSuppliesText(order, supplyName) : '—'}
        </td>
      )}
      <td className="px-3 py-2">
        {order && !readOnly && (
          <OrderActions
            order={order}
            onChanged={onChanged}
            className="flex w-40 flex-col items-stretch gap-1"
          />
        )}
      </td>
      <td className="px-2 py-2 text-center">
        {canManage && (
          <button
            type="button"
            onClick={onRemove}
            className="rounded-lg px-2 text-slate-400 hover:bg-slate-100 hover:text-red-600"
            aria-label="Quitar de la ruta"
          >
            ✕
          </button>
        )}
      </td>
    </>
  )
}

function SortableStopRow({
  stop,
  index,
  canManage,
  onChanged,
  onRemove,
}: {
  stop: RouteStopWithOrder
  index: number
  canManage: boolean
  onChanged: () => void
  onRemove: () => void
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } =
    useSortable({ id: stop.id })

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
  }

  return (
    <tr
      ref={setNodeRef}
      style={style}
      className={`border-b border-slate-100 [&>td]:align-middle ${
        isDragging ? 'bg-sky-50 shadow-lg' : 'bg-white'
      }`}
    >
      <td className="px-2 py-2 text-center">
        <button
          type="button"
          className="cursor-grab touch-none text-slate-400 hover:text-slate-600 active:cursor-grabbing"
          aria-label="Arrastrar"
          {...attributes}
          {...listeners}
        >
          ⠿
        </button>
      </td>
      <td className="px-2 py-2 font-semibold text-slate-500">{index + 1}</td>
      <StopCells
        stop={stop}
        canManage={canManage}
        onChanged={onChanged}
        onRemove={onRemove}
      />
    </tr>
  )
}

function StaticStopRow({
  stop,
  canManage,
  onChanged,
  onRemove,
}: {
  stop: RouteStopWithOrder
  canManage: boolean
  onChanged: () => void
  onRemove: () => void
}) {
  return (
    <tr className="border-b border-slate-100 bg-white [&>td]:align-middle">
      <td className="px-2 py-2 text-center text-emerald-500">✓</td>
      <td className="px-2 py-2 font-semibold text-slate-400">—</td>
      <StopCells
        stop={stop}
        canManage={canManage}
        onChanged={onChanged}
        onRemove={onRemove}
        showReturned
      />
    </tr>
  )
}

// ---- Tarjetas para la vista de teléfono ----

/** Contenido común de una tarjeta de parada (info + total + acciones). */
function StopCardInner({
  stop,
  canManage,
  onChanged,
  onRemove,
  leading,
  orderNo,
}: {
  stop: RouteStopWithOrder
  canManage: boolean
  onChanged: () => void
  onRemove: () => void
  leading: React.ReactNode
  orderNo?: number
}) {
  const { supplyName, onPickupDone, readOnly } = useContext(StopExtrasContext)
  const order = stop.order
  const pickup = stop.pickup

  // --- Tarjeta de RETIRO ---
  if (pickup) {
    return (
      <div className="rounded-xl border border-slate-200 bg-white p-3 shadow-sm">
        <div className="flex items-start gap-2">
          <div className="shrink-0">{leading}</div>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-semibold text-slate-800">
                {orderNo != null && (
                  <span className="mr-1 text-slate-400">{orderNo}.</span>
                )}
                {pickup.customer_name || 'Retiro'}
              </span>
              <span className="rounded-full bg-violet-100 px-2 py-0.5 text-xs font-medium text-violet-800">
                Retiro
              </span>
            </div>
            <div className="mt-1.5 flex items-start gap-2 text-sm">
              <span aria-hidden>🔄</span>
              <span className="min-w-0">
                {pickupItemsText(pickup, supplyName)}
              </span>
            </div>
            {pickup.address && (
              <div className="mt-1 flex items-start gap-2 text-sm text-slate-600">
                <span aria-hidden>📍</span>
                <span className="min-w-0 flex-1 break-words">
                  {pickup.address}
                </span>
                <CopyButton value={pickup.address} label="Copiar dirección" />
                <MapButton query={pickup.address} />
              </div>
            )}
            {pickup.client?.phone && (
              <div className="mt-0.5 flex items-center gap-2 text-sm text-slate-500">
                <span aria-hidden>📞</span>
                <span className="flex-1">{pickup.client.phone}</span>
                <CallButton phone={pickup.client.phone} />
                <CopyButton
                  value={pickup.client.phone}
                  label="Copiar teléfono"
                />
              </div>
            )}
          </div>
          {canManage && (
            <button
              type="button"
              onClick={onRemove}
              aria-label="Quitar de la ruta"
              className="shrink-0 rounded-lg px-2 py-1 text-slate-400 hover:bg-slate-100 hover:text-red-600"
            >
              ✕
            </button>
          )}
        </div>
        {!readOnly && (
          <div className="mt-2 border-t border-slate-100 pt-2">
            <Button
              variant={pickup.done ? 'secondary' : 'success'}
              onClick={() => onPickupDone(pickup.id, !pickup.done)}
            >
              {pickup.done ? 'Deshacer retiro' : 'Marcar recogido'}
            </Button>
          </div>
        )}
      </div>
    )
  }

  const clientName = order ? orderClientName(order) : 'Pedido'
  const { note, obs } = orderNoteParts(order)
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-3 shadow-sm">
      <div className="flex items-start gap-2">
        <div className="shrink-0">{leading}</div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-semibold text-slate-800">
              {orderNo != null && (
                <span className="mr-1 text-slate-400">{orderNo}.</span>
              )}
              {clientName}
            </span>
            {order && <StatusBadge status={order.status} />}
            {order && <PaidBadge paid={order.paid} />}
          </div>
          {order && order.items.length > 0 && (
            <div className="mt-1.5 flex items-start gap-2 text-sm">
              <span aria-hidden>📦</span>
              <OrderItemsList items={order.items} className="min-w-0" />
            </div>
          )}
          <div className="mt-1 flex items-start gap-2 text-sm text-slate-600">
            <span aria-hidden>📍</span>
            <span className="min-w-0 flex-1 break-words">{stopAddress(stop)}</span>
            {order?.address?.address && (
              <>
                <CopyButton
                  value={order.address.address}
                  label="Copiar dirección"
                />
                <MapButton query={stopAddress(stop)} />
              </>
            )}
          </div>
          {order?.client?.phone && (
            <div className="mt-0.5 flex items-center gap-2 text-sm text-slate-500">
              <span aria-hidden>📞</span>
              <span className="flex-1">{order.client.phone}</span>
              <CallButton phone={order.client.phone} />
              <CopyButton value={order.client.phone} label="Copiar teléfono" />
            </div>
          )}
          <NoteInline note={note} observation={obs} className="mt-1" />
          {order &&
            order.status !== 'ordered' &&
            returnedSuppliesText(order, supplyName) !== '—' && (
              <div className="mt-0.5 flex items-start gap-2 text-sm text-slate-600">
                <span aria-hidden>↩</span>
                <span className="min-w-0 break-words">
                  Devuelto: {returnedSuppliesText(order, supplyName)}
                </span>
              </div>
            )}
          {order && !order.paid && order.payment_method && (
            <div className="mt-0.5 flex items-center gap-2 text-sm text-slate-600">
              <span aria-hidden>💳</span>
              <span>Método: {PAYMENT_LABELS[order.payment_method]}</span>
            </div>
          )}
        </div>
        {canManage && (
          <button
            type="button"
            onClick={onRemove}
            aria-label="Quitar de la ruta"
            className="shrink-0 rounded-lg px-2 py-1 text-slate-400 hover:bg-slate-100 hover:text-red-600"
          >
            ✕
          </button>
        )}
      </div>
      <div className="mt-2 border-t border-slate-100 pt-2">
        <p className="font-bold text-slate-900">
          {order ? formatMoney(order.total) : '—'}
        </p>
        {order && !readOnly && (
          <OrderActions
            order={order}
            onChanged={onChanged}
            className="mt-2 flex flex-wrap items-center gap-2"
          />
        )}
      </div>
    </div>
  )
}

function SortableStopCard({
  stop,
  index,
  canManage,
  onChanged,
  onRemove,
}: {
  stop: RouteStopWithOrder
  index: number
  canManage: boolean
  onChanged: () => void
  onRemove: () => void
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } =
    useSortable({ id: stop.id })
  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
  }
  return (
    <div
      ref={setNodeRef}
      style={style}
      className={isDragging ? 'opacity-80' : ''}
    >
      <StopCardInner
        stop={stop}
        canManage={canManage}
        onChanged={onChanged}
        onRemove={onRemove}
        orderNo={index + 1}
        leading={
          <button
            type="button"
            {...attributes}
            {...listeners}
            aria-label="Arrastrar para reordenar"
            className="flex h-12 w-10 shrink-0 cursor-grab touch-none items-center justify-center rounded-lg bg-slate-100 text-slate-500 hover:bg-slate-200 active:cursor-grabbing"
          >
            <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
              <circle cx="9" cy="5" r="1.7" />
              <circle cx="15" cy="5" r="1.7" />
              <circle cx="9" cy="12" r="1.7" />
              <circle cx="15" cy="12" r="1.7" />
              <circle cx="9" cy="19" r="1.7" />
              <circle cx="15" cy="19" r="1.7" />
            </svg>
          </button>
        }
      />
    </div>
  )
}

function StaticStopCard({
  stop,
  canManage,
  onChanged,
  onRemove,
}: {
  stop: RouteStopWithOrder
  canManage: boolean
  onChanged: () => void
  onRemove: () => void
}) {
  return (
    <StopCardInner
      stop={stop}
      canManage={canManage}
      onChanged={onChanged}
      onRemove={onRemove}
      leading={<span className="text-lg leading-none text-emerald-500">✓</span>}
    />
  )
}

function AddOrderList({
  orders,
  onAdd,
  isPending,
}: {
  orders: OrderDetail[]
  onAdd: (orderId: string) => void
  isPending: boolean
}) {
  if (orders.length === 0) {
    return (
      <p className="py-6 text-center text-sm text-slate-500">
        No hay pedidos disponibles. Todos los pedidos ya están en una ruta, o
        aún no has creado pedidos.
      </p>
    )
  }

  return (
    <div className="max-h-96 space-y-2 overflow-y-auto">
      {orders.map((o) => (
        <div
          key={o.id}
          className="flex items-center justify-between gap-3 rounded-lg border border-slate-200 px-3 py-2"
        >
          <div className="min-w-0">
            <p className="flex items-center gap-2 font-medium text-slate-800">
              <span className="truncate">{orderClientName(o)}</span>
              {!o.client_id && (
                <span className="shrink-0 rounded-full bg-violet-100 px-2 py-0.5 text-xs font-medium text-violet-800">
                  Venta rápida
                </span>
              )}
            </p>
            <p className="truncate text-sm text-slate-500">
              {o.address
                ? [o.address.address, o.address.comuna]
                    .filter(Boolean)
                    .join(', ')
                : 'Sin dirección'}{' '}
              · {formatMoney(o.total)}
            </p>
          </div>
          <Button
            variant="secondary"
            onClick={() => onAdd(o.id)}
            disabled={isPending}
          >
            Agregar
          </Button>
        </div>
      ))}
    </div>
  )
}

function PendingPickupList({
  pickups,
  supplyName,
  onAdd,
  isPending,
  onEdit,
  onDelete,
  deleteError,
}: {
  pickups: PendingPickup[]
  supplyName: Map<string, string>
  onAdd: (pickupId: string) => void
  isPending: boolean
  onEdit: (pickup: PendingPickup) => void
  onDelete: (pickupId: string) => Promise<void>
  deleteError: { id: string; message: string } | null
}) {
  // Retiro con la confirmación de borrado abierta (y el que se está borrando).
  const [confirmId, setConfirmId] = useState<string | null>(null)
  const [deletingId, setDeletingId] = useState<string | null>(null)

  async function confirmDelete(pickupId: string) {
    setDeletingId(pickupId)
    try {
      await onDelete(pickupId)
      setConfirmId(null)
    } catch {
      // el error se muestra abajo (deleteError); la confirmación sigue abierta
    } finally {
      setDeletingId(null)
    }
  }

  if (pickups.length === 0) {
    return (
      <p className="py-6 text-center text-sm text-slate-500">
        No hay retiros pendientes. Los retiros que quites de una ruta aparecerán
        aquí para reasignarlos.
      </p>
    )
  }

  return (
    <div className="max-h-96 space-y-2 overflow-y-auto">
      {pickups.map((p) =>
        confirmId === p.id ? (
          <div
            key={p.id}
            className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2"
          >
            <p className="min-w-0 text-sm text-red-800">
              ¿Eliminar el retiro{' '}
              <strong>{p.customer_name || 'sin nombre'}</strong>? No se puede
              deshacer.
              {deleteError?.id === p.id && (
                <span className="mt-1 block text-red-600">
                  Error: {deleteError.message}
                </span>
              )}
            </p>
            <div className="flex shrink-0 gap-2">
              <Button
                variant="secondary"
                onClick={() => setConfirmId(null)}
                disabled={deletingId === p.id}
              >
                Cancelar
              </Button>
              <Button
                variant="danger"
                onClick={() => confirmDelete(p.id)}
                disabled={deletingId === p.id}
              >
                {deletingId === p.id ? 'Eliminando…' : 'Eliminar'}
              </Button>
            </div>
          </div>
        ) : (
          <div
            key={p.id}
            className="flex items-center justify-between gap-3 rounded-lg border border-slate-200 px-3 py-2"
          >
            <div className="min-w-0">
              <p className="flex items-center gap-2 font-medium text-slate-800">
                <span className="truncate">{p.customer_name || 'Retiro'}</span>
                <span className="shrink-0 rounded-full bg-violet-100 px-2 py-0.5 text-xs font-medium text-violet-800">
                  Retiro
                </span>
              </p>
              <p className="truncate text-sm text-slate-500">
                {pickupItemsText(p, supplyName)}
                {p.address ? ` · ${p.address}` : ''}
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <Button
                variant="secondary"
                onClick={() => onAdd(p.id)}
                disabled={isPending}
              >
                Agregar
              </Button>
              <button
                type="button"
                onClick={() => onEdit(p)}
                className="rounded-lg px-2 py-2 text-slate-400 hover:bg-sky-50 hover:text-sky-600"
                aria-label="Editar retiro"
                title="Editar retiro"
              >
                ✏️
              </button>
              <button
                type="button"
                onClick={() => setConfirmId(p.id)}
                className="rounded-lg px-2 py-2 text-slate-400 hover:bg-red-50 hover:text-red-600"
                aria-label="Eliminar retiro"
                title="Eliminar retiro"
              >
                ✕
              </button>
            </div>
          </div>
        )
      )}
    </div>
  )
}
