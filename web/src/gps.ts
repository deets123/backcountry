// A GPS fix, and how good it has to be. Where it is along the route: track.ts.
export const OFF_ROUTE_M = 400; // ~0.25 mi
export const ROUGH_M = 91.44;   // 300 ft

export interface Fix { lon: number; lat: number; accuracyM: number }
