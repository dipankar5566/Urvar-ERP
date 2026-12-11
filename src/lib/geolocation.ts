// Ported from D:\urvar-crm\src\lib\geolocation.ts — enableHighAccuracy +
// maximumAge: 0 deliberately: a cached fix defeats the point of "where is
// the rep right now". Only ever called from "use client" components.
export class GeolocationUnavailable extends Error {}

export function getCurrentPosition(): Promise<{ latitude: number; longitude: number; accuracy: number }> {
  return new Promise((resolve, reject) => {
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      reject(new GeolocationUnavailable("Location isn't available in this browser."));
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => resolve({ latitude: pos.coords.latitude, longitude: pos.coords.longitude, accuracy: pos.coords.accuracy }),
      (err) => {
        if (err.code === err.PERMISSION_DENIED) {
          reject(new GeolocationUnavailable("Location permission was denied — allow it in your browser settings."));
        } else {
          reject(new GeolocationUnavailable("Could not get a location fix. Try again outdoors or near a window."));
        }
      },
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 }
    );
  });
}
