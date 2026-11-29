# FacturaSend en desarrollo

La pestaña **Facturas de desarrollo** de Facturación requiere sesión ADMIN. Conserva las proformas y su referencia PF. El emisor previsto para producción es NEXORA. El emisor que devuelve el tenant de desarrollo se registra como tal en el documento de desarrollo.

## Entradas

- `GET /api/billing/fiscal?offset=0` lista documentos y requisitos locales. `GET /api/billing/fiscal/:id` recupera el documento.
- `POST /api/billing/fiscal/:id` guarda `{revision, data}`. El ID UUID permanece estable en guardados y reintentos. La revisión inicial es cero. Comercio y receptor fiscal son distintos. Para mercadería con SKU de inventario, se requiere el circuito de Ventas. Guardar o emitir no crea pedidos ni movimientos de stock, ni registra cobros.
- `POST /api/billing/fiscal/sale/:id/data` registra los datos fiscales faltantes de una venta existente. Cuerpo `{receiver, presence, paymentType, lines: [{productId, vatRate, unit}], freight}`. `receiver` es `{kind:"CI", number}` o `{kind:"RUC", number, taxpayerType}`. `freight` es `{vatRate, unit}` cuando el flete es positivo o `null`. La captura ADMIN cubre datos ausentes en NX-03 y puede venir de una futura fuente fiscal de confianza. El OS toma el nombre, comercio, productos, cantidades, precios, flete, total y estado desde Ventas.
- `POST /api/billing/fiscal/sale` con `{saleId}` prepara la factura desde Ventas. `POST /api/billing/fiscal/:id/issue` con `{revision}` solicita la emisión del documento revisado.
- `POST /api/integrations/nx06/orders/:id/invoice` con `{}` solicita emisión para esa misma venta. Usa el flujo de identidad de integraciones NX-03 con una entrada `kind:"FISCAL"` en `NEXORA_SALES_CREDENTIALS`, un usuario técnico de Operaciones deshabilitado para login y un comercio activo. La credencial no puede usarse para checkout, cobro ni administración. El cuerpo no recibe datos fiscales ni importes y solo devuelve ID, venta, estado y referencias. No hay disparador automático.
- En los POST se requiere `X-Requested-With: logistics-os`, además de JSON y la sesión o credencial correspondiente.

## Desarrollo y recuperación

- Configuración privada del servidor mediante `FACTURASEND_DEV_ORG_ID`, `FACTURASEND_DEV_TENANT`, `FACTURASEND_DEV_BEARER`, `FACTURASEND_DEV_ISSUER_RUC`, `FACTURASEND_DEV_ESTABLISHMENT`, `FACTURASEND_DEV_POINT`, `FACTURASEND_DEV_FIRST_NUMBER` y `FACTURASEND_DEV_OFFLINE_VERIFIED_UNTIL` (fecha y hora ISO). Cargar el Bearer completo tal como funcionó. La vigencia documenta una comprobación real del modo desconectado en la consola. El primer número corresponde a una secuencia disponible y reservada para esta integración en ese establecimiento y punto.
- Antes de crear, el adaptador consulta `GET /system/backend/params` y valida emisor, actividad, timbrado y establecimiento. `configSetApi.test` no decide el ambiente. Las solicitudes reales se limitan a desarrollo y se crean con `draft=true` en FacturaSend. Un borrador de desarrollo no representa aprobación SIFEN.
- El OS envía precios con IVA incluido, en PYG enteros, con la tasa y el código de afectación por línea. La condición manual admite contado en efectivo o transferencia, y crédito a plazo. NX-03 registra ventas confirmadas de prepago. Sus datos fiscales deben especificar el medio efectivamente acreditado.
- La transacción reserva número y guarda el estado `SUBMITTING` antes de contactar al proveedor. Una venta obtiene un único documento por organización, compartido entre el panel y el comando. Ante timeout o reinicio, la emisión queda incierta para conciliación. `POST /api/billing/fiscal/:id/reconcile` consulta por CDC o por número y verifica la referencia local en el XML antes de asociar un CDC recuperado. Una respuesta ausente o ambigua conserva el número y la incertidumbre, sin reapertura ni reenvío.
- `GET /api/billing/fiscal/:id/files/xml` y `GET /api/billing/fiscal/:id/files/pdf` conservan y descargan el archivo recuperado. FacturaSend documenta `GET /de/xml/:cdc` y `POST /de/pdf` para la obtención.
- La prueba real requiere el Bearer completo, parámetros fiscales válidos y datos privados de numeración. El tenant observado estaba desconectado, con producción apagada, actividad y número de timbrado vacíos, fecha del timbrado sin valor utilizable y certificado marcado vencido. Se debe corroborar con FacturaSend qué requisitos aplican al borrador desconectado antes de la primera emisión real.

Referencias oficiales:
- [Parámetros del emisor](https://facturasend.com.py/documentacion/consultar-parametros-del-contribuyente/)
- [Creación por lote](https://facturasend.com.py/documentacion/crear-un-nuevo-documento-electronico/)
- [Estructura de la factura](https://facturasend.com.py/documentacion/estructura-json-de-un-de/)
- [Numeración](https://facturasend.com.py/documentacion/requisitos-de-cambios/)
- [Recuperación por número](https://facturasend.com.py/documentacion/consultar-un-documento-por-numero/)
- [XML](https://facturasend.com.py/documentacion/obtener-xml-del-de/) y [KuDE](https://facturasend.com.py/documentacion/obtener-kude-del-de/)
