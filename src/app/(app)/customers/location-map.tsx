"use client";

// Ported from D:\urvar-crm\src\app\(dashboard)\customers\[customerId]\location-map.tsx
// — same marker-icon-path fix (Leaflet hardcodes relative image paths that
// break under every bundler; Turbopack resolves these node_modules image
// imports to plain URL strings, not the { src } object Next's
// webpack-oriented types describe, so resolveAssetUrl handles both shapes).
import { MapContainer, TileLayer, Marker, useMapEvents } from "react-leaflet";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import markerIcon2x from "leaflet/dist/images/marker-icon-2x.png";
import markerIcon from "leaflet/dist/images/marker-icon.png";
import markerShadow from "leaflet/dist/images/marker-shadow.png";

function resolveAssetUrl(asset: string | { src: string }): string {
  return typeof asset === "string" ? asset : asset.src;
}

delete (L.Icon.Default.prototype as unknown as { _getIconUrl?: unknown })._getIconUrl;
L.Icon.Default.mergeOptions({
  iconRetinaUrl: resolveAssetUrl(markerIcon2x),
  iconUrl: resolveAssetUrl(markerIcon),
  shadowUrl: resolveAssetUrl(markerShadow),
});

const INDIA_CENTER: [number, number] = [20.5937, 78.9629];
const INDIA_DEFAULT_ZOOM = 5;
const PINNED_ZOOM = 14;

export type Pin = { lat: number; lng: number };

function ClickHandler({ onChange }: { onChange: (latlng: Pin) => void }) {
  useMapEvents({
    click(e) {
      onChange({ lat: e.latlng.lat, lng: e.latlng.lng });
    },
  });
  return null;
}

export default function LocationMap({
  value,
  onChange,
  readOnly = false,
}: {
  value: Pin | null;
  onChange?: (latlng: Pin) => void;
  readOnly?: boolean;
}) {
  return (
    <MapContainer center={value ?? INDIA_CENTER} zoom={value ? PINNED_ZOOM : INDIA_DEFAULT_ZOOM} className="h-full w-full">
      <TileLayer
        url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
        attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
      />
      {!readOnly && onChange && <ClickHandler onChange={onChange} />}
      {value && (
        <Marker
          position={value}
          draggable={!readOnly}
          eventHandlers={
            !readOnly && onChange
              ? {
                  dragend: (e) => {
                    const marker = e.target as L.Marker;
                    const pos = marker.getLatLng();
                    onChange({ lat: pos.lat, lng: pos.lng });
                  },
                }
              : undefined
          }
        />
      )}
    </MapContainer>
  );
}
