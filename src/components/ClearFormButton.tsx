import { useState } from 'react'

/**
 * Botón "Vaciar formulario" para la cabecera de un modal (prop `headerAction`).
 * Pide confirmación en línea (window.confirm no funciona de forma fiable en el
 * móvil / app instalada). Al editar un registro dice "Descartar cambios": vuelve
 * a los datos guardados en vez de dejar el formulario en blanco.
 */
export function ClearFormButton({
  onClear,
  editing = false,
}: {
  onClear: () => void
  editing?: boolean
}) {
  const [confirming, setConfirming] = useState(false)

  if (confirming) {
    return (
      <span className="flex shrink-0 items-center gap-1 text-xs">
        <span className="hidden text-slate-500 sm:inline">¿Seguro?</span>
        <button
          type="button"
          onClick={() => {
            setConfirming(false)
            onClear()
          }}
          className="rounded-lg px-2 py-1 font-medium text-red-600 hover:bg-red-50"
        >
          {editing ? 'Sí, descartar' : 'Sí, vaciar'}
        </button>
        <button
          type="button"
          onClick={() => setConfirming(false)}
          className="rounded-lg px-2 py-1 text-slate-500 hover:bg-slate-100"
        >
          No
        </button>
      </span>
    )
  }

  return (
    <button
      type="button"
      onClick={() => setConfirming(true)}
      className="shrink-0 rounded-lg px-2 py-1 text-xs font-medium text-slate-500 hover:bg-slate-100 hover:text-red-600"
    >
      {editing ? 'Descartar cambios' : 'Vaciar formulario'}
    </button>
  )
}
