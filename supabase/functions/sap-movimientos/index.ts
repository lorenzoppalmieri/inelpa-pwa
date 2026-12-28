// ============================================================
// EDGE FUNCTION · sap-movimientos                             (v2.73)
//
// Puente entre el worker de SAP (sap-worker/, en una PC de INELPA) y la cola
// sap_movimientos. El worker toma movimientos, los manda al Service Layer y
// devuelve el resultado acá. Lógica en ../_shared/sapMovimientos.ts.
//
//   POST /functions/v1/sap-movimientos
//   Authorization: Bearer <SAP_WORKER_TOKEN>      (distinto del de ALAMO)
//
// Secreto a cargar en Supabase (Edge Functions > Secrets): SAP_WORKER_TOKEN.
// Se despliega solo desde GitHub (.github/workflows/deploy-funciones-test.yml).
// ============================================================
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { crearHandlerMovimientos } from '../_shared/sapMovimientos.ts'

const supabase = createClient(
  Deno.env.get('SUPABASE_URL')!,
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  { auth: { persistSession: false } },
)

Deno.serve(
  crearHandlerMovimientos({
    tokenEsperado: Deno.env.get('SAP_WORKER_TOKEN'),
    tomar: async (limite, worker, emisiones) => {
      const { data, error } = await supabase.rpc('sap_mov_tomar', { p_limite: limite, p_worker: worker, p_emisiones: emisiones })
      if (error) throw new Error(error.message)
      return data
    },
    resultado: async (p) => {
      const { data, error } = await supabase.rpc('sap_mov_resultado', { p })
      if (error) throw new Error(error.message)
      return data
    },
    ofsALeer: async (limite) => {
      const { data, error } = await supabase.rpc('sap_ofs_a_leer', { p_limite: limite })
      if (error) throw new Error(error.message)
      return data
    },
    guardarComponentes: async (docEntry, lineas) => {
      const { data, error } = await supabase.rpc('sap_of_componentes_guardar', { p_doc_entry: docEntry, p_lineas: lineas })
      if (error) throw new Error(error.message)
      return data
    },
    nombresFaltantes: async () => {
      const { data, error } = await supabase.rpc('sap_nombres_faltantes', { p_limite: 100 })
      if (error) throw new Error(error.message)
      return data
    },
    guardarNombres: async (nombres) => {
      const { data, error } = await supabase.rpc('sap_nombres_guardar', { p: nombres })
      if (error) throw new Error(error.message)
      return data
    },
    log: (linea) => console.log(linea),
  }),
)
