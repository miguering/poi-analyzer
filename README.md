# POI Analyzer

Mapa web para encontrar candidatos a Wayspot y saber en qué celdas caben poképaradas y gimnasios. Funciona en móvil y ordenador, en cualquier zona del mundo.

- Dibuja las celdas S2 de nivel 14 y 17.
- Busca candidatos en OpenStreetMap solo en la zona visible y los guarda en el navegador durante 14 días.
- Los ordena en buenos, posibles, dudosos y no aptos, con el motivo. No oculta los dudosos.
- Cruza los candidatos con los POIs existentes y dice cuántos faltan para el siguiente gimnasio (2, 6 y 20 paradas y gimnasios por celda L14).

## Desarrollo

```bash
npm install
npm run dev
npm test
npm run build
```

Es una web estática, sin servidor propio: TypeScript, Vite y MapLibre GL.

## Claves de mapas

`VITE_CARTO_KEY` y `VITE_ESRI_KEY` se ponen al compilar, desde los secretos `CARTO_KEY` y `ESRI_KEY` del repositorio. Llegan al navegador, así que deben estar restringidas al dominio de la app. Sin clave, su capa no aparece.

## Idiomas

Los textos se escriben en español con `t('...')` y su traducción inglesa va en `src/en.ts`. Las pruebas fallan si falta alguna.

## POIs existentes

`public/wayfarer.user.js` es un script para Tampermonkey. Escucha las respuestas que el mapa de Wayfarer ya pide en tu navegador y pasa los POIs a la app mientras mueves ese mapa. Si no hay ninguna pestaña de la app abierta, sale un botón para abrirla. Las condiciones de Scopely prohíben extraer su contenido, así que puede haber sanciones a la cuenta.

Una celda L14 solo se da por revisada si se ha visto entera y de cerca en Wayfarer, o si la marcas a mano. Sin eso, la app no afirma que una celda esté libre.

También se pueden marcar celdas a mano o importar JSON, GeoJSON y CSV.

## Favoritos y borradores

Los candidatos marcados «Favorito» forman una ruta que se puede ordenar, abrir en Google Maps, pasar al móvil por enlace o QR y exportar en KML para My Maps. El enlace lleva la ruta tras la almohadilla, que no llega a ningún servidor.

Desde cada punto se puede guardar un borrador en Wayfarer. La app se lo pide al mismo script, que hace dos peticiones a Wayfarer con la sesión del usuario: crear y guardar. Va un clic por borrador y nunca envía la propuesta. El script lee la cookie `XSRF-TOKEN` y solo se la devuelve a Wayfarer. Si Wayfarer pide un captcha, se detiene. Las condiciones de Scopely prohíben automatizar su web y podrían suspender la cuenta. La interfaz de borradores no es pública y puede cambiar sin aviso.

## Límites

- Las reglas de celdas y nodos energéticos son observaciones de la comunidad, no reglas oficiales.
- Las capas Voyager (CARTO) y Satélite (Esri) usan claves con cupo mensual. La de Esri caduca como máximo al año y hay que renovarla.
- La ortofoto del IGN solo cubre España.
- Los datos no se sincronizan entre dispositivos: hay que exportar e importar el archivo. La ruta sí se puede pasar con un enlace.

## Datos

© colaboradores de OpenStreetMap (ODbL). Mapa base de OpenFreeMap y OpenMapTiles. Voyager de CARTO. Satélite de Esri. Ortofoto PNOA del IGN.
