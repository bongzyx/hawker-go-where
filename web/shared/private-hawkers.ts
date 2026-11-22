import type { Hawker } from "./types";

/**
 * Hawker centres run outside NEA, so they are not in the data.gov.sg dataset.
 * Nobody publishes their closure dates; each one links to its own channels instead.
 * Edited by hand: coordinates are from OneMap, photos live in public/hawkers/.
 */

const streetView = (lat: number, lng: number) =>
  `https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${lat},${lng}`;

type Entry = Omit<Hawker, "source" | "closures" | "googleMapsUrl" | "isNew" | "foodStalls" | "marketStalls" | "postalCode">;

const ENTRIES: Entry[] = [
  {
    id: "lau-pa-sat",
    name: "Lau Pa Sat",
    altName: "Telok Ayer Market",
    address: "18 Raffles Quay, Singapore 048582",
    lat: 1.280594,
    lng: 103.850408,
    photoUrl: "/hawkers/lau-pa-sat.jpg",
    photoCredit: {
      text: "Photo: GoAheadFan95, CC BY-SA 4.0",
      url: "https://commons.wikimedia.org/wiki/File:Lau_Pa_Sat,_October_2024.jpg",
    },
    description:
      "A cast-iron Victorian market from 1894 in the middle of the CBD, and a national monument. Open 24 hours, with satay stalls along Boon Tat Street in the evenings.",
    operator: "Kopitiam (FairPrice Group)",
    links: [
      { kind: "website", url: "https://www.laupasat.sg/" },
      { kind: "facebook", url: "https://www.facebook.com/laupasat.sg/" },
      { kind: "instagram", url: "https://www.instagram.com/laupasat.sg" },
    ],
  },
  {
    id: "seah-im-food-centre",
    name: "Seah Im Food Centre",
    altName: null,
    address: "2 Seah Im Road, Singapore 099114",
    lat: 1.266568,
    lng: 103.819248,
    photoUrl: "/hawkers/seah-im-food-centre.jpg",
    photoCredit: {
      text: "Photo: Choo Yut Shing, public domain",
      url: "https://commons.wikimedia.org/wiki/File:Seah_Im_Food_Centre_(54936924491).jpg",
    },
    description:
      "Opposite HarbourFront and VivoCity, opened in 1984. The only hawker centre run by the Singapore Land Authority; it reopened in March 2023 after a six-month renovation.",
    operator: "Singapore Land Authority",
    links: [{ kind: "wikipedia", url: "https://en.wikipedia.org/wiki/Seah_Im_Food_Centre" }],
  },
  {
    id: "timbre-plus-one-north",
    name: "Timbre+ One North",
    altName: "Ayer Rajah Food Centre",
    address: "73A Ayer Rajah Crescent, JTC LaunchPad @ one-north, Singapore 139957",
    lat: 1.29738,
    lng: 103.787346,
    photoUrl: "/hawkers/timbre-plus-one-north.jpg",
    photoCredit: {
      text: "Photo: LN9267, CC BY-SA 4.0",
      url: "https://commons.wikimedia.org/wiki/File:One-north_timbre%2B_11-08-2025.jpg",
    },
    description:
      "A food park of hawker stalls and bars at JTC LaunchPad, with live music in the evenings. Open from 7am daily (11am on Sundays) until late.",
    operator: "Timbre Group",
    links: [
      { kind: "website", url: "https://timbreplus.sg/venues/timbre-plus-one-north/" },
      { kind: "facebook", url: "https://www.facebook.com/timbreplus.onenorth/" },
      { kind: "instagram", url: "https://instagram.com/timbreplus.onenorth" },
    ],
  },
  {
    id: "timbre-plus-hillview",
    name: "Timbre+ Hillview",
    altName: null,
    address: "91 Hillview Link, #02-102, Singapore 669723",
    lat: 1.366702,
    lng: 103.764422,
    photoUrl: null,
    photoCredit: null,
    description:
      "A family-friendly food court in Hillview with live music, karaoke and a children's play area. Open 7am to 10pm daily.",
    operator: "Timbre Group",
    links: [
      { kind: "website", url: "https://timbreplus.sg/timbre-hillview/" },
      { kind: "facebook", url: "https://www.facebook.com/timbreplus.hillview/" },
      { kind: "instagram", url: "https://instagram.com/timbreplus.hillview" },
    ],
  },
];

export const PRIVATE_HAWKERS: Hawker[] = ENTRIES.map((e) => ({
  ...e,
  source: "private",
  postalCode: /\b(\d{6})\b/.exec(e.address)?.[1] ?? null,
  foodStalls: 0,
  marketStalls: 0,
  isNew: false,
  googleMapsUrl: streetView(e.lat, e.lng),
  closures: [],
}));
