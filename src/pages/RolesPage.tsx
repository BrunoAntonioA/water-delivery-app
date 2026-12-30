import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import {
  listCompanyRoleOverrides,
  loadGlobalRoleModules,
  updateRoleModules,
} from '../api/roleModules'
import {
  CONFIGURABLE_ROLES,
  ROLE_LABELS,
  ROLE_MODULES,
  roleModulesFor,
  type RoleModulesConfig,
} from '../types/auth'
import { RoleModulesEditor } from '../components/RoleModulesEditor'
import { Button, CollapsibleCard, PageHeader, Spinner } from '../components/ui'

/**
 * Módulo del superadmin: qué módulos del menú ve cada rol de empresa, POR
 * DEFECTO para todas las empresas (tabla role_modules). Cada empresa puede
 * personalizarlo en Empresas → detalle. Cambiarlo no requiere desplegar.
 */
export default function RolesPage() {
  const qc = useQueryClient()
  const {
    data: config,
    isLoading,
    isError,
    error,
    refetch,
    isFetching,
  } = useQuery({
    // Misma clave (y función) que usa App para armar el menú: comparten caché.
    queryKey: ['role-modules', 'global'],
    queryFn: loadGlobalRoleModules,
    retry: 1,
  })
  const { data: overrides } = useQuery({
    queryKey: ['role-modules', 'overrides'],
    queryFn: listCompanyRoleOverrides,
  })

  return (
    <div>
      <PageHeader
        title="Roles"
        subtitle="Módulos que ve cada rol por defecto en todas las empresas. Cada empresa puede personalizarlos desde su detalle en Empresas. Los cambios no requieren desplegar."
      />

      <div className="mb-4 rounded-xl border border-sky-100 bg-sky-50 px-4 py-3 text-sm text-sky-900">
        <p>
          Un usuario ve un módulo sólo si <strong>su rol</strong> lo tiene (la
          personalización de su empresa o, si no tiene, el predeterminado de
          aquí) <strong>y</strong> el <strong>plan de su empresa</strong> lo
          incluye (Suscripción no depende del plan).
        </p>
        <p className="mt-1 text-sky-800">
          Esto controla el menú; lo que cada rol puede hacer con los datos lo
          siguen definiendo los permisos de la base de datos (verás un aviso ⚠️
          donde un rol sólo tiene acceso parcial). Los usuarios conectados ven
          el cambio en unos minutos o al recargar.
        </p>
      </div>

      {isLoading ? (
        <Spinner />
      ) : isError || !config ? (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          <p>
            No se pudo cargar la configuración de roles. Revisa la conexión o
            que las tablas <code>role_modules</code> y{' '}
            <code>company_role_modules</code> existan en la base de datos
            (migración pendiente). Mientras tanto, cada rol usa sus módulos
            predeterminados.
          </p>
          {error && (
            <p className="mt-1 font-mono text-xs">{(error as Error).message}</p>
          )}
          <Button
            variant="secondary"
            className="mt-3"
            onClick={() => refetch()}
            disabled={isFetching}
          >
            {isFetching ? 'Reintentando…' : 'Reintentar'}
          </Button>
        </div>
      ) : (
        CONFIGURABLE_ROLES.map((role) => {
          const modules = roleModulesFor(role, config)
          const custom = (overrides ?? []).filter((o) => o.role === role)
          return (
            <CollapsibleCard
              key={role}
              title={ROLE_LABELS[role]}
              subtitle={`${modules.length} ${modules.length === 1 ? 'módulo' : 'módulos'} por defecto${
                custom.length
                  ? ` · ${custom.length} ${custom.length === 1 ? 'empresa personalizada' : 'empresas personalizadas'}`
                  : ''
              }`}
              defaultOpen
            >
              <RoleModulesEditor
                role={role}
                initial={modules}
                reset={{
                  label: 'Restablecer valores de fábrica',
                  modules: ROLE_MODULES[role],
                }}
                onSave={async (list) => {
                  await updateRoleModules(role, list)
                  // Al instante en esta pestaña; luego se confirma con la BD.
                  qc.setQueryData<RoleModulesConfig>(
                    ['role-modules', 'global'],
                    (old) => ({ ...old, [role]: list })
                  )
                  qc.invalidateQueries({ queryKey: ['role-modules'] })
                }}
              />
              {custom.length > 0 && (
                <p className="mt-3 text-sm text-slate-500">
                  No aplica a (tienen su propia configuración):{' '}
                  {custom.map((o, i) => (
                    <span key={o.company_id}>
                      {i > 0 && ', '}
                      <Link
                        to={`/empresas/${o.company_id}`}
                        className="text-sky-600 hover:underline"
                      >
                        {o.company_name}
                      </Link>
                    </span>
                  ))}
                </p>
              )}
            </CollapsibleCard>
          )
        })
      )}
    </div>
  )
}
