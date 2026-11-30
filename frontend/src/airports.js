// Friendly names for common airport codes. Unknown codes just show the code.
export const AIRPORTS = {
  // North America
  JFK: ['New York', 'USA'], EWR: ['Newark', 'USA'], LGA: ['New York', 'USA'],
  BOS: ['Boston', 'USA'], IAD: ['Washington', 'USA'], DCA: ['Washington', 'USA'],
  PHL: ['Philadelphia', 'USA'], ATL: ['Atlanta', 'USA'], MIA: ['Miami', 'USA'],
  ORD: ['Chicago', 'USA'], DFW: ['Dallas', 'USA'], IAH: ['Houston', 'USA'],
  DEN: ['Denver', 'USA'], LAX: ['Los Angeles', 'USA'], SFO: ['San Francisco', 'USA'],
  SEA: ['Seattle', 'USA'], LAS: ['Las Vegas', 'USA'], HNL: ['Honolulu', 'USA'],
  YYZ: ['Toronto', 'Canada'], YVR: ['Vancouver', 'Canada'], YUL: ['Montréal', 'Canada'],
  MEX: ['Mexico City', 'Mexico'], CUN: ['Cancún', 'Mexico'],
  // Europe
  LHR: ['London', 'UK'], LGW: ['London', 'UK'], STN: ['London', 'UK'], EDI: ['Edinburgh', 'UK'],
  DUB: ['Dublin', 'Ireland'], CDG: ['Paris', 'France'], ORY: ['Paris', 'France'],
  NCE: ['Nice', 'France'], LYS: ['Lyon', 'France'], AMS: ['Amsterdam', 'Netherlands'],
  BRU: ['Brussels', 'Belgium'], FRA: ['Frankfurt', 'Germany'], MUC: ['Munich', 'Germany'],
  BER: ['Berlin', 'Germany'], ZRH: ['Zürich', 'Switzerland'], GVA: ['Geneva', 'Switzerland'],
  VIE: ['Vienna', 'Austria'], PRG: ['Prague', 'Czechia'], BUD: ['Budapest', 'Hungary'],
  CPH: ['Copenhagen', 'Denmark'], ARN: ['Stockholm', 'Sweden'], OSL: ['Oslo', 'Norway'],
  HEL: ['Helsinki', 'Finland'], KEF: ['Reykjavík', 'Iceland'],
  MAD: ['Madrid', 'Spain'], BCN: ['Barcelona', 'Spain'], AGP: ['Málaga', 'Spain'],
  PMI: ['Mallorca', 'Spain'], SVQ: ['Seville', 'Spain'], LIS: ['Lisbon', 'Portugal'],
  OPO: ['Porto', 'Portugal'], FCO: ['Rome', 'Italy'], MXP: ['Milan', 'Italy'],
  LIN: ['Milan', 'Italy'], VCE: ['Venice', 'Italy'], FLR: ['Florence', 'Italy'],
  NAP: ['Naples', 'Italy'], ATH: ['Athens', 'Greece'], JTR: ['Santorini', 'Greece'],
  IST: ['Istanbul', 'Türkiye'], DBV: ['Dubrovnik', 'Croatia'], SPU: ['Split', 'Croatia'],
  // Elsewhere
  DXB: ['Dubai', 'UAE'], DOH: ['Doha', 'Qatar'], CAI: ['Cairo', 'Egypt'],
  RAK: ['Marrakech', 'Morocco'], CPT: ['Cape Town', 'South Africa'],
  NRT: ['Tokyo', 'Japan'], HND: ['Tokyo', 'Japan'], KIX: ['Osaka', 'Japan'],
  ICN: ['Seoul', 'South Korea'], HKG: ['Hong Kong', 'China'], SIN: ['Singapore', 'Singapore'],
  BKK: ['Bangkok', 'Thailand'], DPS: ['Bali', 'Indonesia'], SYD: ['Sydney', 'Australia'],
  MEL: ['Melbourne', 'Australia'], AKL: ['Auckland', 'New Zealand'],
  GRU: ['São Paulo', 'Brazil'], GIG: ['Rio de Janeiro', 'Brazil'], EZE: ['Buenos Aires', 'Argentina'],
  LIM: ['Lima', 'Peru'], BOG: ['Bogotá', 'Colombia'], SJO: ['San José', 'Costa Rica'],
}

export const city = (code) => AIRPORTS[code]?.[0] ?? code
export const country = (code) => AIRPORTS[code]?.[1] ?? ''
