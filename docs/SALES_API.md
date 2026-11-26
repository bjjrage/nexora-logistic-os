# Contrato comercial NX-03

La integración consulta, cotiza y envía la aceptación explícita del comprador. Nexora calcula los importes y decide si puede reservar. El panel Ventas muestra trazabilidad y permite cancelar antes de carga según las reglas de inventario.

## Autenticación y configuración

El proceso lee dos variables privadas con listas JSON. Sin credenciales válidas, las rutas de integración rechazan la solicitud. Sin política válida, cobertura y cotización quedan bloqueadas.

- **NEXORA_SALES_CREDENTIALS**. Cada registro lleva `kind` (`CHECKOUT` o `PAYMENT`), `id`, `orgId`, `clientId` y `tokenHash` (SHA-256 hexadecimal). `PAYMENT` lleva también `provider` (código en minúsculas). Cada `id` corresponde a un usuario técnico de Operaciones deshabilitado para login en la organización. Los IDs y tokens no pueden compartirse. Usar tokens aleatorios de 32 bytes codificados como base64url. Para revocar, retirar el registro.
- **NEXORA_SALES_POLICIES**. Por comercio, `orgId`, `clientId`, `reservationMinutes` y `zones` con entradas `{code, freightPyg}`. Los códigos son únicos y usan mayúsculas, números, guion o guion bajo. Configurar valores aprobados en PYG enteros. El integrador debe seleccionar el código configurado que corresponde al destino. El OS comprueba cobertura por código y aplica su tarifa fija. La política no geocodifica direcciones ni verifica capacidad de una ventana.
- **Headers**. En integración, `Authorization: Bearer <token>`. En POST, también `Content-Type: application/json` y `X-Requested-With: logistics-os`. Las sesiones del OS y del portal se usan para las respectivas vistas y excepciones autorizadas.

## Rutas de checkout

| Método y ruta | Entrada |
|---|---|
| `GET /api/commerce/catalog` | `q`, `limit`, `offset` opcionales. Catálogo activo del comercio autenticado. |
| `GET /api/commerce/stock` | `sku`. Precio, estado y stock vendible NEXORA. |
| `GET /api/commerce/coverage` | `zone`. Devuelve flete y minutos de reserva si la zona está cubierta. |
| `POST /api/commerce/quotes` | `commandId`, `sourceRef`, `buyerName`, `buyerPhone`, `destination`, `coverageZone`, `deliveryDate` (YYYY-MM-DD), `windowStart` y `windowEnd` opcionales en HH:mm, `lines: [{sku, quantity}]`. |
| `POST /api/commerce/quotes/:id/confirm` | `commandId`, `accepted: true`, `confirmationRef`, `totalPyg`. |
| `GET /api/commerce/orders/:id` | `id` comercial devuelto por la cotización. Incluye `orderId` operativo desde la confirmación. |
| `POST /api/commerce/orders/:id/cancel` | `commandId`, `reason`. |

El servidor deriva el comercio del token. La cotización valida saldo, actividad, precio y zona. Conserva un total sin crear reserva. La confirmación vuelve a validar precio, flete, política y saldo. Crea y reserva un único pedido operativo en una transacción. Para recotizar, usar una referencia de cotización y un comando nuevos, y obtener otra aceptación. `confirmationRef` identifica la compra aceptada y no puede habilitar dos órdenes.

`commandId` es un UUID. Reintentar el mismo comando con el mismo cuerpo para reproducir su respuesta histórica. Consultar el estado actual con GET. Después del vencimiento, la verificación de pago queda bloqueada y el proceso de expiración libera stock. La cancelación de una venta pagada usa el estado `REFUND_PENDING` previo y conserva la referencia. Las devoluciones operativas siguen su flujo vigente.

## Acreditación NX-06

`POST /api/integrations/nx06/orders/:id/payment` con credencial PAYMENT del comercio y cuerpo `{commandId, reference, currency: "PYG", amountPyg}`. El proveedor se deriva de la credencial. El futuro integrador debe validar la acreditación y la vinculación con el pedido en el proveedor antes de invocar esta ruta. El OS valida autorización, importe, moneda, vencimiento, pedido reservado y unicidad de referencia. Mientras espera esa confirmación, los controles de despacho impiden asociar, cargar o mover la mercadería. Un evento repetido conserva el pedido operativo inicial.

## Monitoreo

`GET /api/sales[/:id]` con sesión de Operaciones o Administración y `GET /api/customer-data/sales[/:id]` con sesión del comercio. Las colecciones reciben `limit` y `offset`. El portal omite identidad interna y referencias de acreditación. Operaciones conserva `POST /api/sales/:id/cancel` para excepciones previas a carga.

La prueba PostgreSQL y Chromium usa un cliente automatizado y un evento de contrato local. Queda pendiente la acreditación de un proveedor real con NX-06 y la carga de las políticas comerciales aprobadas Q04/Q07 para operar.
