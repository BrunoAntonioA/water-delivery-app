import { useEffect } from 'react'

/**
 * Borradores de formularios.
 *
 * Mientras un formulario (modal) está abierto, lo escrito se guarda como
 * borrador. Si se cierra SIN guardar (clic afuera, Esc o ✕) y se vuelve a abrir
 * el MISMO formulario —"nuevo" o la edición del mismo registro—, se restaura. Al
 * guardar con éxito, o con "Vaciar formulario", el borrador se descarta.
 *
 * Viven en sessionStorage: sobreviven a cambiar de página o a que el teléfono
 * recargue la pestaña al volver de otra app, y se borran al cerrar la pestaña o
 * la sesión (clearAllDrafts). Hay un borrador por formulario.
 */

const PREFIX = 'form-draft:'

interface Stored<T> {
  target: string // 'new' o el id del registro en edición
  value: T
}

function read<T>(form: string): Stored<T> | null {
  try {
    const raw = sessionStorage.getItem(PREFIX + form)
    return raw ? (JSON.parse(raw) as Stored<T>) : null
  } catch {
    return null // sessionStorage bloqueado o dato corrupto: sin borrador
  }
}

/** Borrador guardado de `form` si es del mismo `target`; si no, null. */
export function loadDraft<T>(form: string, target: string): T | null {
  const stored = read<T>(form)
  return stored && stored.target === target ? stored.value : null
}

export function clearDraft(form: string): void {
  try {
    sessionStorage.removeItem(PREFIX + form)
  } catch {
    /* sin sessionStorage: nada que borrar */
  }
}

/** Borra todos los borradores (al cerrar sesión o cambiar de cuenta). */
export function clearAllDrafts(): void {
  try {
    for (let i = sessionStorage.length - 1; i >= 0; i--) {
      const key = sessionStorage.key(i)
      if (key?.startsWith(PREFIX)) sessionStorage.removeItem(key)
    }
  } catch {
    /* sin sessionStorage: nada que borrar */
  }
}

/**
 * Guarda el borrador de `form` mientras está abierto (`target` = 'new' o el id
 * del registro en edición; null = cerrado). `value` y `baseline` (el estado con
 * que se abrió: vacío o el registro original) deben armarse con las claves en el
 * mismo orden. Devuelve si hay cambios respecto de `baseline`.
 */
export function useFormDraft<T>(
  form: string,
  target: string | null,
  value: T,
  baseline: T
): boolean {
  const json = JSON.stringify(value)
  const dirty = json !== JSON.stringify(baseline)

  useEffect(() => {
    if (target == null) return
    try {
      if (dirty) {
        const stored: Stored<T> = { target, value: JSON.parse(json) as T }
        sessionStorage.setItem(PREFIX + form, JSON.stringify(stored))
      } else if (read(form)?.target === target) {
        // Volvió a su estado inicial: el borrador ya no hace falta.
        clearDraft(form)
      }
    } catch {
      /* sessionStorage lleno o bloqueado: se sigue sin borrador */
    }
  }, [form, target, json, dirty])

  return target != null && dirty
}
