export const CITY_RADIUS_METERS = 10_000;
export const COVERAGE_RADIUS_METERS = 1050;
const EARTH_RADIUS = 6_371_008.8;
const RAD = Math.PI / 180;
export type CityCenter = [number, number];

export function distanceMeters(a: CityCenter, b: CityCenter): number {
  const dLat = (b[1] - a[1]) * RAD;
  const dLon = (b[0] - a[0]) * RAD;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * RAD) * Math.cos(b[1] * RAD) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS * Math.asin(Math.sqrt(Math.min(1, h)));
}

function destination(center: CityCenter, bearing: number, meters: number): CityCenter {
  const lat = center[1] * RAD;
  const d = meters / EARTH_RADIUS;
  const nextLat = Math.asin(Math.sin(lat) * Math.cos(d) + Math.cos(lat) * Math.sin(d) * Math.cos(bearing));
  const nextLon = center[0] * RAD + Math.atan2(Math.sin(bearing) * Math.sin(d) * Math.cos(lat), Math.cos(d) - Math.sin(lat) * Math.sin(nextLat));
  return [nextLon / RAD, nextLat / RAD];
}

export function cityRing(center: CityCenter): CityCenter[] {
  const ring = Array.from({ length: 192 }, (_, i) => destination(center, -i * Math.PI * 2 / 192, CITY_RADIUS_METERS));
  return [...ring, ring[0]];
}

export function cityBounds(center: CityCenter): [number, number, number, number] {
  const latitudeDelta = CITY_RADIUS_METERS / EARTH_RADIUS;
  const longitudeDelta = Math.asin(Math.sin(latitudeDelta) / Math.cos(center[1] * RAD));
  return [center[0] - longitudeDelta / RAD, center[1] - latitudeDelta / RAD, center[0] + longitudeDelta / RAD, center[1] + latitudeDelta / RAD];
}

export function clampToCity(center: CityCenter, point: CityCenter): CityCenter {
  if (distanceMeters(center, point) <= CITY_RADIUS_METERS) return point;
  const dLon = (point[0] - center[0]) * RAD;
  const bearing = Math.atan2(Math.sin(dLon) * Math.cos(point[1] * RAD), Math.cos(center[1] * RAD) * Math.sin(point[1] * RAD) - Math.sin(center[1] * RAD) * Math.cos(point[1] * RAD) * Math.cos(dLon));
  return destination(center, bearing, CITY_RADIUS_METERS);
}

