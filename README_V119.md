# V119 - Mejoras en Productos y Kits virtuales

Basada en el ZIP proporcionado: InventarioOnline_V118_Amazon_EasyShip_Movimientos.

## Cambios
1. **Módulo Productos:** se agregó el botón "Eliminar producto" dentro del panel de edición. Solo está disponible para administradores.
2. **Borrado protegido:** antes de borrar se revisan referencias en movimientos, devoluciones/mermas, recetas de kits, componentes de kits, asociaciones Amazon y partidas de pedidos Amazon. Si alguna consulta falla o existe una referencia, el borrado se cancela. En ese caso se puede cambiar el producto a Inactivo para conservar historial.
3. **Kits virtuales:** el selector de SKU componente se sustituyó por un campo de búsqueda donde se puede escribir SKU o descripción. Muestra coincidencias y permite seleccionar el producto. Al editar recetas existentes, se muestra el componente ya seleccionado.
4. **Validación:** no permite guardar una fila con texto escrito pero sin haber seleccionado una coincidencia.
5. **Caché:** se incrementó el nombre de caché del service worker a V119 para forzar la descarga de los archivos actualizados.

## Sin cambios funcionales
- No se modificó la lógica de cálculo de kits ni la reserva de seguridad.
- No se modificaron procesos de sincronización ni movimientos de Amazon Easy Ship, Amazon Flex/FBA, Mercado Libre o TikTok.
- No requiere migración SQL.

## Publicación y prueba
Subir a Vercel el contenido de la carpeta `v27` (no la carpeta contenedora). Después recargar con Ctrl+F5.
Probar la búsqueda de un SKU conocido en Kits virtuales y confirmar que la receta se guarda y vuelve a cargar. Para probar borrado, usar un producto de prueba sin movimientos ni asociaciones; los productos con historial deben quedar protegidos.
