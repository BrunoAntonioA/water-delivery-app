import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  clearCompanyRoleModules,
  loadCompanyRoleModules,
  loadGlobalRoleModules,
  setCompanyRoleModules,
} from '../api/roleModules'
import {
  CONFIGURABLE_ROLES,
  ROLE_LABELS,
  roleModulesFor,
  type Role,
  type RoleModulesConfig,
} from '../types/auth'
import { RoleModulesEditor } from './RoleModulesEditor'
import { Button, Spinner } from './ui'

/**
 * Módulos por rol de UNA empresa (superadmin): cada rol usa el predeterminado
 * (módulo Roles) salvo que se personalice aquí.
 */
export function CompanyRoleModules({ companyId }: { companyId: string }) {
  const qc = useQueryClient()
  const { data: globalConfig, isLoading: loadingGlobal } = useQuery({
    queryKey: ['role-modules', 'global'],
    queryFn: loadGlobalRoleModules,
  })
  const companyKey = ['role-modules', 'company', companyId]
  const {
    data: companyConfig,
    isLoading: loadingCompany,
    error: companyError,
    refetch,
    isFetching,
  } = useQuery({
    queryKey: companyKey,
    queryFn: () => loadCompanyRoleModules(companyId),
    retry: 1,
  })

  const clear = useMutation({
    mutationFn: (role: Role) => clearCompanyRoleModules(companyId, role),
    onSuccess: (_, role) => {
      qc.setQueryData<RoleModulesConfig | null>(companyKey, (old) => {
        const next: RoleModulesConfig = { ...old }
        delete next[role]
        return next
      })
      qc.invalidateQueries({ queryKey: ['role-modules'] })
    },
  })

  if (loadingGlobal || loadingCompany) return <Spinner />
  if (!companyConfig) {
    return (
      <div className="text-sm text-red-600">
        <p>
          No se pudo cargar la configuración de roles de esta empresa (revisa la
          conexión o que la migración de <code>company_role_modules</code> esté
          aplicada).
        </p>
        {companyError && (
          <p className="mt-1 font-mono text-xs">{(companyError as Error).message}</p>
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
    )
  }

  return (
    <div className="space-y-6">
      <p className="text-sm text-slate-500">
        Por defecto cada rol usa los módulos definidos en{' '}
        <strong>Roles</strong>. Si guardas cambios aquí, ese rol tendrá una
        configuración propia en esta empresa. Igual sólo verán los módulos que
        incluya el plan de la empresa.
      </p>
      {CONFIGURABLE_ROLES.map((role) => {
        const custom = companyConfig?.[role]
        const initial = custom
          ? roleModulesFor(role, companyConfig)
          : roleModulesFor(role, globalConfig)
        return (
          <section key={role} className="border-t border-slate-100 pt-4 first:border-t-0 first:pt-0">
            <div className="mb-2 flex flex-wrap items-center gap-2">
              <h3 className="font-semibold text-slate-900">{ROLE_LABELS[role]}</h3>
              {custom ? (
                <span className="rounded-full bg-violet-100 px-2 py-0.5 text-xs font-medium text-violet-800">
                  Personalizado
                </span>
              ) : (
                <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-600">
                  Usa el predeterminado
                </span>
              )}
            </div>
            <RoleModulesEditor
              role={role}
              initial={initial}
              onSave={async (list) => {
                await setCompanyRoleModules(companyId, role, list)
                qc.setQueryData<RoleModulesConfig | null>(companyKey, (old) => ({
                  ...old,
                  [role]: list,
                }))
                qc.invalidateQueries({ queryKey: ['role-modules'] })
              }}
              actions={
                custom && (
                  <Button
                    variant="secondary"
                    onClick={() => clear.mutate(role)}
                    disabled={clear.isPending}
                  >
                    {clear.isPending && clear.variables === role
                      ? 'Quitando…'
                      : 'Usar el predeterminado'}
                  </Button>
                )
              }
            />
            {clear.isError && clear.variables === role && (
              <p className="mt-2 text-sm text-red-600">
                Error: {(clear.error as Error).message}
              </p>
            )}
          </section>
        )
      })}
    </div>
  )
}
