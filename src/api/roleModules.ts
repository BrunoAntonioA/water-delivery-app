import { supabase } from '../lib/supabase'
import type { ModuleKey, Role, RoleModulesConfig } from '../types/auth'

/**
 * Módulos por rol en dos niveles:
 * - PREDETERMINADO (tabla role_modules): aplica a todas las empresas.
 * - POR EMPRESA (tabla company_role_modules): si una empresa tiene fila para un
 *   rol, reemplaza al predeterminado en esa empresa.
 * Todo con queryKey bajo ['role-modules', …] para invalidarlo junto.
 */

interface RoleRow {
  role: Role
  modules: ModuleKey[]
}

function toConfig(rows: RoleRow[]): RoleModulesConfig {
  const config: RoleModulesConfig = {}
  for (const r of rows) config[r.role] = r.modules
  return config
}

/**
 * Predeterminados de cada rol (queryKey ['role-modules', 'global']). Si falla
 * lanza el error (así NO queda en caché como si no hubiera configuración); quien
 * la usa para el menú cae a los módulos del código.
 */
export async function loadGlobalRoleModules(): Promise<RoleModulesConfig> {
  const { data, error } = await supabase
    .from('role_modules')
    .select('role, modules')
  if (error) throw error
  return toConfig((data ?? []) as RoleRow[])
}

/**
 * Personalizaciones de UNA empresa (queryKey ['role-modules', 'company', id]):
 * sólo los roles que la empresa tiene personalizados. Si falla lanza el error
 * (para el menú se usan entonces los predeterminados).
 */
export async function loadCompanyRoleModules(
  companyId: string
): Promise<RoleModulesConfig> {
  const { data, error } = await supabase
    .from('company_role_modules')
    .select('role, modules')
    .eq('company_id', companyId)
  if (error) throw error
  return toConfig((data ?? []) as RoleRow[])
}

export interface CompanyRoleOverride {
  company_id: string
  role: Role
  company_name: string
}

/** Todas las empresas con algún rol personalizado (para el superadmin). */
export async function listCompanyRoleOverrides(): Promise<CompanyRoleOverride[]> {
  const { data, error } = await supabase
    .from('company_role_modules')
    .select('company_id, role, company:companies(name)')
  if (error) throw error
  type Row = {
    company_id: string
    role: Role
    company: { name: string } | { name: string }[] | null
  }
  return ((data ?? []) as unknown as Row[])
    .map((r) => {
      const c = Array.isArray(r.company) ? r.company[0] : r.company
      return { company_id: r.company_id, role: r.role, company_name: c?.name ?? '—' }
    })
    .sort((a, b) => a.company_name.localeCompare(b.company_name, 'es'))
}

// upsert/delete con .select(): si el RLS no deja escribir no hay error, pero
// tampoco filas devueltas; así se detecta en vez de "guardar" en silencio.
function ensureWritten(data: unknown[] | null) {
  if (!data?.length) {
    throw new Error('No se pudo guardar (sólo el superadmin puede cambiar los roles).')
  }
}

/** Cambia el predeterminado de un rol. */
export async function updateRoleModules(
  role: Role,
  modules: ModuleKey[]
): Promise<void> {
  const { data, error } = await supabase
    .from('role_modules')
    .upsert({ role, modules }, { onConflict: 'role' })
    .select('role')
  if (error) throw error
  ensureWritten(data)
}

/** Personaliza los módulos de un rol en una empresa. */
export async function setCompanyRoleModules(
  companyId: string,
  role: Role,
  modules: ModuleKey[]
): Promise<void> {
  const { data, error } = await supabase
    .from('company_role_modules')
    .upsert({ company_id: companyId, role, modules }, { onConflict: 'company_id,role' })
    .select('role')
  if (error) throw error
  ensureWritten(data)
}

/** Quita la personalización: el rol vuelve a usar el predeterminado. */
export async function clearCompanyRoleModules(
  companyId: string,
  role: Role
): Promise<void> {
  const { data, error } = await supabase
    .from('company_role_modules')
    .delete()
    .eq('company_id', companyId)
    .eq('role', role)
    .select('role')
  if (error) throw error
  ensureWritten(data)
}
