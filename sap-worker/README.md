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

**Por qué una PC y no la nube:** el Service Layer (`https://c1164u.sl.seidor.cloud:2053/b1s/v2`) solo acepta conexiones desde IP públicas habilitadas por ALAMO / Seidor. Las tablets y Supabase no tienen una IP fija que se pueda habilitar. Además, la clave del usuario de SAP no puede estar en la PWA (todo lo que está en el navegador se puede leer). Queda solo en el `config.json` de esta PC.

## Qué hace, y cuándo

| Origen | Cuándo se genera el recibo |
|---|---|
| Tarea de semielaborado | Al **finalizar** la tarea, por su cantidad. Solo la etapa que fabrica la pieza (pintar una cuba no genera otro recibo) y solo si la pieza salió **OK** en calidad. Con su lote, si el artículo maneja lote. |
| Transformador | Al **aprobarlo laboratorio**, con su N° de serie. Si la parte activa que lleva tiene lote cargado, se usa para emitirla (caso B). |

Por cada recibo:
1. Lee la OF en SAP (estado y líneas).
2. **Caso B:** emite cada componente **manual** con saldo pendiente (`POST /InventoryGenExits`). Emite lo proporcional a lo que se recibe.
   - Si el componente manual **lleva lote o serie en SAP** (lo pregunta a SAP: `GET /Items`) y la PWA no tiene el lote, **no lo emite**: lo emite INELPA a mano en SAP (decisión del 17/12/2026). Queda anotado como «Emitir a mano en SAP» en la PWA y el recibo sigue igual.
3. **Caso A** (y cierre del B): hace el recibo (`POST /InventoryGenEntries`). SAP consume solo los automáticos **en ese momento** (sin recibo no hay consumo automático). El lote / serie del producto se manda solo si SAP lo maneja para ese artículo.
4. Informa a Supabase el N° de documento de SAP, o el error. Planificación lo ve en **Planificación → Envíos a SAP**.

**Errores:**
- Sesión vencida (30 min sin uso): vuelve a hacer `/Login` y repite, solo.
- Sin red o SAP caído: reintenta solo, con espera creciente (1, 2, 4… minutos, máximo 1 hora).
- SAP lo rechaza por los datos (falta de stock `-5002`, lote, período cerrado…): queda en **error** con la explicación. Se corrige (en SAP o en la PWA) y se toca **Reintentar**.

**Sin duplicados:** cada documento lleva el comentario `PWA REC <id>` / `PWA EMI <id> <artículo>`. Si un intento anterior se cortó y no se sabe si llegó, antes de volver a mandar se busca en SAP por ese comentario. Si no se puede verificar, queda **incierto** para revisarlo a mano: nunca se arriesga a duplicar stock.

## Instalación (una sola vez)

Requisitos: una PC de INELPA **siempre encendida**, con **Node.js 20 o más nuevo** (`node --version`), salida a internet y su **IP pública habilitada** en el Service Layer.

1. **Comprobar que la PC llega a SAP** (PowerShell):
   ```powershell
   curl.exe -s ifconfig.me
   curl.exe -s -o NUL -w "%{http_code}" -X POST -H "Content-Type: application/json" -d "{}" https://c1164u.sl.seidor.cloud:2053/b1s/v2/Login
   ```
   El primero muestra la IP pública de la PC (es la que hay que pedirle a ALAMO / Seidor que habiliten).
   El segundo tiene que devolver **400 o 401** (SAP responde: falta usuario y clave). Si devuelve **403**, la IP todavía no está habilitada. Si no devuelve nada, no hay salida a internet o un firewall la corta.
   Ojo: si el proveedor de internet cambia la IP pública (IP dinámica), deja de andar; conviene una IP fija.

2. **Copiar la carpeta `sap-worker`** a la PC (por ejemplo `C:\inelpa\sap-worker`). No necesita `npm install`: usa solo Node.

3. **Crear `config.json`** copiando `config.example.json` y completando:
   - `workerToken`: el mismo valor que el secreto `SAP_WORKER_TOKEN` de Supabase (ver abajo).
   - `sapClave`: la clave del usuario de SAP `pwa`.
   - `nombreWorker`: un nombre para reconocer la PC en la PWA.

   **`config.json` no se sube nunca al repositorio** (está en `.gitignore`). Conviene que solo el usuario que corre el worker pueda leerlo.

4. **Certificado.** Publicado por `seidor.cloud` el certificado es público y no hace falta configurar nada (`tlsInseguro: false`, `caCertificado` vacío). Solo si la prueba del paso 5 dice *self signed* o *unable to verify*:
   - Lo correcto: pedir a ALAMO el certificado (`.pem`) y poner su ruta en `caCertificado`.
   - Nunca dejar `"tlsInseguro": true` en producción.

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

## Pasar el worker a la PC del servidor (instalación definitiva)

Se prueba en una PC cualquiera y después se deja fijo en la PC del servidor de la empresa (siempre prendida).

1. En el servidor: instalar **Node.js LTS** (nodejs.org) y comprobar `node --version` (20 o más).
2. Comprobar que sale con la IP habilitada y que llega a SAP:
   ```powershell
   curl.exe -s ifconfig.me
   curl.exe -s -o NUL -w "%{http_code}" -X POST -H "Content-Type: application/json" -d "{}" https://c1164u.sl.seidor.cloud:2053/b1s/v2/Login
   ```
   La IP tiene que ser **201.235.38.181** y el segundo comando tiene que dar **400 o 401** (no 403).
3. Copiar la carpeta `sap-worker` **con su `config.json`** a `C:\inelpa\sap-worker` (pendrive o carpeta de red; nunca por mail ni chat: tiene la clave de SAP y el token del worker).
4. En `config.json` del servidor, cambiar `nombreWorker` a `SERVIDOR-INELPA` (para reconocerlo en la PWA).
5. Probar: `cd C:\inelpa\sap-worker` y `node worker.mjs --probar-conexion` (dos OK).
6. Que solo puedan leer `config.json` el sistema y los administradores (PowerShell como administrador):
   ```powershell
   icacls C:\inelpa\sap-worker\config.json /inheritance:r /grant:r "SYSTEM:R" "Administradores:F"
   ```
   (En Windows en inglés el grupo es `Administrators`.)
7. Crear la tarea programada (PowerShell **como administrador**):
   ```powershell
   $dir = "C:\inelpa\sap-worker"
   $node = (Get-Command node).Source
   $accion = New-ScheduledTaskAction -Execute $node -Argument "worker.mjs" -WorkingDirectory $dir
   $inicio = New-ScheduledTaskTrigger -AtStartup
   $config = New-ScheduledTaskSettingsSet -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit (New-TimeSpan) -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
   Register-ScheduledTask -TaskName "INELPA SAP Worker" -Action $accion -Trigger $inicio -Settings $config -User "SYSTEM" -RunLevel Highest -Force
   Start-ScheduledTask -TaskName "INELPA SAP Worker"
   ```
8. En la PC donde se probó, **sacar** la tarea para que quede un solo worker:
   ```powershell
   Unregister-ScheduledTask -TaskName "INELPA SAP Worker" -Confirm:$false
   ```
   (Dos workers no mandarían el mismo recibo dos veces —la base reparte la cola—, pero conviene uno solo para no confundirse.)
9. En la PWA, Planificación → Envíos a SAP tiene que decir **"● Enviador a SAP conectado (SERVIDOR-INELPA …)"**.

**Cuando se actualice el worker** (cambios en los `.mjs`): copiar al servidor los archivos `.mjs` nuevos, **sin pisar `config.json`**, y reiniciar la tarea (`Stop-ScheduledTask` / `Start-ScheduledTask -TaskName "INELPA SAP Worker"`).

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
