# Integración de Panel, Ventas y FacturaSend con Proveedores

## Versiones de la base

La integración conserva la versión interna **29 para Proveedores y Gastos**, ya publicada en `main`. Panel, catálogo y ventas usan 24–27. FacturaSend pasa de la versión 29 de su rama de desarrollo a la **30**. El conjunto esperado por PostgreSQL es **1–27, 29 y 30**; no existe una migración 28 en este conjunto.

El SQL de creación fiscal conserva sus tablas, restricciones y permisos. La migración PostgreSQL mantiene el nombre `20261128015434_fiscal_invoices.sql` y registra 30. SQLite usa `030_fiscal_invoices.sql`. La migración publicada de Proveedores permanece intacta.

## Bases de desarrollo existentes

SQLite reconoce dentro de la transacción de arranque únicamente el legado conocido: versiones 1–27 y 29, las tres tablas fiscales y sus índices con el DDL esperado, ninguna tabla de Proveedores y ninguna versión 30. Cambia la entrada del historial fiscal de 29 a 30 y luego aplica Proveedores 29. No recrea las tablas fiscales ni modifica facturas, CDC, XML, PDF o secuencias. La transacción completa se revierte si falla cualquier migración.

La preparación PostgreSQL local realiza esa reconciliación antes de recorrer los archivos pendientes. Esto es necesario porque `public.test_migrations` conserva el nombre del archivo fiscal ya ejecutado. Se verifica el conjunto de versiones, tablas, columnas e índices antes de mover la entrada interna 29 a 30. El historial por nombre permanece intacto. Estados parciales o ambiguos provocan un error y requieren inspeccionar una copia; no se eliminan datos para continuar.

Con el proceso de desarrollo detenido y una copia de respaldo, `npm run test:isolated` prepara la base local y aplica las pendientes. Para ejecutar solamente la reconciliación:

```sh
# PG_TEST_ADMIN_URL debe estar cargada privadamente y apuntar a localhost/nexora_test.
node scripts/reconcile-legacy-fiscal-dev.ts
```

Después deben aplicarse las migraciones pendientes antes de iniciar la versión integrada. El comando rechaza conexiones remotas y nombres ajenos a `nexora_test`. La versión antigua de la aplicación ya no es compatible con el historial reconciliado.

## Despliegue PostgreSQL

El backend verifica el historial antes de abrir el puerto; no aplica migraciones en producción. Una base `main` con 1–23 y 29 necesita 24–27 y 30, además de las correcciones suplementarias del conjunto de integración, antes de arrancar el backend integrado. Estas migraciones deben validarse sobre una copia aislada y coordinarse con el despliegue. Un reinicio del backend anterior contra el nuevo historial tampoco pasa su verificador estricto; una reversión de aplicación necesita un candidato compatible con el esquema ampliado.

La compatibilidad de desarrollo no constituye una autorización para ejecutar cambios de base en producción. Esta integración tampoco activa la emisión fiscal productiva: FacturaSend conserva sus controles de desarrollo desconectado.
