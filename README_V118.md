# V118 - Eliminación segura de productos y búsqueda de SKU en kits virtuales

Cambios:
- Se agregó **Eliminar producto** dentro del panel Editar de cada producto; solo Administrador puede usarlo.
- Antes de borrar, se comprueba si existen movimientos, devoluciones/mermas, recetas o componentes de kits, asociaciones Amazon o partidas de pedidos Amazon.
- Si existe cualquier referencia, la eliminación se bloquea y se indica desactivar el producto para conservar historial e integraciones.
- En Kits virtuales, los SKU componentes ahora se buscan tecleando SKU o descripción y seleccionando una coincidencia, en vez de recorrer un selector largo.
- La selección conserva el identificador del producto y la cantidad por kit.
- Se conservan el cálculo de kits, la reserva de seguridad y los procesos de marketplaces.
- No requiere migración SQL.

Publicación:
1. Descomprimir el ZIP.
2. Subir a Vercel el contenido de la carpeta `v27` (no la carpeta contenedora).
3. Recargar Inventario Online con Ctrl+F5.
4. Probar el buscador de componentes. Para probar eliminación, usar solo un producto de prueba sin historial ni asociaciones.

Protecciones:
- Si alguna consulta de verificación falla, no se elimina el producto.
- No se modifican existencias, movimientos, recetas, asociaciones ni procesos de Mercado Libre, Amazon o TikTok.
