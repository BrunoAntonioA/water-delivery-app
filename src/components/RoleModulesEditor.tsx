import { useMutation } from '@tanstack/react-query'
import { useState, type ReactNode } from 'react'
import {
  MODULE_LABELS,
  ROLE_ASSIGNABLE_MODULES,
  ROLE_LABELS,
  ROLE_MODULE_NOTES,
  type ModuleKey,
  type Role,
} from '../types/auth'
import { Button } from './ui'

function sameModules(a: Set<ModuleKey>, b: ModuleKey[]): boolean {
  return a.size === b.length && b.every((m) => a.has(m))
}

/**
 * Interruptores de los módulos de un rol + Guardar. Se usa para el
 * predeterminado (módulo Roles) y para la personalización de una empresa.
 */
export function RoleModulesEditor({
  role,
  initial,
  onSave,
  reset,
  actions,
}: {
  role: Role
  /** Módulos guardados actualmente (al cambiar, el editor se sincroniza). */
  initial: ModuleKey[]
  onSave: (modules: ModuleKey[]) => Promise<void>
  /** Botón que carga otros módulos en los interruptores (sin guardar). */
  reset?: { label: string; modules: ModuleKey[] }
  /** Acciones extra junto a Guardar. */
  actions?: ReactNode
}) {
  const [modules, setModules] = useState<Set<ModuleKey>>(new Set(initial))
  // Si lo guardado cambia (se guardó, o se volvió al predeterminado), los
  // interruptores pasan a mostrarlo.
  const initialKey = initial.join(',')
  const [syncedKey, setSyncedKey] = useState(initialKey)
  if (syncedKey !== initialKey) {
    setSyncedKey(initialKey)
    setModules(new Set(initial))
  }

  const notes = ROLE_MODULE_NOTES[role] ?? {}
  const dirty = !sameModules(modules, initial)

  const save = useMutation({
    mutationFn: () =>
      onSave(ROLE_ASSIGNABLE_MODULES.filter((m) => modules.has(m))),
  })

  function change(next: Set<ModuleKey>) {
    save.reset()
    setModules(next)
  }
  function toggle(m: ModuleKey) {
    const next = new Set(modules)
    if (next.has(m)) next.delete(m)
    else next.add(m)
    change(next)
  }

  const warnings: string[] = []
  if (modules.size === 0) {
    warnings.push('Sin módulos, los usuarios con este rol no podrán usar la aplicación.')
  }
  if (role === 'admin' && !modules.has('usuarios')) {
    warnings.push('Los administradores no podrán gestionar los usuarios de su empresa.')
  }
  if (role === 'admin' && !modules.has('suscripcion')) {
    warnings.push('Los administradores no podrán ver ni pagar la suscripción.')
  }

  return (
    <div>
      <div className="grid gap-2 sm:grid-cols-2">
        {ROLE_ASSIGNABLE_MODULES.map((m) => {
          const on = modules.has(m)
          const note = notes[m]
          return (
            <label
              key={m}
              className="flex cursor-pointer items-center justify-between gap-3 rounded-lg border border-slate-200 px-3 py-2"
            >
              <span className="min-w-0">
                <span className="block text-sm font-medium text-slate-700">
                  {MODULE_LABELS[m]}
                </span>
                {note && on && (
                  <span className="mt-0.5 block text-xs text-amber-700">
                    ⚠️ {note}
                  </span>
                )}
              </span>
              <button
                type="button"
                role="switch"
                aria-checked={on}
                aria-label={`${MODULE_LABELS[m]} para ${ROLE_LABELS[role]}`}
                onClick={() => toggle(m)}
                className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors ${
                  on ? 'bg-sky-600' : 'bg-slate-300'
                }`}
              >
                <span
                  className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform ${
                    on ? 'translate-x-5' : 'translate-x-1'
                  }`}
                />
              </button>
            </label>
          )
        })}
      </div>

      {warnings.length > 0 && (
        <ul className="mt-3 space-y-1 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">
          {warnings.map((w) => (
            <li key={w}>⚠️ {w}</li>
          ))}
        </ul>
      )}

      <div className="mt-4 flex flex-wrap items-center gap-3">
        <Button onClick={() => save.mutate()} disabled={!dirty || save.isPending}>
          {save.isPending ? 'Guardando…' : 'Guardar cambios'}
        </Button>
        {reset && (
          <Button
            variant="secondary"
            onClick={() => change(new Set(reset.modules))}
            disabled={sameModules(modules, reset.modules) || save.isPending}
          >
            {reset.label}
          </Button>
        )}
        {actions}
        {dirty && !save.isPending && (
          <Button variant="ghost" onClick={() => change(new Set(initial))}>
            Descartar
          </Button>
        )}
        {save.isSuccess && !dirty && (
          <span className="text-sm text-emerald-600">✓ Guardado</span>
        )}
        {save.isError && (
          <span className="text-sm text-red-600">
            Error: {(save.error as Error).message}
          </span>
        )}
      </div>
    </div>
  )
}
