/**
 * The named demo records of pec_web/src/data/seed. Dates are relative to the run day.
 * The generated history (rent, ticket sales, orders, bills) is in history.ts.
 */
import type { RoleSlug } from '../../domain/people.js';
import type { OperatingDepartment } from '../../domain/common.js';

type Person = [name: string, role: RoleSlug, title: string, department?: OperatingDepartment, extra?: { status?: 'invited' | 'suspended'; accessEndsAt?: string }];
export const PEOPLE: Person[] = [
  ['Patrick Nshuti', 'ceo', 'Chief executive officer'],
  ['Eric Mugabo', 'system-admin', 'Systems administrator'],
  ['Diane Kamanzi', 'finance-manager', 'Finance manager'],
  ['Jeanne Uwamahoro', 'accountant', 'Senior accountant'],
  ['Samuel Niyonzima', 'accountant', 'Accountant'],
  ['Liliane Munyaneza', 'accountant', 'Payroll accountant'],
  ['Jean Bosco Habimana', 'department-manager', 'Property manager', 'real-estate'],
  ['Eric Habimana', 'department-manager', 'Events manager', 'events'],
  ['Olivier Mugenzi', 'department-manager', 'Store manager', 'ecommerce'],
  ['Claudine Ingabire', 'department-staff', 'Leasing officer', 'real-estate'],
  ['Theogene Nsengimana', 'department-staff', 'Maintenance coordinator', 'real-estate'],
  ['Ishimwe Kevin', 'department-staff', 'Property officer', 'real-estate', { status: 'invited' }],
  ['Divine Uwera', 'department-staff', 'Rent collector', 'real-estate', { status: 'invited' }],
  ['Aline Mukamana', 'department-staff', 'Events coordinator', 'events'],
  ['Fabrice Nkusi', 'department-staff', 'Production lead', 'events'],
  ['Moses Iradukunda', 'department-staff', 'Marketing officer', 'events'],
  ['Claudine Kamikazi', 'department-staff', 'Customer service', 'ecommerce'],
  ['Yvonne Umutoni', 'department-staff', 'Inventory clerk', 'ecommerce'],
  ['Didier Gasana', 'department-staff', 'Dispatch officer', 'ecommerce', { status: 'suspended' }],
  ['Ange Uwineza', 'department-staff', 'Sales associate', 'ecommerce'],
  ['Emmanuel Twagira', 'door-staff', 'Gate supervisor', 'events'],
  ['Josiane Mutesi', 'door-staff', 'Ticket agent', 'events'],
  ['Kevin Rukundo', 'door-staff', 'Ticket agent', 'events'],
  ['Mutoni Sandrine', 'auditor', 'External auditor (EY Rwanda)', undefined, { accessEndsAt: '2027-01-31' }],
  ['Gilbert Karangwa', 'auditor', 'Internal audit review', undefined, { accessEndsAt: '2026-11-30' }],
];

/** "Jean Bosco Habimana" -> jean.boscohabimana@pec.rw, as in the web demo. */
export const emailOf = (name: string) => {
  const [first, ...rest] = name.toLowerCase().split(' ');
  return `${first}.${rest.join('')}@pec.rw`;
};

export const ACCOUNTS = [
  { key: 'bk', name: 'BK Main', kind: 'bank', institution: 'Bank of Kigali', numberMasked: '••4471', openingBalance: 41_800_000n },
  { key: 'equity', name: 'Equity Operations', kind: 'bank', institution: 'Equity Bank Rwanda', numberMasked: '••2290', openingBalance: 9_650_000n },
  { key: 'im', name: 'I&M Payroll', kind: 'bank', institution: 'I&M Bank Rwanda', numberMasked: '••8812', openingBalance: 1_250_000n },
  { key: 'mtn', name: 'MTN MoMo Company Main', kind: 'momo', institution: 'MTN Rwanda', numberMasked: '••3307', openingBalance: 2_340_000n },
  { key: 'airtel', name: 'Airtel Money Merchant', kind: 'momo', institution: 'Airtel Rwanda', numberMasked: '••5521', openingBalance: 610_000n },
  { key: 'petty', name: 'Petty cash – Finance office', kind: 'cash', institution: 'Cash box', numberMasked: 'Safe 1', openingBalance: 420_000n },
] as const;

export const LANDLORDS: [name: string, commissionBps: number, bank: string][] = [
  ['Kalisa Holdings Ltd', 1000, 'Bank of Kigali'],
  ['Mukamurenzi Vestine', 800, 'Equity Bank Rwanda'],
  ['Gakwaya Investments', 1000, 'I&M Bank Rwanda'],
  ['Rwigema Family Trust', 1200, 'Bank of Kigali'],
  ['Umubano Properties Ltd', 900, 'Access Bank Rwanda'],
  ['Nzeyimana Augustin', 1000, 'Bank of Kigali'],
];

type Property = [name: string, sector: string, district: string, type: 'apartments' | 'houses' | 'offices' | 'commercial', units: number, landlord: number, rent: number, street: string];
export const PROPERTIES: Property[] = [
  ['Kacyiru Heights', 'Kacyiru', 'Gasabo', 'apartments', 24, 0, 350_000, 'KG 7 Ave'],
  ['Nyarutarama Villas', 'Remera', 'Gasabo', 'houses', 8, 3, 1_200_000, 'KG 9 St'],
  ['Kimihurura Offices', 'Kimihurura', 'Gasabo', 'offices', 12, 2, 600_000, 'KG 9 Ave'],
  ['Remera Plaza', 'Remera', 'Gasabo', 'commercial', 12, 0, 450_000, 'KN 5 Rd'],
  ['Gacuriro Apartments', 'Kinyinya', 'Gasabo', 'apartments', 30, 4, 280_000, 'KG 400 St'],
  ['Kicukiro Garden Homes', 'Kicukiro', 'Kicukiro', 'houses', 6, 5, 700_000, 'KK 15 Rd'],
  ['Kiyovu Residence', 'Nyarugenge', 'Nyarugenge', 'apartments', 10, 1, 650_000, 'KN 41 St'],
  ['Kibagabaga Courts', 'Kinyinya', 'Gasabo', 'apartments', 12, 4, 320_000, 'KG 15 Ave'],
  ['Gisozi Shops', 'Gisozi', 'Gasabo', 'commercial', 8, 5, 250_000, 'KG 14 Ave'],
  ['Rebero Heights', 'Kicukiro', 'Kicukiro', 'apartments', 10, 3, 500_000, 'KK 31 Ave'],
  ['Kanombe Studios', 'Kanombe', 'Kicukiro', 'apartments', 8, 1, 180_000, 'KK 3 Rd'],
];

/** [name, property index, unit index, paid this month] */
export const TENANTS: [name: string, property: number, unit: number, paid: boolean][] = [
  ['Claudine Uwase', 0, 11, false],
  ['Eric Mugisha', 1, 2, false],
  ['Grace Ingabire', 2, 2, false],
  ['Patrick Ndayisaba', 2, 11, false],
  ['Alice Mukamana', 4, 16, false],
  ['Olivier Habineza', 0, 0, true],
  ['Mutoni Kayitesi', 0, 1, true],
  ['Ange Kamikazi', 3, 0, true],
  ['Bright Tech Ltd', 3, 1, true],
  ['Kigali Hub Ltd', 4, 0, true],
  ['Sawa Foods', 8, 0, true],
  ['Isano Studio', 6, 0, true],
];

type Event = [name: string, type: 'concert' | 'gala' | 'festival', venue: string, daysAhead: number, time: string, capacity: number, types: [string, number, number][], publish: boolean];
export const EVENTS: Event[] = [
  ['Kigali Jazz Night', 'concert', 'Kigali Convention Centre', 5, '19:00', 600, [['Early bird', 15_000, 150], ['Regular', 25_000, 330], ['VIP table seat', 60_000, 120]], true],
  ['New Year Countdown', 'concert', 'BK Arena', 9, '21:00', 800, [['Regular', 10_000, 600], ['VIP', 40_000, 200]], true],
  ['New Year Gala Dinner', 'gala', 'Kigali Marriott Hotel', 9, '20:00', 150, [['Dinner seat', 120_000, 130], ['Table of 10', 1_100_000, 2]], true],
  ['Kwita Izina After-party', 'festival', 'BK Arena', 27, '21:00', 1200, [['Regular', 10_000, 1000], ['VIP', 35_000, 200]], false],
];

export const SUPPLIERS = ['Nyota Electronics Wholesale', 'Simba Home Supplies', 'Kivu Beauty Distributors', 'Inganzo Fashion House', 'Akabanga Foods Ltd'];

type Product = [name: string, category: 'electronics' | 'home-kitchen' | 'beauty' | 'fashion' | 'groceries', supplier: number, price: number, stock: number, sku?: string];
export const PRODUCTS: Product[] = [
  ['Wireless earbuds Pro', 'electronics', 0, 35_000, 9, 'EL-EB-PRO'],
  ['Phone charger 25W USB-C', 'electronics', 0, 12_000, 4, 'EL-CH-25'],
  ['Power bank 20,000 mAh', 'electronics', 0, 28_000, 60],
  ['Stainless steel water bottle 1L', 'home-kitchen', 1, 15_000, 45, 'HK-WB-1L'],
  ['Ceramic mug set (4)', 'home-kitchen', 1, 24_000, 11, 'HK-MG-4'],
  ['Shea butter body cream 250 ml', 'beauty', 2, 9_000, 14, 'BT-SB-250'],
  ['Coconut hair oil 200 ml', 'beauty', 2, 7_000, 50],
  ['Kitenge shirt', 'fashion', 3, 25_000, 40],
  ['Leather sandals', 'fashion', 3, 30_000, 30],
  ['Rwanda coffee beans 500 g', 'groceries', 4, 9_000, 80],
  ['Honey 500 g', 'groceries', 4, 8_000, 55],
];

export const CUSTOMERS: [name: string, phone: string, area: string][] = [
  ['Ange Uwase', '0788300101', 'Kimihurura'],
  ['Patrick Habyarimana', '0788300102', 'Kicukiro'],
  ['Grace Mukamana', '0788300103', 'Remera'],
  ['Yves Ntwari', '0788300104', 'Gisozi'],
  ['Jean Bosco Niyonsaba', '0788300105', 'Kacyiru'],
  ['Aline Uwimana', '0788300106', 'Gisozi'],
];

/** [title, requester, category, item, qty, unit price, payee] – left pending so the approval screens have work. */
export const REQUISITIONS: [string, string, string, string, number, number, string][] = [
  ['Cleaning supplies Q1', 'Jeanne Uwamahoro', '5800', 'Detergents and mops', 1, 95_000, 'Simba Home Supplies'],
  ['Security staff – Jazz Night', 'Fabrice Nkusi', '5300', 'Guards × night', 12, 15_000, 'KK Security Ltd'],
  ['Gate motor – Nyarutarama Villas', 'Claudine Ingabire', '5200', 'Gate motor replacement', 1, 280_000, 'Kigali Gates & Doors'],
  ['Courier bikes service', 'Olivier Mugenzi', '5700', 'Service × 4 bikes', 4, 65_000, 'Moto Garage Kicukiro'],
];

/** [title, category, other party, department, owner, value, term in months, sign] */
export const CONTRACTS: [string, 'service' | 'supplier' | 'event-venue', string, 'admin' | 'ecommerce' | 'events', string, number, number, boolean][] = [
  ['Office security services', 'service', 'KK Security Ltd', 'admin', 'Diane Kamanzi', 4_800_000, 12, true],
  ['Fibre internet', 'service', 'Liquid Telecom Rwanda', 'admin', 'Diane Kamanzi', 3_600_000, 12, true],
  ['Supply agreement – Nyota Electronics Wholesale', 'supplier', 'Nyota Electronics Wholesale', 'ecommerce', 'Olivier Mugenzi', 18_000_000, 12, false],
  ['Venue hire – New Year Countdown', 'event-venue', 'BK Arena', 'events', 'Eric Habimana', 5_000_000, 3, true],
];
