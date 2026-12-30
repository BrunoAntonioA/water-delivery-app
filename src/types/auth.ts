export type Role = 'superadmin' | 'admin' | 'operador' | 'repartidor'

export interface Profile {
  id: string
  company_id: string | null
  role: Role
  full_name: string | null
  email: string | null
  active: boolean
  created_at: string
}

export interface Company {
  id: string
  name: string
  modules?: ModuleKey[]
  created_at: string
}

export type ModuleKey =
  | 'pedidos'
  | 'reportes'
  | 'entregas'
  | 'rutas'
  | 'clientes'
  | 'productos'
  | 'costos'
  | 'abastecimiento'
  | 'plantillas'
  | 'usuarios'
  | 'suscripcion'
  | 'empresas'
  | 'suscripciones'
  | 'planes'
  | 'roles'

// Módulos "de cuenta": siempre visibles para quien tenga el rol, sin depender
// del plan de la empresa (p. ej. ver y pagar la suscripción).
export const ALWAYS_ON_MODULES: ModuleKey[] = ['suscripcion']

/**
 * Módulos PREDETERMINADOS de cada rol. Los de los roles de empresa se pueden
 * cambiar sin desplegar desde el módulo "Roles" (tabla role_modules); estos
 * valores se usan si esa configuración no se pudo cargar. Los del superadmin
 * son fijos (nunca puede quedar sin acceso).
 */
export const ROLE_MODULES: Record<Role, ModuleKey[]> = {
  superadmin: ['empresas', 'suscripciones', 'planes', 'roles'],
  admin: [
    'pedidos',
    'reportes',
    'entregas',
    'rutas',
    'clientes',
    'productos',
    'costos',
    'abastecimiento',
    'plantillas',
    'usuarios',
    'suscripcion',
  ],
  operador: [
    'pedidos',
    'reportes',
    'clientes',
    'productos',
    'costos',
    'abastecimiento',
  ],
  repartidor: ['rutas', 'entregas', 'costos'],
}

export const ROLE_LABELS: Record<Role, string> = {
  superadmin: 'Superadmin',
  admin: 'Administrador',
  operador: 'Operador',
  repartidor: 'Repartidor',
}

// Roles que un admin de empresa puede asignar a sus usuarios (no superadmin).
export const ASSIGNABLE_ROLES: Role[] = ['admin', 'operador', 'repartidor']

// Módulos que el superadmin puede habilitar/deshabilitar por empresa.
// ('empresas' no se incluye: es exclusivo del superadmin.)
export const COMPANY_MODULES: ModuleKey[] = [
  'rutas',
  'entregas',
  'pedidos',
  'clientes',
  'productos',
  'costos',
  'abastecimiento',
  'reportes',
  'plantillas',
  'usuarios',
]

/** Roles cuyos módulos configura el superadmin en el módulo "Roles". */
export const CONFIGURABLE_ROLES: Role[] = ['admin', 'operador', 'repartidor']

/** Módulos que se pueden asignar a un rol de empresa (orden del menú). */
export const ROLE_ASSIGNABLE_MODULES: ModuleKey[] = [
  ...COMPANY_MODULES,
  'suscripcion',
]

/** Configuración de módulos por rol cargada de la BD (role_modules). */
export type RoleModulesConfig = Partial<Record<Role, ModuleKey[]>>

/**
 * Avisos: módulos que se pueden habilitar a un rol pero cuyos datos el rol sólo
 * ve en parte (o no ve) por los permisos de la base de datos (RLS).
 */
export const ROLE_MODULE_NOTES: Partial<
  Record<Role, Partial<Record<ModuleKey, string>>>
> = {
  operador: {
    usuarios: 'Sólo un administrador puede crear o editar usuarios.',
    suscripcion: 'Puede ver la suscripción, pero sólo un administrador puede pagar.',
  },
  repartidor: {
    pedidos: 'Sólo verá los pedidos de sus rutas (y no los prepagos).',
    reportes: 'Sólo verá los pedidos de sus rutas.',
    abastecimiento: 'No tiene permiso sobre suministros: no verá datos.',
    costos: 'Sólo ve y registra sus propios costos.',
    usuarios: 'Sólo un administrador puede crear o editar usuarios.',
    suscripcion: 'Puede ver la suscripción, pero sólo un administrador puede pagar.',
  },
}

export const MODULE_LABELS: Record<ModuleKey, string> = {
  pedidos: 'Pedidos',
  reportes: 'Reportes',
  entregas: 'Entregas',
  rutas: 'Rutas',
  clientes: 'Clientes',
  productos: 'Productos',
  costos: 'Costos',
  abastecimiento: 'Suministros',
  plantillas: 'Plantillas',
  usuarios: 'Usuarios',
  suscripcion: 'Suscripción',
  empresas: 'Empresas',
  suscripciones: 'Suscripciones',
  planes: 'Planes',
  roles: 'Roles',
}

/**
 * Módulos de un rol: los configurados por el superadmin (role_modules) o, si no
 * hay configuración cargada para ese rol, los predeterminados. Un rol de empresa
 * nunca recibe módulos exclusivos del superadmin.
 */
export function roleModulesFor(
  role: Role,
  config: RoleModulesConfig | undefined | null
): ModuleKey[] {
  if (role === 'superadmin') return ROLE_MODULES.superadmin
  const configured = config?.[role]
  if (!configured) return ROLE_MODULES[role]
  return ROLE_ASSIGNABLE_MODULES.filter((m) => configured.includes(m))
}

/**
 * Módulos efectivos de un usuario: los de su rol, limitados a los que su empresa
 * tiene habilitados. El superadmin no depende de empresa. Si la empresa no trae
 * lista de módulos (dato viejo), no se bloquea nada.
 */
export function effectiveModules(
  role: Role,
  companyModules: ModuleKey[] | undefined | null,
  roleConfig?: RoleModulesConfig | null
): ModuleKey[] {
  const roleModules = roleModulesFor(role, roleConfig)
  if (role === 'superadmin' || !companyModules) return roleModules
  return roleModules.filter(
    (m) => companyModules.includes(m) || ALWAYS_ON_MODULES.includes(m)
  )
}
