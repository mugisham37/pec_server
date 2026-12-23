// shortcut: copied from pec_web/src/domain, move to @pec/contracts package before production
/**
 * Rwanda administrative divisions: 5 provinces, 30 districts. Sectors are listed for the
 * three Kigali districts (where PEC's properties and events are) and a few busy towns.
 * shortcut: other districts take a free-text sector, add their sector lists when needed.
 */
export type District = { name: string; sectors: string[] };
export type Province = { name: string; districts: District[] };

const d = (name: string, sectors: string[] = []): District => ({ name, sectors });

export const RWANDA: Province[] = [
  {
    name: "Kigali City",
    districts: [
      d("Gasabo", ["Bumbogo", "Gatsata", "Gikomero", "Gisozi", "Jabana", "Jali", "Kacyiru", "Kimihurura", "Kimironko", "Kinyinya", "Ndera", "Nduba", "Remera", "Rusororo", "Rutunga"]),
      d("Kicukiro", ["Gahanga", "Gatenga", "Gikondo", "Kagarama", "Kanombe", "Kicukiro", "Kigarama", "Masaka", "Niboye", "Nyarugunga"]),
      d("Nyarugenge", ["Gitega", "Kanyinya", "Kigali", "Kimisagara", "Mageragere", "Muhima", "Nyakabanda", "Nyamirambo", "Nyarugenge", "Rwezamenyo"]),
    ],
  },
  {
    name: "Northern Province",
    districts: [d("Burera"), d("Gakenke"), d("Gicumbi"), d("Musanze", ["Busogo", "Cyuve", "Gacaca", "Gashaki", "Gataraga", "Kimonyi", "Kinigi", "Muhoza", "Muko", "Musanze", "Nkotsi", "Nyange", "Remera", "Rwaza", "Shingiro"]), d("Rulindo")],
  },
  {
    name: "Southern Province",
    districts: [d("Gisagara"), d("Huye", ["Gishamvu", "Huye", "Karama", "Kigoma", "Kinazi", "Maraba", "Mbazi", "Mukura", "Ngoma", "Ruhashya", "Rusatira", "Rwaniro", "Simbi", "Tumba"]), d("Kamonyi"), d("Muhanga"), d("Nyamagabe"), d("Nyanza"), d("Nyaruguru"), d("Ruhango")],
  },
  {
    name: "Eastern Province",
    districts: [d("Bugesera"), d("Gatsibo"), d("Kayonza"), d("Kirehe"), d("Ngoma"), d("Nyagatare"), d("Rwamagana")],
  },
  {
    name: "Western Province",
    districts: [d("Karongi"), d("Ngororero"), d("Nyabihu"), d("Nyamasheke"), d("Rubavu", ["Bugeshi", "Busasamana", "Cyanzarwe", "Gisenyi", "Kanama", "Kanzenze", "Mudende", "Nyakiliba", "Nyamyumba", "Nyundo", "Rubavu", "Rugerero"]), d("Rusizi"), d("Rutsiro")],
  },
];

export const provinceNames = (): string[] => RWANDA.map((p) => p.name);
export const districtsOf = (province: string): District[] => RWANDA.find((p) => p.name === province)?.districts ?? [];
export const sectorsOf = (province: string, district: string): string[] => districtsOf(province).find((x) => x.name === district)?.sectors ?? [];
/** Province that holds a district (districts are unique nationwide). */
export const provinceOf = (district: string): string | undefined => RWANDA.find((p) => p.districts.some((x) => x.name === district))?.name;

export type RwandaLocation = { province: string; district: string; sector: string; cell: string };
/** "Kacyiru, Gasabo, Kigali City": the one way to print a location. */
export const formatLocation = (l: Partial<RwandaLocation>): string => [l.cell, l.sector, l.district, l.province].filter(Boolean).join(", ");
