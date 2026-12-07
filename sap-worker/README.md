# Worker de SAP — movimientos de producción PWA → SAP B1

Manda a SAP los **recibos de producción** de lo que se termina en la PWA, con las **emisiones de componentes manuales** cuando la receta las tiene. Sigue el documento de ALAMO *Alcance_ServiceLayerSAP_INELPA*.

```
tablet: finaliza tarea ──┐
laboratorio: aprueba ────┴─> Supabase: cola sap_movimientos
                                   │  (Edge Function sap-movimientos)
                                   ▼
             ESTE WORKER (PC de INELPA con acceso a la red de SAP)
                                   │  Service Layer: /Login, /ProductionOrders,
                                   ▼  /InventoryGenExits, /InventoryGenEntries
                                 SAP B1
```

**Por qué una PC y no la nube:** el Service Layer (`sapha-inelpa:50000`) solo se alcanza desde la red de SAP. Ni las tablets ni Supabase llegan. Además, la clave del usuario de SAP no puede estar en la PWA (todo lo que está en el navegador se puede leer). Queda solo en el `config.json` de esta PC.

## Qué hace, y cuándo

| Origen | Cuándo se genera el recibo |
|---|---|
| Tarea de semielaborado | Al **finalizar** la tarea, por su cantidad. Solo la etapa que fabrica la pieza (pintar una cuba no genera otro recibo) y solo si la pieza salió **OK** en calidad. Con su lote, si el artículo maneja lote. |
| Transformador | Al **aprobarlo laboratorio**, con su N° de serie. Si la parte activa que lleva tiene lote cargado, se usa para emitirla (caso B). |

Por cada recibo:
1. Lee la OF en SAP (estado y líneas).
2. **Caso B:** emite cada componente **manual** con saldo pendiente (`POST /InventoryGenExits`), con lote si lo maneja. Emite lo proporcional a lo que se recibe.
3. **Caso A** (y cierre del B): hace el recibo (`POST /InventoryGenEntries`). SAP consume solo los automáticos.
4. Informa a Supabase el N° de documento de SAP, o el error. Planificación lo ve en **Planificación → Envíos a SAP**.

**Errores:**
- Sesión vencida (30 min sin uso): vuelve a hacer `/Login` y repite, solo.
- Sin red o SAP caído: reintenta solo, con espera creciente (1, 2, 4… minutos, máximo 1 hora).
- SAP lo rechaza por los datos (falta de stock `-5002`, lote, período cerrado…): queda en **error** con la explicación. Se corrige (en SAP o en la PWA) y se toca **Reintentar**.

**Sin duplicados:** cada documento lleva el comentario `PWA REC <id>` / `PWA EMI <id> <artículo>`. Si un intento anterior se cortó y no se sabe si llegó, antes de volver a mandar se busca en SAP por ese comentario. Si no se puede verificar, queda **incierto** para revisarlo a mano: nunca se arriesga a duplicar stock.

## Instalación (una sola vez)

Requisitos: una PC de INELPA **siempre encendida**, con **Node.js 20 o más nuevo** (`node --version`) y acceso a `sapha-inelpa:50000`.

1. **Comprobar que la PC llega a SAP** (PowerShell):
   ```powershell
   Test-NetConnection sapha-inelpa -Port 50000
   ```
   Tiene que decir `TcpTestSucceeded : True`. Si dice `False`: falta VPN, DNS (el nombre `sapha-inelpa` tiene que resolverse) o permiso de firewall.

2. **Copiar la carpeta `sap-worker`** a la PC (por ejemplo `C:\inelpa\sap-worker`). No necesita `npm install`: usa solo Node.

3. **Crear `config.json`** copiando `config.example.json` y completando:
   - `workerToken`: el mismo valor que el secreto `SAP_WORKER_TOKEN` de Supabase (ver abajo).
   - `sapClave`: la clave del usuario de SAP `pwa`.
   - `nombreWorker`: un nombre para reconocer la PC en la PWA.

   **`config.json` no se sube nunca al repositorio** (está en `.gitignore`). Conviene que solo el usuario que corre el worker pueda leerlo.

4. **Certificado.** El Service Layer suele tener un certificado propio. Si la prueba del paso 5 dice *self signed* o *unable to verify*:
   - Lo correcto: pedir a ALAMO el certificado (`.pem`) y poner su ruta en `caCertificado`.
   - Para probar dentro de la red de SAP: `"tlsInseguro": true`.

5. **Probar la conexión** (no manda nada a SAP):
   ```powershell
   cd C:\inelpa\sap-worker
   node worker.mjs --probar-conexion
   ```
   Tienen que salir los dos **OK**: Supabase y SAP.

6. **Dejarlo corriendo** con el Programador de tareas de Windows:
   - Crear tarea → "Ejecutar tanto si el usuario inició sesión como si no".
   - Desencadenador: **Al iniciar el sistema**.
   - Acción: programa `node`, argumentos `worker.mjs`, iniciar en `C:\inelpa\sap-worker`.
   - Configuración: "Si la tarea no se está ejecutando, reiniciarla" cada 1 minuto.

   Alternativa: una tarea cada 5 minutos con `node worker.mjs --una-vez`.

   Nunca corren dos a la vez en la misma PC (`worker.lock`).

## Secreto del worker en Supabase

El worker se identifica ante Supabase con su **propio** token, distinto del de ALAMO.

1. Generarlo en PowerShell (no se muestra; queda copiado):
   ```powershell
   $b = New-Object byte[] 36; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); (-join ($b | ForEach-Object { $_.ToString('x2') })) | Set-Clipboard
   ```
2. Supabase → INELPA-TEST → Edge Functions → **Secrets** → nuevo secreto `SAP_WORKER_TOKEN` → pegar.
3. Pegar el mismo valor en `workerToken` del `config.json`.

## Registros

Cada día queda un archivo en `logs/worker-AAAA-MM-DD.log` con lo que se mandó y lo que contestó SAP. La clave de SAP y los tokens nunca se escriben en el log.
