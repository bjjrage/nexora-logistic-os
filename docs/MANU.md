# MANU · NX-04

## Operación

Administración asigna el panel en Clientes → ficha → Modalidad de servicio → Habilitar panel comercial. Ambos perfiles usan la misma dirección de ingreso. Las cuentas de mayoristas conservan su acceso y el panel Comercial habilita MANU y la compra por enlace. Mi bot configura identidad, tono, instrucciones y activación. Configuración muestra el límite mensual, los tokens confirmados y el importe reservado cuando el proveedor todavía no entregó una medición. El límite inicial es USD 0.

Conversaciones permite tomar la atención, responder y devolverla a MANU. El servidor vuelve a validar el estado antes de publicar una respuesta de Luna. La bandeja y la página de compra permiten actualizar la conversación.

Desde Productos, el comercio crea un enlace en la fila del artículo o variante. Cada enlace abre el formulario de una única variante. Cada comprador recibe una sesión privada y separada. El formulario cotiza y confirma mediante NX-03. Una consulta a MANU usa el SKU y el progreso del formulario. Los datos compartidos con el formulario quedan guardados en la sesión de compra. La compra sigue disponible si MANU está pausado, falla o alcanza el tope de consumo. La cotización y la reserva usan NX-03. El despacho queda sujeto al prepago verificado en NX-03.

## Configuración

- `NEXORA_NX04_OPENAI_API_KEY` es la credencial privada de OpenAI para `gpt-6-luna`.
- `NEXORA_SALES_CREDENTIALS` requiere una identidad CHECKOUT vigente por comercio que emita enlaces. NX-03 conserva sus permisos y credenciales.
- `NEXORA_SALES_POLICIES` define los códigos de zona y los fletes. `NEXORA_NX04_ZONES_FILE` contiene la versión y los polígonos aprobados por comercio. `ROUTING_NOMINATIM_URL` apunta al servicio en loopback. La falta de datos aprobados o de una dirección exacta impide cotizar.
- La estimación usa tarifa estándar global de USD 0,10 por millón de tokens de entrada y USD 0,50 por millón de salida con caché automática deshabilitada. Las llamadas reservan presupuesto antes de generar y concilian contra el consumo de la respuesta. [Modelo y tarifas](https://developers.openai.com/api/docs/models/gpt-6-luna)

## Reutilización

Mestiza permanece como origen de solo lectura. De AutoLeadBot se adaptó el control de conversación por hilo con toma humana y reactivación manual. Su servicio de conversaciones depende de Twilio y configuración de negocio propia. La persistencia, los permisos y el catálogo de MANU usan el OS. El adaptador de Luna, la recuperación versionada por SKU y la validación Nominatim se recuperaron del trabajo local de NX-04.

## QA privada

Compilar con `npm run build:portal`. Con Nominatim local y la credencial inyectada en el proceso, `node scripts/nx04-qa.ts` abre un selector local sin contraseña en `http://127.0.0.1:3054/__qa` y crea dos comercios sintéticos. El selector pertenece al servidor privado de QA. Los accesos y datos quedan en `.local/nx04-qa`. Las tarifas y geometrías sintéticas están limitadas a QA. Los polígonos INE piloto requieren aprobación para uso operativo.
