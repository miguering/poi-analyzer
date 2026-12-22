import { t } from './i18n';

/**
 * Traduce etiquetas de OpenStreetMap a candidatos. Nada se descarta: lo que
 * difícilmente se acepte queda en un nivel inferior, con el motivo a la vista.
 * Criterios: centro de ayuda de Wayfarer (elegibilidad, rechazo y biblioteca).
 */
export type Level = 'alta' | 'media' | 'baja' | 'no';
export type Category =
  | 'arte'
  | 'historia'
  | 'culto'
  | 'parque'
  | 'deporte'
  | 'cultura'
  | 'hosteleria'
  | 'comercio'
  | 'transporte'
  | 'naturaleza'
  | 'mobiliario'
  | 'otros';
export type Tags = Record<string, string>;
export interface Verdict {
  category: Category;
  label: string;
  level: Level;
  why: string;
}

export const LEVELS: Record<Level, { name: string; one: string; hint: string }> = {
  alta: { name: 'Buenos', one: 'candidato bueno', hint: 'Encajan con los criterios de Wayfarer' },
  media: { name: 'Posibles', one: 'candidato posible', hint: 'Dependen de lo especial que sea el sitio' },
  baja: { name: 'Dudosos', one: 'candidato dudoso', hint: 'Suelen rechazarse, pero hay excepciones' },
  no: { name: 'No aptos', one: 'no apto', hint: 'Chocan con un criterio de rechazo' },
};

export const CATEGORIES: Record<Category, string> = {
  arte: 'Arte',
  historia: 'Historia',
  culto: 'Culto',
  parque: 'Parques',
  deporte: 'Deporte',
  cultura: 'Cultura',
  hosteleria: 'Hostelería',
  comercio: 'Comercios',
  transporte: 'Transporte',
  naturaleza: 'Naturaleza',
  mobiliario: 'Mobiliario',
  otros: 'Otros',
};

type Rule = [key: string, values: string | null, category: Category, label: string, level: Level, why: string];

// Gana la primera regla que encaje: van de lo más concreto a lo más genérico.
export const RULES: Rule[] = [
  ['amenity', 'school|kindergarten|childcare', 'otros', 'Centro escolar', 'no', 'Los colegios y guarderías son motivo de rechazo.'],
  ['amenity', 'hospital|clinic|police|fire_station|prison', 'otros', 'Servicio de emergencia o seguridad', 'no', 'No se aceptan lugares que puedan estorbar a emergencias o seguridad.'],
  ['amenity', 'stripclub|brothel|love_hotel|swingerclub', 'otros', 'Local para adultos', 'no', 'Los locales para adultos son motivo de rechazo.'],
  ['shop', 'alcohol|weapons|erotic|cannabis', 'comercio', 'Tienda para adultos', 'no', 'Licorerías, armerías y tiendas para adultos son motivo de rechazo.'],
  ['amenity', 'grave_yard|crematorium|funeral_hall', 'otros', 'Cementerio o funeraria', 'no', 'Los cementerios se consideran lugares sensibles.'],

  ['tourism', 'artwork', 'arte', 'Obra de arte', 'alta', 'El arte público es uno de los mejores candidatos.'],
  ['artwork_type', null, 'arte', 'Obra de arte', 'alta', 'El arte público es uno de los mejores candidatos.'],
  ['memorial', null, 'historia', 'Monumento o placa', 'alta', 'Las placas y monumentos cuentan la historia del lugar.'],
  ['historic', 'memorial|monument', 'historia', 'Monumento o placa', 'alta', 'Las placas y monumentos cuentan la historia del lugar.'],
  ['historic', 'tomb', 'historia', 'Tumba', 'baja', 'Solo valen las de figuras históricas o importantes.'],
  ['historic', 'boundary_stone|milestone', 'historia', 'Hito o mojón', 'media', 'Vale si tiene interés histórico y se accede a pie sin peligro.'],
  ['historic', null, 'historia', 'Elemento histórico', 'alta', 'Cuenta la historia del lugar.'],
  ['amenity', 'place_of_worship', 'culto', 'Lugar de culto', 'alta', 'Los lugares de culto públicos son aptos.'],
  ['building', 'church|chapel|cathedral|mosque|synagogue|temple|shrine', 'culto', 'Edificio religioso', 'alta', 'Los lugares de culto públicos son aptos.'],
  ['man_made', 'cross', 'culto', 'Cruz', 'alta', 'Las cruces accesibles y permanentes suelen valer.'],

  ['leisure', 'playground', 'parque', 'Parque infantil', 'alta', 'Es un lugar para socializar. Se propone el parque entero.'],
  ['leisure', 'fitness_station', 'deporte', 'Zona de ejercicio al aire libre', 'alta', 'Las máquinas de ejercicio públicas invitan a hacer deporte.'],
  ['leisure', 'park|garden|nature_reserve', 'parque', 'Parque o jardín', 'alta', 'Los parques públicos son aptos. El cartel ayuda como referencia.'],
  ['leisure', 'pitch|track|sports_centre|stadium|ice_rink|disc_golf_course|miniature_golf|golf_course', 'deporte', 'Instalación deportiva', 'alta', 'Invita a hacer deporte. Coloca el punto donde no estorbe al juego.'],
  ['leisure', 'dog_park|bandstand|picnic_table|firepit|outdoor_seating|bird_hide|amusement_arcade|dance|common', 'parque', 'Zona de ocio', 'media', 'Sirve para reunirse si es permanente y pública.'],
  ['leisure', 'fitness_centre', 'deporte', 'Gimnasio', 'media', 'Depende de lo relevante que sea para la zona.'],
  ['leisure', 'swimming_pool', 'deporte', 'Piscina', 'baja', 'Solo valen las comunitarias o de centros deportivos.'],
  ['place', 'square', 'parque', 'Plaza', 'alta', 'Las plazas son puntos de reunión.'],

  ['amenity', 'library|theatre|arts_centre|community_centre|cinema|planetarium|exhibition_centre|music_venue', 'cultura', 'Espacio cultural', 'alta', 'Es un lugar cultural y de reunión.'],
  ['amenity', 'public_bookcase', 'cultura', 'Biblioteca de intercambio', 'alta', 'Las pequeñas bibliotecas en espacio público son aptas.'],
  ['tourism', 'museum|gallery|viewpoint|attraction|zoo|aquarium|theme_park', 'cultura', 'Lugar de interés', 'alta', 'Es un destino para explorar.'],
  ['tourism', 'picnic_site', 'parque', 'Zona de picnic', 'alta', 'Es apta si es permanente. Las mesas juntas cuentan como una.'],
  ['information', 'guidepost|route_marker|trail_blaze', 'naturaleza', 'Señal de sendero', 'media', 'Vale si es oficial y lleva nombre, logo o dirección del sendero.'],
  ['tourism', 'information', 'cultura', 'Panel informativo', 'media', 'Vale si explica el lugar. Un directorio sin más no suele pasar.'],
  ['amenity', 'fountain', 'arte', 'Fuente ornamental', 'alta', 'Las fuentes con interés visual y acceso seguro son aptas.'],
  ['amenity', 'post_office', 'cultura', 'Oficina de correos', 'media', 'Los criterios la citan como lugar de reunión.'],
  ['amenity', 'townhall|courthouse|university|college', 'cultura', 'Edificio público', 'media', 'Vale por su arquitectura o importancia local.'],
  ['amenity', 'marketplace', 'comercio', 'Mercado', 'alta', 'Es un punto de encuentro local.'],

  ['man_made', 'lighthouse|windmill|watermill|obelisk|water_well|observatory', 'historia', 'Construcción singular', 'alta', 'Es una construcción única y reconocible.'],
  ['man_made', 'tower|water_tower|chimney|pier|bridge|campanile|kiln', 'historia', 'Construcción', 'media', 'Vale si es singular o histórica y se accede sin peligro.'],
  ['man_made', 'survey_point', 'naturaleza', 'Vértice geodésico', 'media', 'Puede valer en cimas accesibles o con valor histórico.'],
  ['heritage', null, 'historia', 'Patrimonio protegido', 'alta', 'Está catalogado como patrimonio.'],
  ['ruins', null, 'historia', 'Ruinas', 'media', 'Valen si tienen valor histórico y acceso seguro.'],

  ['amenity', 'restaurant|cafe|bar|pub|biergarten|ice_cream|food_court', 'hosteleria', 'Bar o restaurante', 'media', 'Vale si es popular o tiene historia. Aporta reseñas o artículos.'],
  ['amenity', 'fast_food', 'hosteleria', 'Comida rápida', 'baja', 'Las cadenas solo suelen pasar en zonas rurales.'],
  ['tourism', 'hotel|hostel|guest_house|motel|apartment|chalet|camp_site|caravan_site', 'hosteleria', 'Alojamiento', 'baja', 'Solo vale con arquitectura o historia destacable.'],
  ['shop', 'games|books|video_games|music|art|craft|pottery|collector|musical_instrument', 'comercio', 'Tienda especializada', 'media', 'Las tiendas singulares, como las de juegos o cómics, pueden valer.'],
  ['shop', 'mall', 'comercio', 'Centro comercial', 'media', 'Puede valer como espacio social en conjunto.'],
  ['shop', 'vacant', 'comercio', 'Local vacío', 'baja', 'No tiene actividad, así que no hay nada que proponer.'],
  ['shop', null, 'comercio', 'Comercio', 'baja', 'Un comercio corriente se rechaza salvo que sea un referente local.'],
  ['craft', null, 'comercio', 'Taller artesano', 'baja', 'Vale si el oficio o el local es singular.'],

  ['railway', 'station|halt', 'transporte', 'Estación', 'media', 'Las estaciones destacadas son lugares de reunión.'],
  ['railway', 'tram_stop|subway_entrance', 'transporte', 'Parada', 'baja', 'Una parada corriente es un elemento genérico.'],
  ['amenity', 'bus_station|ferry_terminal', 'transporte', 'Terminal', 'media', 'Vale si es relevante para la zona.'],
  ['highway', 'bus_stop', 'transporte', 'Parada de autobús', 'baja', 'Es genérica, salvo que tenga arte o diseño propio.'],

  ['natural', 'peak|cave_entrance|arch|waterfall|spring|rock|stone', 'naturaleza', 'Elemento natural', 'media', 'Mejor si hay un cartel o hito permanente que lo señale.'],
  ['waterway', 'waterfall', 'naturaleza', 'Cascada', 'media', 'Mejor si hay un cartel o mirador permanente.'],
  ['natural', 'tree', 'naturaleza', 'Árbol destacado', 'media', 'Vale si está señalizado o es singular.'],

  ['amenity', 'bench', 'mobiliario', 'Banco', 'baja', 'Vale si es artístico, está en un mirador o recuerda a alguien notable.'],
  ['amenity', 'drinking_water|watering_place', 'mobiliario', 'Fuente de agua', 'baja', 'Vale si es antigua o llamativa.'],
  ['amenity', 'clock', 'mobiliario', 'Reloj público', 'media', 'Vale si es singular o histórico.'],
  ['amenity', 'bbq|shelter', 'parque', 'Merendero o refugio', 'media', 'Sirve para reunirse si es permanente.'],
  ['amenity', 'waste_basket|recycling|waste_disposal', 'mobiliario', 'Papelera o contenedor', 'baja', 'Es genérico. Solo valdría con un diseño único.'],
  ['amenity', 'post_box|telephone|vending_machine|atm|bicycle_parking|parking|fuel|charging_station|toilets', 'mobiliario', 'Elemento de servicio', 'baja', 'Es un elemento genérico y producido en masa.'],
  ['man_made', null, 'mobiliario', 'Infraestructura', 'baja', 'Suele ser genérica o de uso industrial.'],
  ['club', null, 'cultura', 'Club o asociación', 'media', 'Vale si es un punto de reunión para la comunidad.'],
  ['sport', null, 'deporte', 'Instalación deportiva', 'media', 'Vale si es pública y permanente.'],
  ['bridge', null, 'historia', 'Puente', 'media', 'Vale si es singular y se cruza a pie.'],
  ['tourism', null, 'cultura', 'Turismo', 'media', 'Depende de lo especial que sea.'],
  ['leisure', null, 'parque', 'Ocio', 'media', 'Depende de que sea público y permanente.'],
  ['amenity', null, 'otros', 'Servicio', 'baja', 'Solo vale si es un referente local.'],
];

const COMPILED = RULES.map(([key, values, category, label, level, why]) => ({
  key,
  values: values && new Set(values.split('|')),
  verdict: { category, label, level, why } as Verdict,
}));

const FALLBACK: Verdict = {
  category: 'otros',
  label: 'Otro lugar',
  level: 'baja',
  why: 'No encaja en ninguna categoría conocida. Míralo sobre el terreno.',
};

export function classify(tags: Tags): Verdict {
  const hit = COMPILED.find(({ key, values }) => {
    const v = tags[key];
    return v !== undefined && v !== 'no' && (!values || v.split(';').some((x) => values.has(x.trim())));
  });
  const v = hit?.verdict ?? FALLBACK;
  if (v.level === 'no') return v;

  if (tags.access === 'private' || tags.access === 'no') {
    return { ...v, level: 'no', why: 'OpenStreetMap lo marca como de acceso privado.' };
  }
  if (tags.amenity === 'bench' && (tags.memorial || tags.artwork_type || tags.inscription)) {
    return { ...v, level: 'media', why: 'Tiene dedicatoria o valor artístico, que es lo que puede salvar a un banco.' };
  }
  if (tags.brand && v.level === 'media' && (v.category === 'hosteleria' || v.category === 'comercio')) {
    return { ...v, level: 'baja', why: 'Parece una cadena, y casi nunca pasan salvo en zonas rurales.' };
  }
  return v;
}

export function titleOf(tags: Tags, v: Verdict): string {
  return tags.name || tags['name:es'] || tags.inscription?.slice(0, 60) || t(v.label);
}
