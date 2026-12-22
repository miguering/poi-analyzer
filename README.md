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

## Idiomas

Los textos se escriben en español con `t('...')` y su traducción inglesa va en `src/en.ts`. Las pruebas fallan si falta alguna.

## POIs existentes

`public/wayfarer.user.js` es un script para Tampermonkey. Escucha las respuestas que el mapa de Wayfarer ya pide en tu navegador y, cuando pulsas su botón, pasa los POIs a la app. No hace peticiones, no lee cookies y no manda nada a ningún servidor. Las condiciones de Scopely prohíben extraer su contenido, así que puede haber sanciones a la cuenta.

Una celda L14 solo se da por revisada si se ha visto entera y de cerca en Wayfarer, o si la marcas a mano. Sin eso, la app no afirma que una celda esté libre.

También se pueden marcar celdas a mano o importar JSON, GeoJSON y CSV.

## Límites

- Las reglas de celdas y nodos energéticos son observaciones de la comunidad, no reglas oficiales.
- El mapa Voyager necesita una clave gratuita de CARTO, que cada usuario pone en su navegador.
- La imagen de satélite es la del IGN y solo cubre España.
- Los datos no se sincronizan entre dispositivos: hay que exportar e importar el archivo.

## Datos

© colaboradores de OpenStreetMap (ODbL). Mapa base de OpenFreeMap y OpenMapTiles. Ortofoto PNOA del IGN.
