import type { Session } from '@supabase/supabase-js'
import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { supabase } from './supabase'
import { clearPersistedCache } from './queryPersist'
import { clearAllDrafts } from './formDraft'
import { getCompanySubscription } from '../api/billing'
import type { Company, Profile } from '../types/auth'
import type { Subscription } from '../types/billing'

interface AuthState {
  session: Session | null
  profile: Profile | null
  company: Company | null
  subscription: Subscription | null
  loading: boolean
  /** true mientras se está cargando el perfil de una sesión existente. */
  profileLoading: boolean
  signIn: (
    email: string,
    password: string,
    captchaToken?: string
  ) => Promise<void>
  signOut: () => Promise<void>
  reloadProfile: () => Promise<void>
}

const AuthContext = createContext<AuthState | undefined>(undefined)

async function fetchProfile(userId: string): Promise<Profile | null> {
  const { data, error } = await supabase
    .from('profiles')
    .select('*')
    .eq('id', userId)
    .maybeSingle()
  if (error) {
    console.error('Error cargando perfil:', error.message)
    return null
  }
  return data as Profile | null
}

async function fetchCompany(companyId: string): Promise<Company | null> {
  const { data } = await supabase
    .from('companies')
    .select('*')
    .eq('id', companyId)
    .maybeSingle()
  return (data as Company | null) ?? null
}

/**
 * Updater de setState que conserva el objeto anterior si el nuevo tiene el mismo
 * contenido: evita re-renders innecesarios al refrescar en silencio.
 */
function keepIfSame<T>(next: T) {
  return (prev: T): T =>
    JSON.stringify(prev) === JSON.stringify(next) ? prev : next
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null)
  const [profile, setProfile] = useState<Profile | null>(null)
  const [company, setCompany] = useState<Company | null>(null)
  const [subscription, setSubscription] = useState<Subscription | null>(null)
  const [loading, setLoading] = useState(true)
  const [profileLoading, setProfileLoading] = useState(false)
  const qc = useQueryClient()
  // Último usuario cuyos datos se cargaron. Sirve para limpiar el caché cuando
  // cambia de cuenta (o se cierra sesión) y no mostrar info del usuario anterior.
  const loadedUserId = useRef<string | undefined>(undefined)

  /**
   * Carga perfil, empresa y suscripción del usuario.
   *
   * `silent` (mismo usuario, p. ej. al volver a la pestaña o al refrescar el
   * token): NO activa profileLoading, porque App muestra "Cargando" con ese flag
   * y eso desmonta toda la app, borrando lo que el usuario estaba escribiendo en
   * un formulario. Además, si una consulta falla (p. ej. sin internet al volver)
   * se conservan los datos que ya había en vez de dejar al usuario "sin acceso".
   */
  async function loadProfileFor(
    userId: string | undefined,
    { silent = false }: { silent?: boolean } = {}
  ) {
    if (!userId) {
      setProfile(null)
      setCompany(null)
      setSubscription(null)
      return
    }
    if (!silent) setProfileLoading(true)
    try {
      const p = await fetchProfile(userId)
      if (silent && !p) return
      setProfile(keepIfSame(p))
      if (p?.company_id) {
        const [c, sub] = await Promise.all([
          fetchCompany(p.company_id),
          getCompanySubscription(p.company_id),
        ])
        if (!silent || c) setCompany(keepIfSame(c))
        if (!silent || sub) setSubscription(keepIfSame(sub))
      } else {
        setCompany(null)
        setSubscription(null)
      }
    } finally {
      if (!silent) setProfileLoading(false)
    }
  }

  useEffect(() => {
    let active = true
    supabase.auth.getSession().then(async ({ data }) => {
      if (!active) return
      loadedUserId.current = data.session?.user.id
      setSession(data.session)
      await loadProfileFor(data.session?.user.id)
      setLoading(false)
    })

    const { data: sub } = supabase.auth.onAuthStateChange((_event, s) => {
      // Si cambió el usuario (login de otra cuenta o cierre de sesión), se
      // vacía todo el caché de datos para no filtrar información entre cuentas.
      const newUserId = s?.user?.id
      const userChanged = newUserId !== loadedUserId.current
      if (userChanged) {
        qc.clear()
        void clearPersistedCache() // no dejar datos de la cuenta anterior en el dispositivo
        clearAllDrafts() // ni borradores de formularios de la cuenta anterior
        loadedUserId.current = newUserId
      }
      // Supabase emite SIGNED_IN cada vez que la pestaña vuelve a estar visible
      // (cambiar de app en el teléfono o de ventana en el computador) y
      // TOKEN_REFRESHED al renovar el token. Para el MISMO usuario se refresca
      // en silencio, sin desmontar la app ni perder formularios a medio llenar.
      setSession((prev) =>
        prev?.access_token === s?.access_token && prev?.user.id === s?.user.id
          ? prev
          : s
      )
      loadProfileFor(s?.user.id, { silent: !userChanged })
    })
    return () => {
      active = false
      sub.subscription.unsubscribe()
    }
    // qc es estable (una sola instancia de QueryClient); el efecto corre una vez.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  async function signIn(email: string, password: string, captchaToken?: string) {
    const { error } = await supabase.auth.signInWithPassword({
      email,
      password,
      // Si Supabase Auth tiene el captcha activado, se verifica en el servidor.
      ...(captchaToken ? { options: { captchaToken } } : {}),
    })
    if (error) throw error
  }

  async function signOut() {
    await supabase.auth.signOut()
    // Vaciar el caché de datos (memoria + persistido en el dispositivo) para no
    // dejar información del usuario que sale.
    qc.clear()
    await clearPersistedCache()
    clearAllDrafts()
    loadedUserId.current = undefined
    setProfile(null)
    setCompany(null)
    setSubscription(null)
  }

  // Refresco en silencio (p. ej. al volver de pagar con Flow): no desmonta la app.
  async function reloadProfile() {
    await loadProfileFor(session?.user.id, { silent: true })
  }

  return (
    <AuthContext.Provider
      value={{
        session,
        profile,
        company,
        subscription,
        loading,
        profileLoading,
        signIn,
        signOut,
        reloadProfile,
      }}
    >
      {children}
    </AuthContext.Provider>
  )
}

// eslint-disable-next-line react-refresh/only-export-components
export function useAuth(): AuthState {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error('useAuth debe usarse dentro de <AuthProvider>')
  return ctx
}
