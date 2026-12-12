# Amazon recovery: auditoría de señal de reabastecimiento

Fecha de auditoría: 2026-12-12  
Proyecto BIKEBEAT: `iavhoqezxcfdefbyspmq`  
Proyecto ODKL: `yqoixzjoehxsozrxaktb`  
Alcance: lectura de catálogo, columnas, índices, triggers y funciones existentes. No se modificaron datos ni configuración.

## Conclusión

**No hace falta crear un cron nuevo para detectar entradas de inventario.** Ambos proyectos ya tienen una ruta de eventos de stock:

1. Un cambio real de `products.stock` inserta un evento en `private.inventory_sync_outbox`.
2. Un trigger `AFTER INSERT` sobre esa outbox llama a `private.notify_inventory_sync_event()`.
3. La función hace `net.http_post` hacia la Edge Function BIKEBEAT `inventory-sync-event-notify`, enviando `database_key`, `sku` y `event_id`.
4. La notificación se procesa en segundo plano y hoy activa el flujo existente de sincronización de inventario/marketplaces.

Esto está instalado en **BIKEBEAT y ODKL**. El trigger de ODKL también apunta a la función de notificación del proyecto BIKEBEAT; por tanto, una entrada de stock en cualquiera de las dos bases puede llegar al mismo punto de coordinación.

## Evidencia de esquema

### Outbox de BIKEBEAT y ODKL

Ambas bases tienen `private.inventory_sync_outbox` con:
- `database_key`, `product_id`, `sku`
- `old_stock`, `new_stock`, `event_type`, `source_table`
- `transaction_id`
- `status`, `attempts`, `next_retry_at`, `last_error`
- `created_at`, `processed_at`, `updated_at`

Índices existentes:
- `inventory_sync_outbox_pending_idx(status, next_retry_at, created_at)` para estados `pending/failed`.
- `inventory_sync_outbox_product_idx(product_id, created_at DESC)`.

Los triggers de `products` insertan eventos cuando el stock cambia; no se debe insertar manualmente un evento de prueba en producción porque eso dispara efectos de sincronización.

### Notificación

En BIKEBEAT:
- Trigger: `inventory_sync_outbox_notify_bikebeat`.
- Función: `private.notify_inventory_sync_event()`.
- Destino: `/functions/v1/inventory-sync-event-notify` del proyecto BIKEBEAT.

En ODKL:
- Trigger: `inventory_sync_outbox_notify_odkl`.
- La función usa el mismo destino BIKEBEAT y envía el `database_key` del evento.

La llamada HTTP usa un secreto de Vault y timeout de 5 segundos. Si falla, la función emite un WARNING y no aborta la transacción de inventario. Por eso la notificación es una señal rápida, pero no debe considerarse garantía de procesamiento; la outbox conserva el evento para su flujo actual.

### Consumidor actual

La Edge Function activa `inventory-sync-event-notify`:
- valida el secreto;
- agrupa eventos por base/SKU mediante un debounce de 2.5 segundos;
- ejecuta sincronización TikTok para BIKEBEAT y llama a `inventory-sync-controlled-worker`;
- no procesa incidencias Amazon ni debe marcar una incidencia Amazon como resuelta.

La función `read_inventory_sync_outbox_preview` lee solo eventos `pending`; `complete_inventory_sync_outbox_events` cierra eventos de sincronización existentes. **La recuperación Amazon no debe consumir ni completar estos eventos**, porque pertenecen a otro flujo.

## Diseño seguro recomendado para Amazon

Reutilizar la notificación actual como disparador, sin añadir cron:

1. Añadir en el futuro una operación pequeña e idempotente de “despertar incidencias” por `database_key + SKU`. Debe ejecutarse desde el flujo de notificación ya existente, sin cambiar el consumidor de publicaciones ni confirmar sus eventos.
2. Solo considerar incidencias Amazon en estado `waiting_stock` para ese SKU y base afectada. Un evento de stock no debe cambiar directamente el estado a “descontado” ni iniciar una segunda transferencia.
3. El worker Amazon debe volver a consultar el stock real de BIKEBEAT y ODKL y aplicar la reserva de seguridad de 1 pieza; nunca confiar únicamente en `new_stock` del evento.
4. Enviar a reintento únicamente cuando el stock combinado realmente cubra la cantidad requerida y la reserva. Si no alcanza, conservar `waiting_stock` sin llamadas repetidas a SP-API.
5. Usar `event_id` como clave de idempotencia del despertar; notificaciones repetidas del mismo cambio no deben generar intentos duplicados.
6. Mantener separada la cola de incidencias Amazon de `inventory_sync_outbox`. La outbox es el aviso de cambio de stock, no el ledger de transferencias ni el registro de incidencias.
7. Si el aviso HTTP falla, la incidencia no se pierde: debe existir una vía de conciliación de bajo costo basada en la outbox existente o revisión manual, no un polling frecuente nuevo.

## Guardas que no deben cambiar

- FBA sigue siendo solo informativo y nunca descuenta stock.
- Solo Easy Ship/Flex México elegibles continúan el proceso de descuento.
- No iniciar un nuevo intento si una transferencia anterior está en `debited` o `compensation_pending`.
- `compensated` requiere movimiento real de entrada ODKL; una falta de stock nunca significa compensación.
- Una salida ODKL confirmada debe tener su entrada BIKEBEAT correspondiente o una incidencia explícita de conciliación.
- No reproducir en lote pedidos históricos por el solo hecho de que llegue una entrada de stock.

## Límites de esta auditoría

- No hay `psql`, Docker, Supabase CLI ni Deno disponibles en el entorno local; por tanto, no se ejecutaron pruebas PostgreSQL reales ni de Edge Runtime.
- No se insertaron movimientos, eventos de outbox, incidencias ni transferencias.
- No se modificaron tablas, funciones, triggers, cron, secretos ni Edge Functions.
- No se desplegó nada y no se creó una rama/proyecto Supabase.

## Próximo paso técnico

Definir la operación idempotente de despertar y probarla con simulaciones locales de:
- evento repetido;
- entrada de stock insuficiente tras reserva;
- entrada suficiente en BIKEBEAT;
- entrada suficiente solo en ODKL;
- stock que vuelve a bajar antes de que el worker reclame la incidencia;
- dos eventos concurrentes para el mismo SKU;
- notificación HTTP fallida con evento aún presente en outbox.

Después de esas pruebas, revisar transacciones y bloqueos SQL antes de preparar cualquier migración.