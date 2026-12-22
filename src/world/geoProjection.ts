/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Lightweight flat-Earth East-North-Up (ENU) projection anchored at `(originLat, originLon)`
 * plus Web Mercator slippy-tile math for AWS Terrarium DEM and OpenFreeMap MVT streaming.
 *
 * Coordinate convention (Three.js right-handed Y-up):
 *   +X = meters East of originLon
 *   +Y = meters Up (elevation)
 *   +Z = meters South of originLat (so North is -Z)
 */

export const METERS_PER_DEGREE_LAT = 111194.92664455873;
const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;
const MAX_MERCATOR_LAT = 85.05112877980659;

export interface LocalXZ {
  x: number;
  z: number;
}

export interface LatLon {
  lat: number;
  lon: number;
}

export interface SlippyTileCoords {
  /** Integer slippy tile X index (`0 .. 2^z - 1`). */
  x: number;
  /** Integer slippy tile Y index (`0 .. 2^z - 1`). */
  y: number;
  /** Integer zoom level. */
  z: number;
  /** Fractional UV X offset within the tile (`[0, 1)`). */
  uvX: number;
  /** Fractional UV Y offset within the tile (`[0, 1)`). */
  uvY: number;
  /** Fractional pixel X offset within a 256px tile (`[0, 256)`). */
  pixelX: number;
  /** Fractional pixel Y offset within a 256px tile (`[0, 256)`). */
  pixelY: number;
}

export interface TileCoord {
  x: number;
  y: number;
  z: number;
}

export interface TileLatLonBounds {
  minLat: number;
  maxLat: number;
  minLon: number;
  maxLon: number;
}

function clampMercatorLat(lat: number): number {
  if (lat > MAX_MERCATOR_LAT) return MAX_MERCATOR_LAT;
  if (lat < -MAX_MERCATOR_LAT) return -MAX_MERCATOR_LAT;
  return lat;
}

function wrapLon(lon: number): number {
  let wrapped = lon;
  while (wrapped < -180) wrapped += 360;
  while (wrapped >= 180) wrapped -= 360;
  return wrapped;
}

export function getCosRefLat(refLatDeg: number): number {
  return Math.max(0.05, Math.cos(refLatDeg * DEG_TO_RAD));
}

/**
 * Projects geographic `(lat, lon)` to Three.js local `(x, z)` meters relative to `(originLat, originLon)`.
 * +X points East, +Z points South.
 * Optionally pass `cosRefLat` (e.g. `cos(meanLat)`) to align 1:1 with `CourseSpline3D`.
 */
export function latLonToLocalXZ(
  lat: number,
  lon: number,
  originLat: number,
  originLon: number,
  cosRefLat?: number
): LocalXZ {
  const cosLat =
    typeof cosRefLat === 'number' && Number.isFinite(cosRefLat) && cosRefLat >= 0.05
      ? cosRefLat
      : getCosRefLat(originLat);
  const x = (lon - originLon) * METERS_PER_DEGREE_LAT * cosLat || 0;
  const z = -(lat - originLat) * METERS_PER_DEGREE_LAT || 0;
  return { x, z };
}

/**
 * Exact inverse of `latLonToLocalXZ`: maps local ENU `(x, z)` meters back to `(lat, lon)`.
 */
export function localXZToLatLon(
  x: number,
  z: number,
  originLat: number,
  originLon: number,
  cosRefLat?: number
): LatLon {
  const cosLat =
    typeof cosRefLat === 'number' && Number.isFinite(cosRefLat) && cosRefLat >= 0.05
      ? cosRefLat
      : getCosRefLat(originLat);
  const lat = originLat - z / METERS_PER_DEGREE_LAT;
  const lon = originLon + x / (METERS_PER_DEGREE_LAT * cosLat);
  return { lat, lon };
}

/**
 * Converts `(lat, lon)` to Web Mercator slippy tile indices `(x, y)` at zoom `z`,
 * along with fractional UV offsets (`uvX, uvY` in `[0, 1)`) and 256px tile pixel offsets (`pixelX, pixelY`).
 */
export function latLonToTileXY(
  lat: number,
  lon: number,
  z: number,
  tilePixelSize = 256
): SlippyTileCoords {
  const zoom = Math.max(0, Math.floor(z));
  const n = 2 ** zoom;
  const clampedLat = clampMercatorLat(lat);
  const latRad = clampedLat * DEG_TO_RAD;
  const wrappedLon = wrapLon(lon);

  const exactX = ((wrappedLon + 180) / 360) * n;
  const exactY =
    ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) * 0.5) * n;

  const x = Math.min(n - 1, Math.max(0, Math.floor(exactX)));
  const y = Math.min(n - 1, Math.max(0, Math.floor(exactY)));

  const uvX = Math.min(1 - 1e-7, Math.max(0, exactX - x));
  const uvY = Math.min(1 - 1e-7, Math.max(0, exactY - y));

  return {
    x,
    y,
    z: zoom,
    uvX,
    uvY,
    pixelX: uvX * tilePixelSize,
    pixelY: uvY * tilePixelSize,
  };
}

/**
 * Converts a coordinate `(px, py)` inside slippy tile `(tx, ty, z)` with the given `extent`
 * (e.g. `4096` for MVT or `256` for raster tiles) back to geographic `(lat, lon)`.
 */
export function tilePixelToLatLon(
  tx: number,
  ty: number,
  z: number,
  px: number,
  py: number,
  extent = 4096
): LatLon {
  const n = 2 ** z;
  const normX = (tx + px / extent) / n;
  const normY = (ty + py / extent) / n;
  const lon = normX * 360 - 180;
  const mercN = Math.PI * (1 - 2 * normY);
  const lat = Math.atan(Math.sinh(mercN)) * RAD_TO_DEG;
  return { lat, lon };
}

/**
 * Returns the geographic lat/lon bounding box of slippy tile `(tx, ty, z)`.
 */
export function tileBoundsLatLon(tx: number, ty: number, z: number): TileLatLonBounds {
  const nw = tilePixelToLatLon(tx, ty, z, 0, 0, 1);
  const se = tilePixelToLatLon(tx, ty, z, 1, 1, 1);
  return {
    minLat: se.lat,
    maxLat: nw.lat,
    minLon: nw.lon,
    maxLon: se.lon,
  };
}

/**
 * Enumerates all slippy tiles at zoom `z` intersecting the geographic rectangle `[minLat..maxLat] x [minLon..maxLon]`.
 */
export function getCoveringTiles(
  minLat: number,
  maxLat: number,
  minLon: number,
  maxLon: number,
  z: number
): TileCoord[] {
  const zoom = Math.max(0, Math.floor(z));
  const n = 2 ** zoom;
  const nw = latLonToTileXY(maxLat, minLon, zoom);
  const se = latLonToTileXY(minLat, maxLon, zoom);

  const minX = Math.max(0, Math.min(nw.x, se.x));
  const maxX = Math.min(n - 1, Math.max(nw.x, se.x));
  const minY = Math.max(0, Math.min(nw.y, se.y));
  const maxY = Math.min(n - 1, Math.max(nw.y, se.y));

  const tiles: TileCoord[] = [];
  for (let ty = minY; ty <= maxY; ty++) {
    for (let tx = minX; tx <= maxX; tx++) {
      tiles.push({ x: tx, y: ty, z: zoom });
    }
  }
  return tiles;
}
