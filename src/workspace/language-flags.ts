// The admin's flag icon for a content language. Without one, Xperience shows the first two letters of the language name
// in the Content hub and channel language dropdowns, which reads as a missing image in a demo.

/** The admin's flag icon names, without their `xp-flag-` prefix (Kentico.Xperience.Admin.Base 31.0.0, icon selector). */
const FLAG_ICONS = new Set([
  "abkhazia", "afghanistan", "aland-islands", "albania", "algeria", "american-samoa", "andorra", "angola",
  "anguilla", "antigua-and-barbuda", "argentina", "armenia", "aruba", "australia", "austria", "azerbaijan",
  "azores-islands", "bahamas", "bahrain", "balearic-islands", "bangladesh", "barbados", "basque-country", "belarus",
  "belgium", "belize", "benin", "bermuda", "bhutan", "bolivia", "bonaire", "bosnia-and-herzegovina", "botswana",
  "brazil", "british-columbia", "british-indian-ocean-territory", "british-virgin-islands", "brunei", "bulgaria",
  "burkina-faso", "burundi", "cambodia", "cameroon", "canada", "canary-islands", "cape-verde", "cayman-islands",
  "central-african-republic", "ceuta", "chad", "chile", "china", "christmas-island", "cocos-island", "colombia",
  "comoros", "cook-islands", "corsica", "costa-rica", "croatia", "cuba", "curacao", "cyprus", "czech-republic",
  "democratic-republic-of-congo", "denmark", "djibouti", "dominica", "dominican-republic", "east-timor", "ecuador",
  "egypt", "el-salvador", "england", "equatorial-guinea", "eritrea", "estonia", "ethiopia", "european-union",
  "falkland-islands", "faroe-islands", "fiji", "finland", "france", "french-polynesia", "gabon", "galapagos-islands",
  "gambia", "georgia", "germany", "ghana", "gibraltar", "greece", "greenland", "grenada", "guam", "guatemala",
  "guernsey", "guinea", "guinea-bissau", "guyana", "haiti", "hawaii", "honduras", "hong-kong", "hungary", "iceland",
  "india", "indonesia", "iran", "iraq", "ireland", "isle-of-man", "israel", "italy", "ivory-coast", "jamaica",
  "japan", "jersey", "jordan", "kazakhstan", "kenya", "kiribati", "kosovo", "kuwait", "kyrgyzstan", "laos", "latvia",
  "lebanon", "lesotho", "liberia", "libya", "liechtenstein", "lithuania", "luxembourg", "macao", "madagascar",
  "madeira", "malawi", "malaysia", "maldives", "mali", "malta", "marshall-island", "martinique", "mauritania",
  "mauritius", "melilla", "mexico", "micronesia", "moldova", "monaco", "mongolia", "montenegro", "montserrat",
  "morocco", "mozambique", "myanmar", "namibia", "nato", "nauru", "nepal", "netherlands", "new-zealand", "nicaragua",
  "niger", "nigeria", "niue", "norfolk-island", "north-korea", "northern-cyprus", "northern-marianas-islands",
  "norway", "oman", "orkney-islands", "ossetia", "pakistan", "palau", "palestine", "panama", "papua-new-guinea",
  "paraguay", "peru", "philippines", "pitcairn-islands", "poland", "portugal", "puerto-rico", "qatar", "rapa-nui",
  "republic-of-macedonia", "republic-of-the-congo", "romania", "russia", "rwanda", "saba-island",
  "sahrawi-arab-democratic-republic", "saint-kitts-and-nevis", "samoa", "san-marino", "sao-tome-and-prince",
  "sardinia", "saudi-arabia", "scotland", "senegal", "serbia", "seychelles", "sierra-leone", "singapore",
  "sint-eustatius", "sint-maarten", "slovakia", "slovenia", "solomon-islands", "somalia", "somaliland",
  "south-africa", "south-korea", "south-sudan", "spain", "sri-lanka", "st-barts", "st-lucia",
  "st-vincent-and-the-grenadines", "sudan", "suriname", "swaziland", "sweden", "switzerland", "syria", "taiwan",
  "tajikistan", "tanzania", "thailand", "tibet", "togo", "tokelau", "tonga", "transnistria", "trinidad-and-tobago",
  "tunisia", "turkey", "turkmenistan", "turks-and-caicos", "tuvalu", "uganda", "ukraine", "united-arab-emirates",
  "united-kingdom", "united-nations", "united-states", "uruguay", "uzbekistan", "vanuatu", "vatican-city",
  "venezuela", "vietnam", "virgin-islands", "wales", "yemen", "zambia", "zimbabwe",
]);

/** Regions whose English name (Intl) differs from the admin's icon name. */
const REGION_OVERRIDES: Record<string, string> = {
  BL: 'st-barts', BQ: 'bonaire', BU: 'myanmar', CC: 'cocos-island', CD: 'democratic-republic-of-congo',
  CG: 'republic-of-the-congo', CI: 'ivory-coast', CZ: 'czech-republic', HK: 'hong-kong', KN: 'saint-kitts-and-nevis',
  MH: 'marshall-island', MK: 'republic-of-macedonia', MM: 'myanmar', MO: 'macao', MP: 'northern-marianas-islands',
  PS: 'palestine', ST: 'sao-tome-and-prince', SZ: 'swaziland', TC: 'turks-and-caicos', TL: 'east-timor', TP: 'east-timor',
  TR: 'turkey', VC: 'st-vincent-and-the-grenadines', VI: 'virgin-islands',
};

/**
 * The stored flag icon name (`xp-flag-united-kingdom`; the picker labels it `flag-united-kingdom`) for a culture such as `en-GB`, or null when the admin has none. A culture
 * without a region takes its likely region (`cs` -> CZ, `en` -> US).
 */
export function flagIconFor(culture: string): string | null {
  let region: string | undefined;
  try {
    const locale = new Intl.Locale(culture);
    region = locale.region ?? locale.maximize().region;
  } catch {
    return null;
  }
  if (!region) return null;
  const override = REGION_OVERRIDES[region];
  const name = override ?? (new Intl.DisplayNames(['en'], { type: 'region' }).of(region) ?? '')
    .toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/&/g, 'and').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  return FLAG_ICONS.has(name) ? `xp-flag-${name}` : null;
}
