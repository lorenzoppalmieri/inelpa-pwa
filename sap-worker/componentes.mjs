// ============================================================
// COMPONENTES MANUALES CON LOTE DE CADA OF (v2.93)
//
// La PWA tiene que pedir el lote de los componentes de emisión manual, pero no
// sabe cuáles son: las recetas que manda SAP casi no traen ese dato. El worker lo
// lee de la OF (ProductionOrders) y del maestro (Items) y se lo pasa.
// ============================================================
const esSi = (v) => v === true || /^(tyes|y|yes)$/i.test(String(v ?? ''))

/**
 * @param sl    ServiceLayer (pedir)
 * @param cache Map itemCode -> lleva lote (dura lo que el proceso)
 * @returns lista de líneas, o null si SAP no contestó (se reintenta después)
 */
export async function leerComponentes(sl, docEntry, cache) {
  const r = await sl.pedir('GET', `/ProductionOrders(${Number(docEntry)})?$select=AbsoluteEntry,ProductionOrderLines`)
  if (r.status === 404) return []            // no existe en SAP (OF de prueba)
  if (r.status !== 200 || !Array.isArray(r.data?.ProductionOrderLines)) return null
  const out = []
  for (const l of r.data.ProductionOrderLines) {
    if (!/manual/i.test(String(l.ProductionOrderIssueType ?? ''))) continue
    if (l.ItemType && !/item/i.test(String(l.ItemType))) continue
    if (!(Number(l.PlannedQuantity ?? 0) - Number(l.IssuedQuantity ?? 0) > 1e-6)) continue   // ya emitido en SAP
    if (!(Number(l.BaseQuantity) > 0)) continue
    if (!cache.has(l.ItemNo)) {
      const i = await sl.pedir('GET', `/Items('${encodeURIComponent(String(l.ItemNo).replace(/'/g, "''"))}')?$select=ItemCode,ManageBatchNumbers,InventoryUOM`)
      if (i.status !== 200) return null
      cache.set(l.ItemNo, { lote: esSi(i.data?.ManageBatchNumbers), uom: i.data?.InventoryUOM ?? null })
    }
    const art = cache.get(l.ItemNo)
    if (!art.lote) continue
    out.push({ linea: l.LineNumber, itemCode: l.ItemNo, nombre: l.ItemName ?? null, porUnidad: Number(l.BaseQuantity), uom: art.uom, almacen: l.Warehouse ?? null })
  }
  return out
}

/**
 * v2.96: descripción de los insumos que SAP no manda como artículo.
 * @param sinNombre Set de códigos que SAP no conoce: no se vuelven a pedir.
 * @returns { codigo: descripcion } con lo que se pudo leer
 */
export async function leerNombres(sl, codigos, sinNombre) {
  const out = {}
  for (const c of codigos) {
    if (sinNombre.has(c)) continue
    const r = await sl.pedir('GET', `/Items('${encodeURIComponent(String(c).replace(/'/g, "''"))}')?$select=ItemCode,ItemName`)
    if (r.status === 200 && String(r.data?.ItemName ?? '').trim()) out[c] = String(r.data.ItemName).trim()
    else if (r.status === 200 || r.status === 404) sinNombre.add(c)
    else break                                  // SAP no contesta: se sigue en la próxima
  }
  return out
}
