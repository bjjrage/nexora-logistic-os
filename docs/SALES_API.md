# Ventas del OS

## Flujo de operaciones

1. Administración u Operaciones registra comprador, comercio, entrega, zona, flete, SKU, cantidades y minutos de reserva. El operador confirma cobertura y capacidad manualmente.
2. El OS toma precios en vivo del catálogo y devuelve el total en PYG. Se registra la aceptación explícita del comprador. Si un precio cambió, emitir una nueva cotización y pedir aceptación otra vez.
3. El OS crea y reserva un único pedido de inventario en la misma transacción. Mientras el pago está pendiente, la orden queda fuera de las colas de ruteo y la base impide asignar, cargar, despachar o vincular los bultos a QuadMinds.
4. El operador autorizado registra fuente, referencia e importe exacto tras verificar acreditación. El OS registra actor y fecha de verificación. El pedido queda habilitado para la preparación y el despacho existentes.
5. Al vencer, el proceso del OS libera el pedido pendiente de pago. La verificación tardía queda bloqueada. La cancelación antes de carga usa la desreserva existente y conserva el historial. Si hubo pago verificado, queda reembolso pendiente para el comercio. Desde la carga se usa el circuito de incidencias y retornos vigente.

Los minutos de reserva son obligatorios en cada cotización. Corresponden a la política operativa elegida para esa venta. El proceso del OS verifica vencimientos al iniciar y cada 30 segundos. El pago vencido se bloquea incluso entre dos verificaciones.

## API

| Ruta | Entrada o alcance |
|---|---|
| `POST /api/sales/quotes` | `commandId`, `clientId`, `origin` (`MANUAL` o `API`), `sourceRef`, `buyerName`, `buyerPhone`, `destination`, `coverageZone`, `coverageConfirmed: true`, `deliveryDate`, ventana opcional `windowStart` y `windowEnd`, `freightPyg`, `reservationMinutes`, `lines: [{sku, quantity}]`. |
| `POST /api/sales/:id/confirm` | `commandId`, `accepted: true`, `confirmationRef`, `totalPyg`. Devuelve el pedido operativo enlazado y el vencimiento. |
| `POST /api/sales/:id/payment/verify` | `commandId`, `reference`, `source`, `amountPyg`. Importe y referencia responden a la acreditación verificada por el operador. |
| `POST /api/sales/:id/cancel` | `commandId`, `reason`. |
| `GET /api/sales[/:id]` | Consulta de ventas. La colección acepta `limit` y `offset`, y devuelve `items` y `hasMore`. |
| `GET /api/customer-data/sales[/:id]` | Consulta del comercio autenticado. Omite referencias bancarias y datos de auditoría interna. |

Las mutaciones requieren sesión `ADMIN` u `OPERATIONS`. Los comandos repetidos con el mismo UUID y contenido devuelven la respuesta registrada. Una referencia de origen es única por comercio y origen. La API identifica comprador y comercio, aplica el ámbito de la sesión y deriva precio y saldo desde el OS. Para un futuro bot, la integración deberá autenticarse por un principal autorizado y conservar estas mismas reglas.
