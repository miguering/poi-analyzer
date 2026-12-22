import { t } from './i18n';

/**
 * Turns OpenStreetMap tags into candidates. Nothing is discarded: whatever is
 * unlikely to be accepted gets a lower level, with the reason in plain sight.
 * Criteria: Wayfarer help centre (eligibility, rejection and forum library), as of October 2026.
 */
export type Level = 'high' | 'medium' | 'low' | 'no';
export type Category =
  | 'art'
  | 'history'
  | 'worship'
  | 'park'
  | 'sport'
  | 'culture'
  | 'hospitality'
  | 'retail'
  | 'transport'
  | 'nature'
  | 'furniture'
  | 'other';
export type Tags = Record<string, string>;
export interface Verdict {
  category: Category;
  label: string;
  level: Level;
  why: string;
}

export const LEVELS: Record<Level, { name: string; one: string; hint: string }> = {
  high: { name: 'Good', one: 'good candidate', hint: 'They fit the Wayfarer criteria' },
  medium: { name: 'Possible', one: 'possible candidate', hint: 'It depends on how special the place is' },
  low: { name: 'Doubtful', one: 'doubtful candidate', hint: 'Usually rejected, but there are exceptions' },
  no: { name: 'Ineligible', one: 'ineligible', hint: 'They conflict with a rejection criterion' },
};

export const CATEGORIES: Record<Category, string> = {
  art: 'Art',
  history: 'History',
  worship: 'Worship',
  park: 'Parks',
  sport: 'Sport',
  culture: 'Culture',
  hospitality: 'Food and lodging',
  retail: 'Shops',
  transport: 'Transport',
  nature: 'Nature',
  furniture: 'Street furniture',
  other: 'Other',
};

const POOL_UNKNOWN = 'Community and sports pools qualify; those of a single-family home do not. OpenStreetMap does not say which one this is.';
/** Almost all pools above this size belong to a community, a hotel or a sports centre. */
const SHARED_POOL_M2 = 75;

type Rule = [key: string, values: string | null, category: Category, label: string, level: Level, why: string];

// The first matching rule wins: they go from the most specific to the most generic.
export const RULES: Rule[] = [
  ['amenity', 'school|kindergarten|childcare', 'other', 'School', 'no', 'Schools and nurseries are grounds for rejection.'],
  ['amenity', 'hospital|police|fire_station|prison', 'other', 'Emergency or security service', 'no', 'Places that could obstruct emergency or security services are not accepted.'],
  ['amenity', 'stripclub|brothel|love_hotel|swingerclub', 'other', 'Adult venue', 'no', 'Adult venues are grounds for rejection.'],
  ['social_facility', 'shelter', 'other', 'Safety shelter', 'no', 'Safety shelters are grounds for rejection.'],
  ['sport', 'shooting', 'sport', 'Shooting range', 'no', 'Shooting ranges are grounds for rejection.'],
  ['garden:type', 'residential', 'park', 'Private garden', 'no', 'Anything on the property of a single-family home is rejected.'],
  ['shop', 'alcohol|weapons|erotic|cannabis', 'retail', 'Adult-only shop', 'no', 'Liquor stores, gun shops and adult shops are grounds for rejection.'],
  ['amenity', 'grave_yard|crematorium|funeral_hall', 'other', 'Cemetery or funeral home', 'no', 'Cemeteries are considered sensitive locations.'],

  ['tourism', 'artwork', 'art', 'Artwork', 'high', 'Public art is one of the best candidates.'],
  ['artwork_type', null, 'art', 'Artwork', 'high', 'Public art is one of the best candidates.'],
  ['memorial', null, 'history', 'Monument or plaque', 'high', 'Plaques and monuments tell the story of the place.'],
  ['historic', 'memorial|monument', 'history', 'Monument or plaque', 'high', 'Plaques and monuments tell the story of the place.'],
  ['historic', 'tomb', 'history', 'Tomb', 'low', 'Only those of historical or important figures qualify.'],
  ['historic', 'boundary_stone|milestone', 'history', 'Milestone or boundary stone', 'medium', 'Qualifies if it has historical interest and safe pedestrian access.'],
  ['historic', null, 'history', 'Historic feature', 'high', 'It tells the story of the place.'],
  ['amenity', 'place_of_worship', 'worship', 'Place of worship', 'high', 'Public places of worship are eligible.'],
  ['building', 'church|chapel|cathedral|mosque|synagogue|temple|shrine', 'worship', 'Religious building', 'high', 'Public places of worship are eligible.'],
  ['man_made', 'cross', 'worship', 'Cross', 'high', 'Accessible, permanent crosses usually qualify.'],

  ['leisure', 'playground', 'park', 'Playground', 'high', 'It is a place to socialise. Submit the whole playground as one.'],
  ['leisure', 'fitness_station', 'sport', 'Outdoor exercise area', 'high', 'Public exercise equipment encourages people to work out.'],
  ['leisure', 'park|garden|nature_reserve', 'park', 'Park or garden', 'high', 'Public parks are eligible. The sign helps as an anchor.'],
  ['leisure', 'pitch|track|sports_centre|stadium|ice_rink|disc_golf_course|miniature_golf|golf_course|water_park', 'sport', 'Sports facility', 'high', 'It encourages sport. Place the pin where it does not interfere with play.'],
  ['leisure', 'dog_park|bandstand|picnic_table|firepit|outdoor_seating|bird_hide|amusement_arcade|dance|common', 'park', 'Leisure area', 'medium', 'A place to gather if it is permanent and public.'],
  ['leisure', 'fitness_centre', 'sport', 'Gym', 'medium', 'Depends on how relevant it is to the area.'],
  ['leisure', 'swimming_pool', 'sport', 'Swimming pool', 'low', POOL_UNKNOWN],
  ['place', 'square', 'park', 'Square', 'high', 'Squares are gathering places.'],

  ['amenity', 'library|theatre|arts_centre|community_centre|cinema|planetarium|exhibition_centre|music_venue', 'culture', 'Cultural venue', 'high', 'It is a place for culture and gathering.'],
  ['amenity', 'public_bookcase', 'culture', 'Little free library', 'high', 'Little free libraries in public spaces are eligible.'],
  ['tourism', 'museum|gallery|viewpoint|attraction|zoo|aquarium|theme_park', 'culture', 'Point of interest', 'high', 'It is a destination to explore.'],
  ['tourism', 'picnic_site', 'park', 'Picnic area', 'high', 'Eligible if permanent. A group of tables counts as one.'],
  ['information', 'guidepost|route_marker|trail_blaze', 'nature', 'Trail marker', 'medium', 'Qualifies if official and showing the trail name, logo or direction.'],
  ['tourism', 'information', 'culture', 'Information board', 'medium', 'Qualifies if it explains the place. A plain directory is usually rejected.'],
  ['amenity', 'fountain', 'art', 'Ornamental fountain', 'high', 'Visually interesting fountains with safe access are eligible.'],
  ['amenity', 'post_office', 'culture', 'Post office', 'medium', 'The criteria mention it as a gathering place.'],
  ['amenity', 'townhall|courthouse|university|college', 'culture', 'Public building', 'medium', 'Qualifies for its architecture or local importance.'],
  ['amenity', 'marketplace', 'retail', 'Market', 'high', 'It is a local meeting point.'],

  ['man_made', 'lighthouse|windmill|watermill|obelisk|water_well|observatory', 'history', 'Landmark structure', 'high', 'It is a unique, recognisable structure.'],
  ['man_made', 'tower|water_tower|chimney|pier|bridge|campanile|kiln', 'history', 'Structure', 'medium', 'Qualifies if it is distinctive or historic, with safe access.'],
  ['man_made', 'survey_point', 'nature', 'Survey marker', 'medium', 'May qualify on accessible peaks or with historical value.'],
  ['heritage', null, 'history', 'Protected heritage', 'high', 'It is listed as heritage.'],
  ['ruins', null, 'history', 'Ruins', 'medium', 'They qualify with historical value and safe access.'],

  ['amenity', 'restaurant|cafe|bar|pub|biergarten|ice_cream|food_court|fast_food', 'hospitality', 'Bar or restaurant', 'medium', 'Qualifies if it is a popular place to meet or has something special. Include reviews or articles.'],
  ['tourism', 'hotel|hostel|guest_house|motel|apartment|chalet|camp_site|caravan_site', 'hospitality', 'Accommodation', 'low', 'Only qualifies with notable architecture or history.'],
  ['shop', 'games|books|video_games|music|art|craft|pottery|collector|musical_instrument', 'retail', 'Specialist shop', 'medium', 'Distinctive shops, such as game or comic shops, may qualify.'],
  ['shop', 'mall', 'retail', 'Shopping centre', 'medium', 'May qualify as a social space as a whole.'],
  ['shop', 'vacant', 'retail', 'Vacant premises', 'low', 'It is not in use, so there is nothing to submit.'],
  ['shop', null, 'retail', 'Shop', 'low', 'An ordinary shop is rejected unless it is a local landmark.'],
  ['craft', null, 'retail', 'Craft workshop', 'low', 'Qualifies if the craft or the premises are distinctive.'],

  ['railway', 'station|halt', 'transport', 'Station', 'medium', 'Notable stations are gathering places.'],
  ['railway', 'tram_stop|subway_entrance', 'transport', 'Stop', 'low', 'An ordinary stop is a generic item.'],
  ['amenity', 'bus_station|ferry_terminal', 'transport', 'Terminal', 'medium', 'Qualifies if it is relevant to the area.'],
  ['highway', 'bus_stop', 'transport', 'Bus stop', 'low', 'Generic, unless it has art or its own design.'],

  ['natural', 'peak|cave_entrance|arch|waterfall|spring|rock|stone', 'nature', 'Natural feature', 'medium', 'Better with a permanent sign or marker.'],
  ['waterway', 'waterfall', 'nature', 'Waterfall', 'medium', 'Better with a permanent sign or viewpoint.'],
  ['natural', 'tree', 'nature', 'Notable tree', 'medium', 'Qualifies if it is signposted or distinctive.'],

  ['amenity', 'bench', 'furniture', 'Bench', 'low', 'Qualifies if it is artistic, at a viewpoint or honours someone notable.'],
  ['amenity', 'drinking_water|watering_place', 'furniture', 'Drinking water', 'low', 'Qualifies if it is old or eye-catching.'],
  ['amenity', 'clock', 'furniture', 'Public clock', 'medium', 'Qualifies if it is distinctive or historic.'],
  ['amenity', 'bbq|shelter', 'park', 'Barbecue or shelter', 'medium', 'A place to gather if it is permanent.'],
  ['amenity', 'waste_basket|recycling|waste_disposal', 'furniture', 'Bin or recycling container', 'low', 'Generic. It would only qualify with a unique design.'],
  ['amenity', 'post_box|telephone|vending_machine|atm|bicycle_parking|parking|fuel|charging_station|toilets', 'furniture', 'Utility item', 'low', 'It is a generic, mass-produced item.'],
  ['man_made', null, 'furniture', 'Infrastructure', 'low', 'Usually generic or industrial.'],
  ['club', null, 'culture', 'Club or association', 'medium', 'Qualifies if it is a gathering place for the community.'],
  ['sport', null, 'sport', 'Sports facility', 'medium', 'Qualifies if it is public and permanent.'],
  ['bridge', null, 'history', 'Bridge', 'medium', 'Qualifies if it is distinctive and can be crossed on foot.'],
  ['tourism', null, 'culture', 'Tourism', 'medium', 'Depends on how special it is.'],
  ['leisure', null, 'park', 'Leisure', 'medium', 'Depends on it being public and permanent.'],
  ['amenity', null, 'other', 'Service', 'low', 'Only qualifies if it is a local landmark.'],
];

const COMPILED = RULES.map(([key, values, category, label, level, why]) => ({
  key,
  values: values && new Set(values.split('|')),
  verdict: { category, label, level, why } as Verdict,
}));

const FALLBACK: Verdict = {
  category: 'other',
  label: 'Other place',
  level: 'low',
  why: 'It does not fit any known category. Check it on site.',
};

/** `area` in m², when the outline is known. */
export function classify(tags: Tags, area = 0): Verdict {
  const hit = COMPILED.find(({ key, values }) => {
    const v = tags[key];
    return v !== undefined && v !== 'no' && (!values || v.split(';').some((x) => values.has(x.trim())));
  });
  const v = hit?.verdict ?? FALLBACK;
  if (v.level === 'no') return v;

  if (tags.access === 'no') return { ...v, level: 'no', why: 'OpenStreetMap marks it as closed to everyone.' };
  if (tags.leisure === 'swimming_pool') {
    if (/^(yes|public|permissive)$/.test(tags.access)) return { ...v, level: 'high', why: 'Public pools are places for exercise and gathering. Place the pin on the edge.' };
    if (/^(customers|permit|members)$/.test(tags.access) || area >= SHARED_POOL_M2) {
      return { ...v, level: 'medium', why: 'It seems to be shared, by its access or its size. Community pools qualify. Place the pin on the edge.' };
    }
    return v;
  }
  if (tags.access === 'private') {
    // Restricted access is not a reason for rejection; a single-family home is.
    if (v.category === 'sport' || v.category === 'park') {
      return { ...v, level: v.level === 'low' ? 'low' : 'medium', why: 'Private access. It qualifies if a residential community or a club shares it, not if it belongs to a single-family home.' };
    }
    if (v.category === 'furniture' || v.category === 'other') return { ...v, level: 'no', why: 'OpenStreetMap marks it as private access.' };
    return { ...v, level: 'low', why: 'Private access. It only qualifies if a community can use it, never on the property of a single-family home.' };
  }
  if (tags.amenity === 'bench' && (tags.memorial || tags.artwork_type || tags.inscription)) {
    return { ...v, level: 'medium', why: 'It has a dedication or artistic value, which is what can make a bench qualify.' };
  }
  if (tags.brand && v.level === 'medium' && (v.category === 'hospitality' || v.category === 'retail')) {
    return { ...v, level: 'low', why: 'It looks like a chain, and those rarely pass except in rural areas.' };
  }
  return v;
}

export function titleOf(tags: Tags, v: Verdict): string {
  return tags.name || tags['name:es'] || tags.inscription?.slice(0, 60) || t(v.label);
}
