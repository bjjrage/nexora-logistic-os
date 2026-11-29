# Modalidades del portal cliente

- Los clientes empiezan en **Logística y distribución**. Administración habilita y audita **Comercial y fulfillment** en la ficha del cliente.
- La sesión del portal se resuelve por cuenta activa, organización y cliente. Las rutas comerciales revalidan el permiso con la modalidad vigente del cliente. Las mutaciones comerciales y los cambios de modalidad usan la misma serialización de comandos.
- El cambio a logística queda bloqueado mientras existan traslados sin cerrar, ventas sin finalizar o reembolsos pendientes. Las integraciones existentes de pago y emisión fiscal conservan sus operaciones sobre ventas existentes bajo sus credenciales y permisos actuales.
- Al conectar MANU o un canal, exigí modalidad comercial vigente y autorización explícita del canal antes de emitir credenciales, leer el catálogo comercial, procesar mensajes o iniciar un checkout. Aplicá el mismo gate al recibir webhooks y al ejecutar trabajos en cola. Ante cliente desconocido, archivado o modalidad inválida, denegá la capacidad comercial. La modalidad comercial por sí sola no activa bot ni canales.
